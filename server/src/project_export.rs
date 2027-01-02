//! A single read-only snapshot. Only the listed fields leave the workspace.
mod backup;
use futures_util::TryStreamExt;
use ring::digest::{SHA256, digest};
use serde::Serialize;
use sqlx::Result;
use uuid::Uuid;

use crate::repository::Workspace;

const PROJECT: &str = "SELECT id, name, description, created_at, updated_at
    FROM projects WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL";
const SONGS: &str = "SELECT s.id, s.project_id, s.title, s.created_at, s.updated_at
    FROM active_songs s WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.created_at, s.id";
const VERSIONS: &str = "SELECT v.id, v.song_id, v.version_number, v.parent_version_id,
        v.generation_job_id, v.change_summary, v.tags, v.favorite, v.milestone, v.is_release,
        v.satisfaction AS rating, v.model, v.cost_credits, v.created_at
    FROM active_songs s JOIN song_versions v ON v.song_id=s.id
    WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.id, v.version_number";
const LYRICS: &str = "SELECT l.version_id, l.revision, l.sections, l.forbidden_words,
        l.created_at, l.updated_at
    FROM active_songs s JOIN song_versions v ON v.song_id=s.id
    JOIN lyrics l ON l.version_id=v.id
    WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.id, v.version_number";
const GENERATIONS: &str = "SELECT j.id, j.song_id, j.kind, j.status, j.attempts, j.error_code,
        j.cost_credits, j.source_revision, origin.id AS source_version_id, output.id AS version_id,
        CASE WHEN j.params->>'provider'='mock' THEN 'mock' END AS provider,
        CASE WHEN j.params->>'provider_profile' IN ('fast','balanced','high_quality')
             THEN j.params->>'provider_profile' END AS provider_profile,
        j.created_at, j.updated_at
    FROM active_songs s JOIN generation_jobs j ON j.song_id=s.id AND j.user_id=s.user_id
    LEFT JOIN lyrics src ON src.draft_id=j.source_draft_id
    LEFT JOIN song_versions origin ON origin.id=src.version_id AND origin.song_id=s.id
    LEFT JOIN song_versions output ON output.generation_job_id=j.id AND output.song_id=s.id
    WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.id, j.created_at, j.id";

const FILES: [(&str, &str); 5] = [
    ("project.json", PROJECT),
    ("songs.json", SONGS),
    ("versions.json", VERSIONS),
    ("lyrics.json", LYRICS),
    ("generations.json", GENERATIONS),
];

#[derive(Serialize)]
struct Entry {
    path: &'static str,
    records: usize,
    bytes: usize,
    sha256: String,
}

// Fixed flat names and regular files only. Reserve each POSIX ustar header,
// then fill its size and checksum once the last row has been serialized.
const BLOCK: usize = 512;

fn finish_file(
    archive: &mut Vec<u8>,
    start: usize,
    path: &'static str,
    records: usize,
) -> Result<Entry> {
    let data = &archive[start + BLOCK..];
    let bytes = data.len();
    let size = format!("{bytes:011o}\0");
    if size.len() != 12 {
        return Err(sqlx::Error::Protocol(
            "Project file exceeds ustar size limit".into(),
        ));
    }
    let sha256 = hex::encode(digest(&SHA256, data));
    let header = &mut archive[start..start + BLOCK];
    header[..path.len()].copy_from_slice(path.as_bytes());
    header[100..108].copy_from_slice(b"0000600\0");
    header[108..116].copy_from_slice(b"0000000\0");
    header[116..124].copy_from_slice(b"0000000\0");
    header[124..136].copy_from_slice(size.as_bytes());
    header[136..148].copy_from_slice(b"00000000000\0");
    header[148..156].fill(b' ');
    header[156] = b'0';
    header[257..265].copy_from_slice(b"ustar\x0000");
    let checksum: u32 = header.iter().map(|&byte| u32::from(byte)).sum();
    header[148..156].copy_from_slice(format!("{checksum:06o}\0 ").as_bytes());
    archive.resize(archive.len().next_multiple_of(BLOCK), 0);
    Ok(Entry {
        path,
        records,
        bytes,
        sha256,
    })
}

fn append(archive: &mut Vec<u8>, path: &'static str, body: &[u8]) -> Result<Entry> {
    let start = archive.len();
    archive.resize(start + BLOCK, 0);
    archive.extend_from_slice(body);
    finish_file(archive, start, path, 1)
}

fn seal(mut archive: Vec<u8>, project_id: Uuid, files: Vec<Entry>) -> Result<Vec<u8>> {
    let manifest = serde_json::json!({
        "format": "quya-project", "version": 1, "project_id": project_id, "files": files
    });
    let body = serde_json::to_vec(&manifest).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    append(&mut archive, "manifest.json", &body)?;
    archive.resize(archive.len() + 2 * BLOCK, 0);
    Ok(archive)
}

impl Workspace {
    pub async fn export_project(&self, project_id: Uuid) -> Result<Vec<u8>> {
        let (archive, entries, _) = self.project_files(project_id, &FILES).await?;
        seal(archive, project_id, entries)
    }

    pub async fn backup_project(&self, project_id: Uuid) -> Result<Vec<u8>> {
        let (archive, entries, captured_at) =
            self.project_files(project_id, &backup::FILES).await?;
        backup::seal(archive, project_id, entries, captured_at)
    }

