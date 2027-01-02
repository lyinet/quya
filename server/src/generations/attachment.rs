//! Assign an existing generated version to its source snapshot, without editing lyrics.
use super::{DETAIL, Generation, GenerationError};
use crate::repository::Workspace;
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct GenerationAttachment {
    draft_id: Uuid,
    #[schema(minimum = 1)]
    snapshot_revision: i32,
    version_id: Uuid,
    /// Desired state, not a toggle. Repeating a lost response is safe.
    attached: bool,
}

const LOCK_OUTPUT: &str = "SELECT v.id FROM generation_tasks j
    JOIN draft_snapshots h ON h.draft_id = j.source_draft_id AND h.revision = j.snapshot_revision
    JOIN song_versions v ON v.generation_job_id = j.id AND v.song_id = j.song_id
    WHERE j.user_id = $1 AND j.id = $2 AND h.draft_id = $3 AND h.revision = $4
        AND v.id = $5 AND j.status = 'succeeded' AND v.audio_url IS NOT NULL
    FOR UPDATE OF h, v";

const ATTACH: &str = "INSERT INTO draft_generation_attachments (draft_id, revision, version_id)
    VALUES ($1, $2, $3) ON CONFLICT (draft_id, revision) DO NOTHING";

const DETACH: &str = "DELETE FROM draft_generation_attachments
    WHERE draft_id = $1 AND revision = $2 AND version_id = $3";

impl Workspace {
    pub async fn set_generation_attachment(
        &self,
        id: Uuid,
        input: GenerationAttachment,
    ) -> Result<Generation, GenerationError> {
        if input.snapshot_revision < 1 {
            return Err(GenerationError::Invalid);
        }
        let mut tx = self.db.begin().await?;
        // Serialize competing replays on the same snapshot and guard against
        // concurrent version deletion. Never use the draft's mutable head here.
        sqlx::query(LOCK_OUTPUT)
            .bind(self.user_id)
            .bind(id)
            .bind(input.draft_id)
            .bind(input.snapshot_revision)
            .bind(input.version_id)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query(if input.attached { ATTACH } else { DETACH })
            .bind(input.draft_id)
            .bind(input.snapshot_revision)
            .bind(input.version_id)
            .execute(&mut *tx)
            .await?;
        let result: Generation = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if result.attached_version_id != input.attached.then_some(input.version_id) {
            return Err(GenerationError::AttachmentConflict);
        }
        tx.commit().await?;
        Ok(result)
    }
}
