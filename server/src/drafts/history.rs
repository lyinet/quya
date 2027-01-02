//! Immutable snapshots inside a single editable draft. 草稿内的历史快照与分支。
mod merge;

use super::{DETAIL, Draft, DraftError, LyricAlignment, LyricSection, MelodyNote};
use crate::repository::Workspace;
use merge::MergePlan;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection, types::Json};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(FromRow, Serialize, ToSchema)]
pub struct DraftNode {
    revision: i32,
    parent_revision: Option<i32>,
    /// Second source of a merge. 合并右侧来源。合併右側來源。
    #[serde(skip_serializing_if = "Option::is_none")]
    merge_revision: Option<i32>,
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
    Merge,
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
    /// Required only for a merge. The source above is the left snapshot.
    #[serde(default, deserialize_with = "super::present")]
    merge: Option<MergePlan>,
}

impl ChangeHead {
    fn valid(&self) -> bool {
        if !(1..=self.revision).contains(&self.source) {
            return false;
        }
        match (&self.action, &self.merge) {
            (HistoryAction::Merge, Some(plan)) => plan.valid(self.source, self.revision),
            (HistoryAction::Fork | HistoryAction::Switch, None) => true,
            _ => false,
        }
    }

    fn target(&self, write_revision: i32) -> Result<i32, DraftError> {
        if self.revision != write_revision {
            return Err(DraftError::Changed);
        }
        let next = write_revision.checked_add(1).ok_or(DraftError::Invalid)?;
        Ok(match self.action {
            HistoryAction::Fork | HistoryAction::Merge => next,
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
    merge_revision: Option<i32>,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO draft_snapshots (draft_id, revision, parent_revision, fork, merge_revision, sections, melody, alignment)
         SELECT draft_id, revision, $2, $3, $4, sections, melody, alignment FROM lyrics
         WHERE draft_id = $1 RETURNING revision",
    )
    .bind(id)
    .bind(parent)
    .bind(fork)
    .bind(merge_revision)
    .fetch_one(db)
    .await?;
    Ok(())
}

impl Workspace {
    pub async fn draft_history(&self, id: Uuid) -> sqlx::Result<Vec<DraftNode>> {
        let rows = sqlx::query_as(
            "SELECT h.revision, h.parent_revision, h.fork, h.merge_revision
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
        if !input.valid() {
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
        let snapshot = |revision: i32| {
            sqlx::query_as::<_, DraftSnapshot>(SNAPSHOT)
                .bind(self.user_id)
                .bind(id)
                .bind(revision)
        };
        let left = snapshot(input.source).fetch_one(&mut *tx).await?;
        let merge_revision = input.merge.as_ref().map(|plan| plan.right);
        let source = if let Some(plan) = input.merge {
            let right = snapshot(plan.right).fetch_one(&mut *tx).await?;
            plan.apply(left, right, target)?
        } else {
            left
        };
        super::review::remap(&mut tx, &current, &source.sections, None, true).await?;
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
        if !matches!(input.action, HistoryAction::Switch) {
            record(&mut tx, id, Some(input.source), true, merge_revision).await?;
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
            merge: None,
        };
        assert_eq!(change.target(8).unwrap(), 9);
        change.action = HistoryAction::Switch;
        assert_eq!(change.target(8).unwrap(), 2);
    }

    #[test]
    fn stale_writers_and_revision_overflow_cannot_reuse_a_history_number() {
        for action in [
            HistoryAction::Fork,
            HistoryAction::Switch,
            HistoryAction::Merge,
        ] {
            let change = ChangeHead {
                action,
                revision: i32::MAX,
                source: 1,
                merge: None,
            };
            assert!(matches!(change.target(7), Err(DraftError::Changed)));
            assert!(matches!(change.target(i32::MAX), Err(DraftError::Invalid)));
        }
    }
}
