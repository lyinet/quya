use serde::Serialize;
use serde_json::Value;
use sqlx::{Row, postgres::PgRow};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{Workspace, section_texts};

#[derive(Serialize, ToSchema)]
pub struct ComparedVersion {
    id: Uuid,
    song_id: Uuid,
    version_number: i32,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    cost_credits: i64,
    #[schema(required = true)]
    model: Option<String>,
    #[schema(value_type = Object)]
    params: Value,
    lyrics: Vec<String>,
}

#[derive(Serialize, ToSchema)]
pub struct VersionComparison {
    a: ComparedVersion,
    b: ComparedVersion,
}

#[derive(Debug, thiserror::Error)]
pub enum ComparisonError {
    #[error("Choose two different versions")]
    SameVersion,
    #[error("Choose versions of the same song")]
    DifferentSongs,
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

fn parameters(mut params: Value) -> Value {
    // Provenance and lyric content are not generation controls. A version's
    // own lyric snapshot can differ from its source after a restore.
    if let Some(fields) = params.as_object_mut() {
        for key in ["session_id", "sections", "reuse"] {
            fields.remove(key);
        }
    }
    params
}

fn snapshot(row: &PgRow) -> sqlx::Result<ComparedVersion> {
    Ok(ComparedVersion {
        id: row.try_get("id")?,
        song_id: row.try_get("song_id")?,
        version_number: row.try_get("version_number")?,
        created_at: row.try_get("created_at")?,
        cost_credits: row.try_get("cost_credits")?,
        model: row.try_get("model")?,
        params: parameters(row.try_get("params")?),
        lyrics: section_texts(row.try_get("sections")?),
    })
}

impl Workspace {
    pub async fn compare_versions(
        &self,
        a: Uuid,
        b: Uuid,
    ) -> Result<VersionComparison, ComparisonError> {
        if a == b {
            return Err(ComparisonError::SameVersion);
        }
        // Missing or inaccessible pairs yield zero rows. Only two owned IDs
        // can produce a song mismatch, and that row carries no version data.
        let rows = sqlx::query(include_str!("comparison.sql"))
            .bind(self.user_id)
            .bind(a)
            .bind(b)
            .fetch_all(&self.db)
            .await?;
        match rows.as_slice() {
            [first, second] => Ok(VersionComparison {
                a: snapshot(first)?,
                b: snapshot(second)?,
            }),
            [row] if !row.try_get::<bool, _>("same_song")? => Err(ComparisonError::DifferentSongs),
            _ => Err(sqlx::Error::RowNotFound.into()),
        }
    }
}

#[test]
fn comparison_keeps_saved_controls_separate_from_lyrics_and_provenance() {
    use serde_json::json;
    let params = json!({
        "session_id":"source", "sections":[{"text":"old"}], "reuse":{"base_draft_id":"other"},
        "direction":{"genre":"folk","instruments":["drums"]}, "provider_profile":"fast", "seed":0
    });
    assert_eq!(
        parameters(params),
        json!({
            "direction":{"genre":"folk","instruments":["drums"]}, "provider_profile":"fast", "seed":0
        })
    );
    assert_eq!(section_texts(None), Vec::<String>::new());
    assert_eq!(
        section_texts(Some(sqlx::types::Json(vec![
            json!({"text":"first","annotation":"omit"}),
            json!({"text":false}),
            json!({"text":"last"})
        ]))),
        ["first", "last"]
    );
}
