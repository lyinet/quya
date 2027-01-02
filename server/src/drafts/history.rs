//! Immutable snapshots inside a single editable draft. 草稿内的历史快照与分支。
use super::{DETAIL, Draft, DraftError, LyricAlignment, LyricSection, MelodyNote};
use crate::repository::Workspace;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection, types::Json};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(FromRow, Serialize, ToSchema)]
pub struct DraftNode {
    revision: i32,
    parent_revision: Option<i32>,
    fork: bool,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct DraftSnapshot {
    draft_id: Uuid,
    revision: i32,
    #[sqlx(json)]
    sections: Vec<LyricSection>,
    #[sqlx(json)]
    melody: Vec<MelodyNote>,
    #[sqlx(json(nullable))]
    alignment: Option<LyricAlignment>,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
enum HistoryAction {
    Fork,
    Switch,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangeHead {
    action: HistoryAction,
    /// Last write revision returned by GET or PUT. 最近一次写入修订号。
    #[schema(minimum = 1)]
    revision: i32,
    /// Selected snapshot within this draft. 所选历史快照。
    #[schema(minimum = 1)]
    source: i32,
}

impl ChangeHead {
    fn target(&self, write_revision: i32) -> Result<i32, DraftError> {
        if self.revision != write_revision {
            return Err(DraftError::Changed);
        }
        let next = write_revision.checked_add(1).ok_or(DraftError::Invalid)?;
        Ok(match self.action {
            HistoryAction::Fork => next,
            HistoryAction::Switch => self.source,
        })
    }
}

const SNAPSHOT: &str = "SELECT h.draft_id, h.revision, h.sections, h.melody, h.alignment
     FROM draft_snapshots h JOIN lyrics l ON l.draft_id = h.draft_id
     JOIN song_versions v ON v.id = l.version_id JOIN active_songs s ON s.id = v.song_id
     WHERE s.user_id = $1 AND h.draft_id = $2 AND h.revision = $3";

pub(super) async fn record(
    db: &mut PgConnection,
    id: Uuid,
    parent: Option<i32>,
    fork: bool,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO draft_snapshots (draft_id, revision, parent_revision, fork, sections, melody, alignment)
         SELECT draft_id, revision, $2, $3, sections, melody, alignment FROM lyrics
         WHERE draft_id = $1 RETURNING revision",
    )
    .bind(id)
    .bind(parent)
    .bind(fork)
    .fetch_one(db)
    .await?;
    Ok(())
}

impl Workspace {
    pub async fn draft_history(&self, id: Uuid) -> sqlx::Result<Vec<DraftNode>> {
        let rows = sqlx::query_as(
            "SELECT h.revision, h.parent_revision, h.fork
             FROM draft_snapshots h JOIN lyrics l ON l.draft_id = h.draft_id
             JOIN song_versions v ON v.id = l.version_id JOIN active_songs s ON s.id = v.song_id
             WHERE s.user_id = $1 AND h.draft_id = $2 ORDER BY h.revision",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        if rows.is_empty() {
            return Err(sqlx::Error::RowNotFound);
        }
        Ok(rows)
    }

    pub async fn draft_snapshot(&self, id: Uuid, revision: i32) -> sqlx::Result<DraftSnapshot> {
        sqlx::query_as(SNAPSHOT)
            .bind(self.user_id)
            .bind(id)
            .bind(revision)
            .fetch_one(&self.db)
            .await
    }

    pub async fn change_head(&self, id: Uuid, input: ChangeHead) -> Result<Draft, DraftError> {
        if input.revision < 1 || input.source < 1 || input.source > input.revision {
            return Err(DraftError::Invalid);
        }
        let mut tx = self.db.begin().await?;
        let current = self
            .lock_draft(&mut tx, id)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        let target = input.target(current.revision)?;
        if target == current.head_revision {
            return Ok(current);
        }
        let source: DraftSnapshot = sqlx::query_as(SNAPSHOT)
            .bind(self.user_id)
            .bind(id)
            .bind(input.source)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE lyrics SET head_revision = $2, sections = $3, melody = $4, alignment = $5,
             revision = revision + 1, updated_at = clock_timestamp()
             WHERE draft_id = $1 AND revision = $6 RETURNING revision",
        )
        .bind(id)
        .bind(target)
        .bind(Json(source.sections))
        .bind(Json(source.melody))
        .bind(source.alignment.map(Json))
        .bind(input.revision)
        .fetch_one(&mut *tx)
        .await?;
        if matches!(input.action, HistoryAction::Fork) {
            record(&mut tx, id, Some(input.source), true).await?;
        }
        let draft = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(draft)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fork_allocates_from_the_write_revision_and_switch_reuses_a_snapshot() {
        let mut change = ChangeHead {
            action: HistoryAction::Fork,
            revision: 8,
            source: 2,
        };
        assert_eq!(change.target(8).unwrap(), 9);
        change.action = HistoryAction::Switch;
        assert_eq!(change.target(8).unwrap(), 2);
    }

    #[test]
    fn stale_writers_and_revision_overflow_cannot_reuse_a_history_number() {
        for action in [HistoryAction::Fork, HistoryAction::Switch] {
            let change = ChangeHead {
                action,
                revision: i32::MAX,
                source: 1,
            };
            assert!(matches!(change.target(7), Err(DraftError::Changed)));
            assert!(matches!(change.target(i32::MAX), Err(DraftError::Invalid)));
        }
    }
}
