//! A deleted project keeps its original rows and queue slots until purge.
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    artifacts::ArtifactStore,
    generations::{bump_queue_version, lock_queue},
    repository::{Page, Workspace},
};

#[derive(FromRow, Serialize, ToSchema)]
pub struct TrashedProject {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    #[serde(with = "time::serde::rfc3339")]
    pub deleted_at: OffsetDateTime,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RestoreProject {
    #[serde(with = "time::serde::rfc3339")]
    pub deleted_at: OffsetDateTime,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PurgeProject {
    #[serde(with = "time::serde::rfc3339")]
    pub deleted_at: OffsetDateTime,
    pub confirm: bool,
}

pub enum ProjectChange {
    Trash,
    Restore(OffsetDateTime),
    Purge(OffsetDateTime),
}

#[derive(Debug, thiserror::Error)]
pub enum TrashError {
    #[error("The project state changed")]
    Changed,
    #[error("A generation is running")]
    Running,
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

impl ProjectChange {
    fn check(&self, deleted: Option<OffsetDateTime>) -> Result<(), TrashError> {
        let expected = match self {
            Self::Trash => None,
            Self::Restore(at) | Self::Purge(at) => Some(*at),
        };
        if expected != deleted {
            return Err(TrashError::Changed);
        }
        Ok(())
    }
}

impl Workspace {
    pub async fn project_trash(&self, page: Page) -> sqlx::Result<Vec<TrashedProject>> {
        sqlx::query_as(
            "SELECT id, name, description, deleted_at FROM projects
             WHERE user_id=$1 AND deleted_at IS NOT NULL
             ORDER BY deleted_at DESC, id DESC LIMIT $2 OFFSET $3",
        )
        .bind(self.user_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn change_project(&self, id: Uuid, change: ProjectChange) -> Result<(), TrashError> {
        let mut tx = self.db.begin().await?;
        // A claim, submission, reorder or batch cancellation cannot cross this
        // boundary. Do not hide a running attempt from lease recovery.
        lock_queue(&mut tx).await?;
        let deleted = sqlx::query_scalar(
            "SELECT deleted_at FROM projects WHERE user_id=$1 AND id=$2 FOR UPDATE",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        change.check(deleted)?;
        let running: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM generation_jobs j JOIN songs s ON s.id=j.song_id
             WHERE s.user_id=$1 AND s.project_id=$2 AND j.user_id=$1 AND j.status='running')",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if running {
            return Err(TrashError::Running);
        }
        match change {
            ProjectChange::Trash => {
                sqlx::query(
                    "UPDATE projects SET deleted_at=clock_timestamp()
                     WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL RETURNING id",
                )
                .bind(self.user_id)
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
                // Restoring a private project must not revive external access.
                sqlx::query("DELETE FROM share_links WHERE project_id = $1")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            ProjectChange::Restore(at) => {
                sqlx::query(
                    "UPDATE projects SET deleted_at=NULL
                     WHERE user_id=$1 AND id=$2 AND deleted_at=$3 RETURNING id",
                )
                .bind(self.user_id)
                .bind(id)
                .bind(at)
                .fetch_one(&mut *tx)
                .await?;
            }
            ProjectChange::Purge(at) => {
                // Only pending reservations are refundable. Preserve the
                // immutable account ledger and independent template copies.
                let pending: Vec<Uuid> = sqlx::query_scalar(
                    "SELECT j.id FROM generation_jobs j JOIN songs s ON s.id=j.song_id
                     WHERE s.user_id=$1 AND s.project_id=$2 AND j.user_id=$1
                       AND j.status='queued' AND j.freeze_id IS NOT NULL
                     ORDER BY j.id FOR UPDATE OF j",
                )
                .bind(self.user_id)
                .bind(id)
                .fetch_all(&mut *tx)
                .await?;
                for job in pending {
                    self.cancel_locked_generation(&mut tx, job).await?;
                }
                sqlx::query(
                    "INSERT INTO project_artifact_cleanup (job_id, attempt)
                     SELECT j.id, j.attempts FROM generation_jobs j JOIN songs s ON s.id=j.song_id
                     WHERE s.user_id=$1 AND s.project_id=$2 AND j.user_id=$1
                       AND j.freeze_id IS NOT NULL AND j.attempts > 0",
                )
                .bind(self.user_id)
                .bind(id)
                .execute(&mut *tx)
                .await?;
                // The ownership FKs cascade through songs, versions, lyrics,
                // blind results, jobs, progress events and song-bound genes.
                sqlx::query(
                    "DELETE FROM projects WHERE user_id=$1 AND id=$2 AND deleted_at=$3 RETURNING id",
                )
                .bind(self.user_id).bind(id).bind(at).fetch_one(&mut *tx).await?;
            }
        }
        bump_queue_version(&mut tx).await?;
        tx.commit().await?;
        Ok(())
    }
}

// Discard only after commit. Removal is idempotent even with multiple workers.
pub async fn clean_project_audio(db: &PgPool, store: &impl ArtifactStore) -> sqlx::Result<()> {
    let keys: Vec<(Uuid, i32)> =
        sqlx::query_as("SELECT job_id, attempt FROM project_artifact_cleanup LIMIT 32")
            .fetch_all(db)
            .await?;
    for (job, attempt) in keys {
        if store.discard(job, attempt).await.is_ok() {
            sqlx::query("DELETE FROM project_artifact_cleanup WHERE job_id=$1 AND attempt=$2")
                .bind(job)
                .bind(attempt)
                .execute(db)
                .await?;
        } else {
            tracing::warn!("Could not remove a purged preview. Will retry.");
        }
    }
    Ok(())
}

#[test]
fn project_trash_rejects_stale_confirmations_and_active_purges() {
    use ProjectChange::*;
    let old = OffsetDateTime::UNIX_EPOCH;
    let new = old + time::Duration::microseconds(1);
    assert!(Trash.check(None).is_ok());
    assert!(Trash.check(Some(old)).is_err());
    for change in [Purge(old), Restore(old)] {
        assert!(change.check(None).is_err());
        assert!(change.check(Some(new)).is_err());
        assert!(change.check(Some(old)).is_ok());
    }
    for payload in [
        serde_json::json!({"deleted_at":"2027-01-01T00:00:00Z"}),
        serde_json::json!({"confirm":true}),
        serde_json::json!({"confirm":true,"deleted_at":"2027-01-01T00:00:00Z","user_id":"other"}),
    ] {
        assert!(serde_json::from_value::<PurgeProject>(payload).is_err());
    }
}
