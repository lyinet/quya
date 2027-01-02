//! Per-song bulk edits. A deletion always classifies the entire selection before
//! changing any rows, even if the caller lists children before their parent.
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use sqlx::{Acquire, Result};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::repository::Workspace;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BatchAction {
    Favorite,
    Unfavorite,
    PreviewDelete,
    Delete,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct VersionBatch {
    pub action: BatchAction,
    #[schema(min_items = 1, max_items = 100)]
    pub version_ids: Vec<Uuid>,
}

impl VersionBatch {
    pub fn valid(&self) -> bool {
        (1..=100).contains(&self.version_ids.len())
            && self.version_ids.iter().collect::<HashSet<_>>().len() == self.version_ids.len()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BatchStatus {
    Favorited,
    Unfavorited,
    Ready,
    Deleted,
    HasChildren,
    InUse,
    Unavailable,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct VersionOutcome {
    pub version_id: Uuid,
    pub status: BatchStatus,
}

fn ordered(ids: &[Uuid], statuses: HashMap<Uuid, BatchStatus>) -> Vec<VersionOutcome> {
    ids.iter()
        .map(|id| VersionOutcome {
            version_id: *id,
            status: statuses
                .get(id)
                .copied()
                .unwrap_or(BatchStatus::Unavailable),
        })
        .collect()
}

fn deletion_plan(ids: &[Uuid], rows: Vec<(Uuid, bool, bool)>) -> Vec<VersionOutcome> {
    let statuses = rows
        .into_iter()
        .map(|(id, children, referenced)| {
            let status = if children {
                BatchStatus::HasChildren
            } else if referenced {
                BatchStatus::InUse
            } else {
                BatchStatus::Ready
            };
            (id, status)
        })
        .collect();
    ordered(ids, statuses)
}

impl Workspace {
    pub async fn batch_versions(
        &self,
        song_id: Uuid,
        batch: VersionBatch,
    ) -> Result<Vec<VersionOutcome>> {
        let mut tx = self.db.begin().await?;
        // insert_version and release changes use the same song lock. Wait for
        // earlier writers before reading the tree with a fresh statement snapshot.
        sqlx::query("SELECT id FROM active_songs WHERE user_id = $1 AND id = $2 FOR NO KEY UPDATE")
            .bind(self.user_id)
            .bind(song_id)
            .fetch_one(&mut *tx)
            .await?;
        let ids = &batch.version_ids;
        let outcomes = match batch.action {
            BatchAction::Favorite | BatchAction::Unfavorite => {
                let favorite = batch.action == BatchAction::Favorite;
                let status = if favorite {
                    BatchStatus::Favorited
                } else {
                    BatchStatus::Unfavorited
                };
                let changed: Vec<Uuid> = sqlx::query_scalar(
                    "UPDATE song_versions SET favorite = $3
                     WHERE song_id = $1 AND id = ANY($2) RETURNING id",
                )
                .bind(song_id)
                .bind(ids)
                .bind(favorite)
                .fetch_all(&mut *tx)
                .await?;
                ordered(ids, changed.into_iter().map(|id| (id, status)).collect())
            }
            BatchAction::PreviewDelete | BatchAction::Delete => {
                let rows = sqlx::query_as(
                    "SELECT v.id,
                        EXISTS (SELECT 1 FROM song_versions c
                                WHERE c.song_id = v.song_id AND c.parent_version_id = v.id),
                        EXISTS (SELECT 1 FROM lyrics l JOIN generation_jobs j ON j.source_draft_id = l.draft_id
                                WHERE l.version_id = v.id)
                     FROM song_versions v WHERE v.song_id = $1 AND v.id = ANY($2)",
                ).bind(song_id).bind(ids).fetch_all(&mut *tx).await?;
                let mut plan = deletion_plan(ids, rows);
                if batch.action == BatchAction::Delete {
                    for outcome in &mut plan {
                        if outcome.status != BatchStatus::Ready {
                            continue;
                        }
                        // A generation can start referencing the lyrics after the
                        // check. Isolate FK conflicts so other leaves still commit.
                        let mut item = tx.begin().await?;
                        let result = sqlx::query(
                            "DELETE FROM song_versions WHERE song_id = $1 AND id = $2 RETURNING id",
                        )
                        .bind(song_id)
                        .bind(outcome.version_id)
                        .fetch_optional(&mut *item)
                        .await;
                        outcome.status = match result {
                            Ok(row) => {
                                item.commit().await?;
                                if row.is_some() {
                                    BatchStatus::Deleted
                                } else {
                                    BatchStatus::Unavailable
                                }
                            }
                            Err(sqlx::Error::Database(e)) if e.is_foreign_key_violation() => {
                                item.rollback().await?;
                                if e.constraint() == Some("song_versions_parent_fk") {
                                    BatchStatus::HasChildren
                                } else {
                                    BatchStatus::InUse
                                }
                            }
                            Err(error) => return Err(error),
                        };
                    }
                }
                plan
            }
        };
        tx.commit().await?;
        Ok(outcomes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_batch_requires_distinct_bounded_ids() {
        for count in [0, 1, 100, 101] {
            let request = VersionBatch {
                action: BatchAction::Favorite,
                version_ids: (0..count).map(|_| Uuid::new_v4()).collect(),
            };
            assert_eq!(request.valid(), matches!(count, 1 | 100));
        }
        let id = Uuid::new_v4();
        assert!(
            !VersionBatch {
                action: BatchAction::Delete,
                version_ids: vec![id, id]
            }
            .valid()
        );
    }

    #[test]
    fn version_batch_keeps_parent_blocked_and_reports_each_requested_id() {
        let [parent, leaf, unknown, draft] = std::array::from_fn(|_| Uuid::new_v4());
        let ids = [leaf, unknown, parent, draft];
        let plan = deletion_plan(
            &ids,
            vec![
                (draft, false, true),
                (parent, true, true),
                (leaf, false, false),
            ],
        );
        assert_eq!(
            plan.iter().map(|item| item.version_id).collect::<Vec<_>>(),
            ids
        );
        assert_eq!(
            plan.iter().map(|item| item.status).collect::<Vec<_>>(),
            [
                BatchStatus::Ready,
                BatchStatus::Unavailable,
                BatchStatus::HasChildren,
                BatchStatus::InUse
            ]
        );
    }
}