    async fn project_files(
        &self,
        project_id: Uuid,
        files: &[(&'static str, &'static str)],
    ) -> Result<(Vec<u8>, Vec<Entry>, time::OffsetDateTime)> {
        let mut tx = self.db.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        sqlx::query("SET LOCAL TIME ZONE 'UTC'")
            .execute(&mut *tx)
            .await?;
        let mut archive = Vec::new();
        let captured_at = time::OffsetDateTime::now_utc();
        let mut entries = Vec::with_capacity(files.len());
        for &(path, projection) in files {
            // PostgreSQL serializes a row at a time, preserving JSONB sections,
            // big integers and timestamps without buffering a second project.
            let sql = format!("SELECT row_to_json(item)::text FROM ({projection}) item");
            let query = sqlx::query_scalar::<_, String>(&sql)
                .bind(self.user_id)
                .bind(project_id);
            let start = archive.len();
            archive.resize(start + BLOCK, 0);
            let mut count = 0;
            if path == "project.json" {
                // No distinction between a missing, trashed or foreign project.
                let project = query.fetch_one(&mut *tx).await?;
                archive.extend_from_slice(project.as_bytes());
                count = 1;
            } else {
                archive.push(b'[');
                let mut rows = query.fetch(&mut *tx);
                while let Some(row) = rows.try_next().await? {
                    if count > 0 {
                        archive.push(b',');
                    }
                    archive.extend_from_slice(row.as_bytes());
                    count += 1;
                }
                archive.push(b']');
            }
            entries.push(finish_file(&mut archive, start, path, count)?);
        }
        tx.commit().await?;
        Ok((archive, entries, captured_at))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn project_export_links_rows_and_hashes_exact_utf8_bytes() {
        let id = Uuid::nil();
        let docs = [
            json!({"id":id, "name":"Synthetic / 曲芽"}),
            json!([{"id":"song", "project_id":id, "title":"Harbor"}]),
            json!([
                {"id":"root","song_id":"song","version_number":1,"parent_version_id":null,
                 "generation_job_id":null,"milestone":true,"tags":["夜"]},
                {"id":"child","song_id":"song","version_number":2,"parent_version_id":"root",
                 "generation_job_id":"job","milestone":false,"tags":[]}
            ]),
            json!([{"version_id":"root","sections":[{"kind":"verse","text":"潮声".repeat(120)}]}]),
            json!([{"id":"job","song_id":"song","source_version_id":"root","version_id":"child","status":"succeeded"}]),
        ];
        let mut archive = Vec::new();
        let mut entries = Vec::new();
        for ((name, _), data) in FILES.iter().zip(&docs) {
            let start = archive.len();
            archive.resize(start + BLOCK, 0);
            serde_json::to_writer(&mut archive, data).unwrap();
            let records = data.as_array().map_or(1, Vec::len);
            entries.push(finish_file(&mut archive, start, name, records).unwrap());
        }
        let archive = seal(archive, id, entries).unwrap();
        let mut offset = 0;
        let mut actual = Vec::new();
        for i in 0..6 {
            let header = &archive[offset..offset + BLOCK];
            let field = |a, b| std::str::from_utf8(&header[a..b]).unwrap();
            let size = usize::from_str_radix(field(124, 135), 8).unwrap();
            let sum = usize::from_str_radix(field(148, 154), 8).unwrap();
            let mut copy = header.to_vec();
            copy[148..156].fill(b' ');
            assert_eq!(sum, copy.into_iter().map(usize::from).sum::<usize>());
            let path = field(0, 100).trim_end_matches('\0');
            let bytes = &archive[offset + BLOCK..offset + BLOCK + size];
            let doc: Value = serde_json::from_slice(bytes).unwrap();
            if i < docs.len() {
                assert_eq!(doc, docs[i]);
                assert_eq!(path, FILES[i].0);
                actual.push(
                    json!({"path":path, "records":doc.as_array().map_or(1, Vec::len),
                    "bytes":size, "sha256":hex::encode(digest(&SHA256, bytes))}),
                );
            } else {
                assert_eq!(path, "manifest.json");
                assert_eq!(
                    doc,
                    json!({"format":"quya-project","version":1,"project_id":id,"files":actual})
                );
            }
            offset += BLOCK + size.div_ceil(BLOCK) * BLOCK;
        }
        assert_eq!(&archive[offset..], &[0; BLOCK * 2]);
        // Opt-in interoperability fixture for tar and web/src/projectExport.ts.
        if std::env::var_os("QUYA_WRITE_EXPORT_FIXTURE").is_some() {
            let target = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../target");
            std::fs::create_dir_all(&target).unwrap();
            std::fs::write(target.join("quya-synthetic-project.tar"), archive).unwrap();
        }
    }

    #[test]
    fn project_export_pads_only_incomplete_blocks() {
        for bytes in [2, BLOCK - 1, BLOCK, BLOCK + 1] {
            let mut archive = vec![0; BLOCK + bytes];
            archive[BLOCK..].fill(b'X');
            let entry = finish_file(&mut archive, 0, "songs.json", 0).unwrap();
            assert_eq!(entry.bytes, bytes);
            assert_eq!(archive.len(), BLOCK + bytes.div_ceil(BLOCK) * BLOCK);
            assert!(archive[BLOCK + bytes..].iter().all(|n| *n == 0));
        }
    }
}
