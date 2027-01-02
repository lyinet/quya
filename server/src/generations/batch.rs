//! Song-scoped selection. An omitted confirmation is always a read-only quote.
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use sqlx::{Acquire, FromRow};
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    FAILED_PREVIEWS, GenerationError, JobStatus, MOCK_MUSIC_COST, Workspace, bump_queue_version,
    lock_queue,
};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum GenerationAction {
    Retry,
    Cancel,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct GenerationBatch {
    action: GenerationAction,
    #[schema(minimum = 0)]
    queue_version: i64,
    #[schema(min_items = 1, max_items = 50)]
    job_ids: Vec<Uuid>,
    /// Omit for preview. Echo each quoted amount in job order. Zero never authorizes a write.
    #[schema(min_items = 1, max_items = 50)]
    confirmed_credits: Option<Vec<i64>>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum GenerationOutcome {
    Ready,
    Unavailable,
    Superseded,
    Unsettled,
    Insufficient,
    Changed,
    Failed,
    Retried,
    Cancelled,
}

#[derive(Serialize, ToSchema)]
pub struct GenerationItem {
    job_id: Uuid,
    status: GenerationOutcome,
    credits: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    replacement_id: Option<Uuid>,
}

#[derive(Serialize, ToSchema)]
pub struct GenerationReceipt {
    action: GenerationAction,
    preview: bool,
    queue_version: i64,
    items: Vec<GenerationItem>,
}

#[derive(FromRow)]
struct Candidate {
    id: Uuid,
    status: JobStatus,
    retryable: bool,
    refunded: bool,
    open_hold: Option<i64>,
}

impl Candidate {
    fn quote(&self, action: GenerationAction) -> Result<i64, GenerationOutcome> {
        use GenerationOutcome::*;
        match (action, self.status) {
            (GenerationAction::Retry, JobStatus::Failed) if !self.retryable => Err(Superseded),
            (GenerationAction::Retry, JobStatus::Failed) if self.refunded => {
                Ok(MOCK_MUSIC_COST.into())
            }
            (GenerationAction::Retry, JobStatus::Failed) => Err(Unsettled),
            (GenerationAction::Cancel, JobStatus::Queued | JobStatus::Running) => {
                self.open_hold.filter(|n| *n > 0).ok_or(Unsettled)
            }
            _ => Err(Unavailable),
        }
    }
}

impl GenerationBatch {
    fn validate(&self) -> Result<(), GenerationError> {
        let count = self.job_ids.len();
        if self.queue_version < 0
            || !(1..=50).contains(&count)
            || self.job_ids.iter().collect::<HashSet<_>>().len() != count
            || self.confirmed_credits.as_ref().is_some_and(|amounts| {
                amounts.len() != count
                    || amounts.iter().any(|n| *n < 0)
                    || !amounts.iter().any(|n| *n > 0)
            })
        {
            return Err(GenerationError::InvalidBatch);
        }
        Ok(())
    }

    // Allocate available credits in selection order. Never upgrade a previewed
    // skip into a reservation, even when the balance increased meanwhile.
    fn plan(&self, rows: Vec<Candidate>, mut balance: i64) -> Vec<GenerationItem> {
        use GenerationOutcome::*;
        let candidates: HashMap<_, _> = rows.into_iter().map(|row| (row.id, row)).collect();
        self.job_ids
            .iter()
            .enumerate()
            .map(|(index, &job_id)| {
                let quote = candidates
                    .get(&job_id)
                    .ok_or(Unavailable)
                    .and_then(|row| row.quote(self.action));
                let (status, credits) = match quote {
                    Err(status) => (status, 0),
                    Ok(amount) if self.action == GenerationAction::Retry && amount > balance => {
                        (Insufficient, 0)
                    }
                    Ok(amount)
                        if self
                            .confirmed_credits
                            .as_ref()
                            .is_some_and(|values| values[index] != amount) =>
                    {
                        (Changed, 0)
                    }
                    Ok(amount) => {
                        if self.action == GenerationAction::Retry {
                            balance -= amount;
                        }
                        (Ready, amount)
                    }
                };
                GenerationItem {
                    job_id,
                    status,
                    credits,
                    replacement_id: None,
                }
            })
            .collect()
    }
}

impl Workspace {
    pub async fn generation_batch(
        &self,
        song_id: Uuid,
        input: GenerationBatch,
    ) -> Result<GenerationReceipt, GenerationError> {
        use GenerationOutcome::*;
        input.validate()?;
        let preview = input.confirmed_credits.is_none();
        let mut tx = self.db.begin().await?;
        let mut version = lock_queue(&mut tx).await?;
        if input.queue_version != version {
            return Err(GenerationError::QueueConflict);
        }
        // Running -> succeeded need not bump the queue version. Lock and recheck
        // the selected jobs before reading the account, in the worker's lock order.
        let rows = sqlx::query_as::<_, Candidate>(&format!(
            "SELECT j.id, j.status, COALESCE(p.retryable, FALSE) AS retryable,
                    COALESCE(r.kind='refund' AND r.balance_delta=f.held_amount
                             AND -r.frozen_delta=f.held_amount
                             AND jsonb_typeof(j.params->'sections')='array', FALSE) AS refunded,
                    CASE WHEN r.id IS NULL THEN f.held_amount END AS open_hold
             FROM active_generation_jobs j
             LEFT JOIN ({FAILED_PREVIEWS}) p ON p.id=j.id
             LEFT JOIN credit_ledger f ON f.user_id=j.user_id AND f.id=j.freeze_id
             LEFT JOIN credit_ledger r ON r.user_id=j.user_id AND r.freeze_id=f.id
             WHERE j.user_id=$1 AND j.song_id=$2 AND j.id=ANY($3)
               AND j.source_draft_id IS NOT NULL AND j.freeze_id IS NOT NULL
             ORDER BY j.id FOR UPDATE OF j"
        ))
        .bind(self.user_id)
        .bind(song_id)
        .bind(&input.job_ids)
        .fetch_all(&mut *tx)
        .await?;
        let balance = if input.action == GenerationAction::Retry {
            sqlx::query_scalar("SELECT balance FROM credit_accounts WHERE user_id=$1 FOR UPDATE")
                .bind(self.user_id)
                .fetch_optional(&mut *tx)
                .await?
                .unwrap_or(0)
        } else {
            0
        };
        let mut items = input.plan(rows, balance);
        if !preview {
            let mut changed = false;
            for item in items.iter_mut().filter(|item| item.status == Ready) {
                // Roll back both the job and its ledger/event writes on any item failure.
                let mut savepoint = tx.begin().await?;
                let result = match input.action {
                    GenerationAction::Retry => self
                        .retry_failed_preview(&mut savepoint, item.job_id)
                        .await
                        .map(Some),
                    GenerationAction::Cancel => {
                        let refund = self
                            .cancel_locked_generation(&mut savepoint, item.job_id)
                            .await;
                        match refund {
                            Ok(n) if n == item.credits => Ok(None),
                            _ => Err(GenerationError::Changed),
                        }
                    }
                };
                match result {
                    Ok(replacement) => {
                        savepoint.commit().await?;
                        item.status = if replacement.is_some() {
                            Retried
                        } else {
                            Cancelled
                        };
                        item.replacement_id = replacement;
                        changed = true;
                    }
                    Err(_) => {
                        savepoint.rollback().await?;
                        item.status = Failed;
                        item.credits = 0;
                    }
                }
            }
            if changed {
                version = bump_queue_version(&mut tx).await?;
            }
        }
        tx.commit().await?;
        Ok(GenerationReceipt {
            action: input.action,
            preview,
            queue_version: version,
            items,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use GenerationOutcome::*;

    fn request(action: GenerationAction, count: u128) -> GenerationBatch {
        GenerationBatch {
            action,
            queue_version: 7,
            job_ids: (1..=count).map(Uuid::from_u128).collect(),
            confirmed_credits: None,
        }
    }

    fn candidate(id: u128, status: JobStatus) -> Candidate {
        Candidate {
            id: Uuid::from_u128(id),
            status,
            retryable: true,
            refunded: true,
            open_hold: None,
        }
    }

    #[test]
    fn selected_jobs_validate_scope_size_and_confirmation() {
        let mut input = request(GenerationAction::Retry, 50);
        assert!(input.validate().is_ok());
        input.job_ids[0] = input.job_ids[1];
        assert!(input.validate().is_err());
        for count in [0, 51] {
            assert!(request(GenerationAction::Cancel, count).validate().is_err());
        }
        let mut input = request(GenerationAction::Cancel, 2);
        for values in [vec![0, 0], vec![5, -1], vec![5], vec![5, 5, 5]] {
            input.confirmed_credits = Some(values);
            assert!(input.validate().is_err());
        }
        input.confirmed_credits = Some(vec![0, 5]);
        assert!(input.validate().is_ok());
        input.queue_version = -1;
        assert!(input.validate().is_err());
        let invalid = serde_json::json!({"action":"retry", "job_ids":[Uuid::nil()], "queue_version":0, "user_id":Uuid::nil()});
        assert!(serde_json::from_value::<GenerationBatch>(invalid).is_err());
    }

    #[test]
    fn selected_jobs_retry_only_refunded_latest_failures_in_input_order() {
        let mut input = request(GenerationAction::Retry, 6);
        let rows = || {
            vec![
                candidate(6, JobStatus::Failed),
                candidate(4, JobStatus::Succeeded),
                Candidate {
                    refunded: false,
                    ..candidate(2, JobStatus::Failed)
                },
                Candidate {
                    retryable: false,
                    ..candidate(3, JobStatus::Failed)
                },
                candidate(1, JobStatus::Failed),
            ]
        };
        let preview = input.plan(rows(), 9);
        assert_eq!(
            preview.iter().map(|item| item.job_id).collect::<Vec<_>>(),
            input.job_ids
        );
        assert_eq!(
            preview.iter().map(|item| item.status).collect::<Vec<_>>(),
            [
                Ready,
                Unsettled,
                Superseded,
                Unavailable,
                Unavailable,
                Insufficient
            ]
        );
        let amounts: Vec<_> = preview.iter().map(|item| item.credits).collect();
        assert_eq!(amounts, [5, 0, 0, 0, 0, 0]);
        input.confirmed_credits = Some(amounts);
        assert_eq!(input.plan(rows(), 4)[0].status, Insufficient);
        assert_eq!(input.plan(rows(), 10)[5].status, Changed);
    }

    #[test]
    fn selected_jobs_cancel_only_open_matching_holds_even_after_running_completes() {
        let mut input = request(GenerationAction::Cancel, 5);
        let rows = || {
            vec![
                Candidate {
                    open_hold: Some(3),
                    ..candidate(1, JobStatus::Queued)
                },
                Candidate {
                    open_hold: Some(7),
                    ..candidate(2, JobStatus::Running)
                },
                candidate(3, JobStatus::Cancelled),
                candidate(4, JobStatus::Queued),
                candidate(5, JobStatus::Failed),
            ]
        };
        let preview = input.plan(rows(), 0);
        assert_eq!(
            preview.iter().map(|item| item.credits).collect::<Vec<_>>(),
            [3, 7, 0, 0, 0]
        );
        input.confirmed_credits = Some(vec![5, 7, 0, 0, 0]);
        let mut current = rows();
        current[1].status = JobStatus::Succeeded;
        let receipt = input.plan(current, 0);
        assert_eq!(
            receipt.iter().map(|item| item.status).collect::<Vec<_>>(),
            [Changed, Unavailable, Unavailable, Unsettled, Unavailable]
        );
        assert!(receipt.iter().all(|item| item.credits == 0));
    }
}
