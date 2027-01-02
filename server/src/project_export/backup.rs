//! A project backup also preserves editable draft history and checked-out heads.
//! Source versions identify drafts inside the backup. No user or session IDs.
use super::{Entry, SONGS, VERSIONS};
use serde_json::json;
use sqlx::Result;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

const PROJECT: &str =
    "SELECT id, name, description, CAST(budget_credits AS TEXT) AS budget_credits,
        created_at, updated_at
    FROM projects WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL";
const LYRICS: &str = "SELECT l.version_id, l.revision, l.head_revision,
        (l.draft_id IS NOT NULL) AS editable, l.sections, l.melody, l.alignment,
        l.forbidden_words, l.created_at, l.updated_at
    FROM active_songs s JOIN song_versions v ON v.song_id=s.id
    JOIN lyrics l ON l.version_id=v.id
    WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.id, v.version_number";
// A checkout advances the write revision without creating a new snapshot.
// Legacy tasks can predate the first retained draft snapshot.
const GENERATIONS: &str = "SELECT j.id, j.song_id, j.kind, j.status, j.attempts, j.error_code,
        j.cost_credits, j.source_revision, origin.id AS source_version_id, output.id AS version_id,
        h.revision AS source_snapshot_revision,
        CASE WHEN j.params->>'provider'='mock' THEN 'mock' END AS provider,
        CASE WHEN j.params->>'provider_profile' IN ('fast','balanced','high_quality')
             THEN j.params->>'provider_profile' END AS provider_profile,
        j.created_at, j.updated_at
    FROM active_songs s JOIN generation_jobs j ON j.song_id=s.id AND j.user_id=s.user_id
    LEFT JOIN lyrics src ON src.draft_id=j.source_draft_id
    LEFT JOIN song_versions origin ON origin.id=src.version_id AND origin.song_id=s.id
    LEFT JOIN draft_snapshots h ON origin.id IS NOT NULL AND h.draft_id=src.draft_id
        AND h.revision=COALESCE(CAST(j.params->>'source_head_revision' AS INTEGER), j.source_revision)
    LEFT JOIN song_versions output ON output.generation_job_id=j.id AND output.song_id=s.id
    WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.id, j.created_at, j.id";
const HISTORY: &str = "SELECT l.version_id, h.revision, h.parent_revision, h.merge_revision,
        h.fork, h.sections, h.melody, h.alignment, a.version_id AS attached_version_id
    FROM active_songs s JOIN song_versions v ON v.song_id=s.id
    JOIN lyrics l ON l.version_id=v.id JOIN draft_snapshots h ON h.draft_id=l.draft_id
    LEFT JOIN draft_generation_attachments a ON a.draft_id=h.draft_id AND a.revision=h.revision
    WHERE s.user_id=$1 AND s.project_id=$2 ORDER BY s.id, v.version_number, h.revision";

pub(super) const FILES: [(&str, &str); 6] = [
    ("project.json", PROJECT),
    ("songs.json", SONGS),
    ("versions.json", VERSIONS),
    ("lyrics.json", LYRICS),
    ("generations.json", GENERATIONS),
    ("history.json", HISTORY),
];

pub(super) fn seal(
    mut archive: Vec<u8>,
    project_id: Uuid,
    files: Vec<Entry>,
    captured_at: OffsetDateTime,
) -> Result<Vec<u8>> {
    let manifest = json!({
        "format": "quya-backup", "version": 1, "project_id": project_id,
        "snapshot_id": Uuid::new_v4(), "files": files,
        "captured_at": captured_at.format(&Rfc3339).map_err(|e| sqlx::Error::Encode(Box::new(e)))?,
    });
    let body = serde_json::to_vec(&manifest).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
    let entry = super::append(&mut archive, "manifest.json", &body)?;
    let checksum = format!("{}  manifest.json\n", entry.sha256);
    super::append(&mut archive, "SHA256SUMS", checksum.as_bytes())?;
    archive.resize(archive.len() + 2 * super::BLOCK, 0);
    Ok(archive)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_export::{BLOCK, append};
    use ring::digest::{SHA256, digest};
    use serde_json::Value;

    #[test]
    fn project_backup_seals_six_documents_and_manifest_for_isolated_restore() {
        let id = Uuid::nil();
        let draft = json!({
            "version_id":"root", "sections":[{"kind":"verse","text":"Synthetic 海"}],
            "melody":[{"pitch":60,"start":0,"end":4}], "alignment":null,
        });
        let mut current = draft.clone();
        current["editable"] = json!(true);
        current["forbidden_words"] = json!([]);
        current["revision"] = json!(3);
        current["head_revision"] = json!(1);
        let mut node = draft;
        node["revision"] = json!(1);
        node["parent_revision"] = Value::Null;
        node["merge_revision"] = Value::Null;
        node["fork"] = json!(false);
        node["attached_version_id"] = json!("output");
        let docs = [
            json!({"id":id,"name":"Synthetic","description":"","budget_credits":"100"}),
            json!([{"id":"song","title":"Tide","project_id":id}]),
            json!([
                {"id":"root","song_id":"song","version_number":1,"parent_version_id":null,"generation_job_id":null},
                {"id":"output","song_id":"song","version_number":2,"parent_version_id":"root","generation_job_id":"job"}
            ]),
            json!([current]),
            json!([{"id":"job","song_id":"song","source_version_id":"root","source_revision":3,"source_snapshot_revision":1,"version_id":"output","status":"succeeded"}]),
            json!([node]),
        ];
        let mut bytes = Vec::new();
        let mut entries = Vec::new();
        for ((path, _), doc) in FILES.iter().zip(&docs) {
            let mut entry = append(&mut bytes, path, &serde_json::to_vec(doc).unwrap()).unwrap();
            entry.records = doc.as_array().map_or(1, Vec::len);
            entries.push(entry);
        }
        let start = bytes.len();
        let bytes = seal(bytes, id, entries, OffsetDateTime::UNIX_EPOCH).unwrap();
        let body = |offset| {
            let field = std::str::from_utf8(&bytes[offset + 124..offset + 135]).unwrap();
            let n = usize::from_str_radix(field, 8).unwrap();
            &bytes[offset + BLOCK..offset + BLOCK + n]
        };
        let manifest = body(start);
        let meta: Value = serde_json::from_slice(manifest).unwrap();
        assert_eq!(meta["format"], "quya-backup");
        assert_eq!(meta["files"][5]["path"], "history.json");
        assert_eq!(meta["files"][2]["records"], 2);
        assert!(Uuid::parse_str(meta["snapshot_id"].as_str().unwrap()).is_ok());
        let sums = body(start + BLOCK + manifest.len().next_multiple_of(BLOCK));
        assert_eq!(
            sums,
            format!(
                "{}  manifest.json\n",
                hex::encode(digest(&SHA256, manifest))
            )
            .as_bytes()
        );
        assert!(bytes.ends_with(&[0; 2 * BLOCK]));
        if std::env::var_os("QUYA_WRITE_BACKUP_FIXTURE").is_some() {
            let target = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../target");
            std::fs::create_dir_all(&target).unwrap();
            std::fs::write(target.join("quya-synthetic-backup.tar"), bytes).unwrap();
        }
    }
}
