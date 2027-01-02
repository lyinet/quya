//! Only authenticated owners manage links. Anonymous reads never load a user.
use rand::{RngCore, rngs::OsRng};
use ring::digest::{SHA256, digest};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgConnection, PgPool, Row};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{drafts::LyricSection, repository::Workspace};

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ShareScope {
    Project,
    Version,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ShareDuration {
    #[schema(minimum = 1, maximum = 2592000)]
    #[serde(deserialize_with = "duration_seconds")]
    expires_in_seconds: u32,
}

fn duration_seconds<'de, D: serde::Deserializer<'de>>(input: D) -> Result<u32, D::Error> {
    let seconds = u32::deserialize(input)?;
    if !(1..=2_592_000).contains(&seconds) {
        return Err(serde::de::Error::custom("Invalid lifetime"));
    }
    Ok(seconds)
}

#[derive(Serialize, FromRow, ToSchema)]
pub struct ShareLink {
    id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    expires_at: OffsetDateTime,
}

// Deliberately no Debug. The token is never persisted or returned in a list.
#[derive(Serialize, ToSchema)]
pub struct CreatedShare {
    link: ShareLink,
    token: String,
}

#[derive(Serialize, ToSchema)]
pub struct SharedLyrics {
    project_name: String,
    expires_in_ms: i64,
    versions: Vec<SharedVersion>,
}

#[derive(Serialize, ToSchema)]
pub struct SharedVersion {
    song_title: String,
    version_number: i32,
    is_release: bool,
    revision: Option<i32>,
    sections: Vec<LyricSection>,
}

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn token_hash(token: &str) -> sqlx::Result<Vec<u8>> {
    if token.len() != 64
        || !token
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(sqlx::Error::RowNotFound);
    }
    Ok(digest(&SHA256, token.as_bytes()).as_ref().to_vec())
}

impl Workspace {
    // Hold the project until creation commits, so moving to trash invalidates
    // even a link created concurrently with the move.
    async fn share_target(
        &self,
        conn: &mut PgConnection,
        scope: ShareScope,
        id: Uuid,
    ) -> sqlx::Result<(Uuid, Option<Uuid>)> {
        let (project, version) = match scope {
            ShareScope::Project => (Some(id), None),
            ShareScope::Version => (None, Some(id)),
        };
        let project = sqlx::query_scalar(include_str!("shares/target.sql"))
            .bind(self.user_id)
            .bind(project)
            .bind(version)
            .fetch_one(conn)
            .await?;
        Ok((project, version))
    }

    pub async fn create_share(
        &self,
        scope: ShareScope,
        id: Uuid,
        duration: ShareDuration,
    ) -> sqlx::Result<CreatedShare> {
        let mut tx = self.db.begin().await?;
        let (project, version) = self.share_target(&mut tx, scope, id).await?;
        let token = generate_token();
        let link = sqlx::query_as(
            "INSERT INTO share_links (project_id, version_id, token_hash, expires_at)
             VALUES ($1, $2, $3, clock_timestamp() + make_interval(secs => $4))
             RETURNING id, created_at, expires_at",
        )
        .bind(project)
        .bind(version)
        .bind(token_hash(&token)?)
        .bind(f64::from(duration.expires_in_seconds))
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(CreatedShare { link, token })
    }

    pub async fn share_links(&self, scope: ShareScope, id: Uuid) -> sqlx::Result<Vec<ShareLink>> {
        let mut tx = self.db.begin().await?;
        let (project, version) = self.share_target(&mut tx, scope, id).await?;
        let links = sqlx::query_as(
            "SELECT id, created_at, expires_at FROM share_links
             WHERE project_id = $1 AND version_id IS NOT DISTINCT FROM $2
               AND expires_at > clock_timestamp() ORDER BY created_at DESC, id",
        )
        .bind(project)
        .bind(version)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(links)
    }

    pub async fn revoke_share(&self, id: Uuid) -> sqlx::Result<()> {
        sqlx::query(
            "DELETE FROM share_links WHERE id = $1 AND project_id IN
             (SELECT id FROM projects WHERE user_id = $2) RETURNING id",
        )
        .bind(id)
        .bind(self.user_id)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }
}

// Never serialize raw JSONB, which can also carry private line annotations.
fn shared_sections(value: Option<Value>) -> Vec<LyricSection> {
    let Some(Value::Array(items)) = value else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|mut v| {
            let fields = v.as_object_mut()?;
            let mut section = LyricSection {
                energy_plan: None,
                arrangement: None,
                kind: serde_json::from_value(fields.remove("kind")?).ok()?,
                text: fields.get("text")?.as_str()?.to_owned(),
                chords: fields
                    .remove("chords")
                    .and_then(|c| serde_json::from_value(c).ok())
                    .unwrap_or_default(),
            };
            if !section.valid() {
                section.chords.clear();
            }
            section.valid().then_some(section)
        })
        .collect()
}

pub async fn check_share(db: &PgPool, token: &str) -> sqlx::Result<()> {
    sqlx::query(
        "SELECT 1 FROM share_links a JOIN projects p ON p.id = a.project_id
         WHERE a.token_hash = $1 AND p.deleted_at IS NULL AND a.expires_at > clock_timestamp()",
    )
    .bind(token_hash(token)?)
    .fetch_one(db)
    .await?;
    Ok(())
}

pub async fn shared_lyrics(db: &PgPool, token: &str) -> sqlx::Result<SharedLyrics> {
    let rows = sqlx::query(include_str!("shares/read.sql"))
        .bind(token_hash(token)?)
        .fetch_all(db)
        .await?;
    let first = rows.first().ok_or(sqlx::Error::RowNotFound)?;
    let project_name = first.try_get("project_name")?;
    let expires_at: OffsetDateTime = first.try_get("expires_at")?;
    let checked_at: OffsetDateTime = first.try_get("checked_at")?;
    let mut versions = Vec::new();
    for row in rows {
        if let Some(version_number) = row.try_get("version_number")? {
            versions.push(SharedVersion {
                song_title: row.try_get("song_title")?,
                version_number,
                is_release: row.try_get("is_release")?,
                revision: row.try_get("revision")?,
                sections: shared_sections(row.try_get("sections")?),
            });
        }
    }
    let expires_in_ms = (expires_at - checked_at).whole_milliseconds() as i64;
    if expires_in_ms <= 0 {
        return Err(sqlx::Error::RowNotFound);
    }
    Ok(SharedLyrics {
        project_name,
        expires_in_ms,
        versions,
    })
}

#[cfg(test)]
mod tests;
