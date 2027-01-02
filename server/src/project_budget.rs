//! Project credit caps. Usage is reconstructed from the account ledger through
//! each generation's immutable freeze ID, so refunds and partial settlements
//! remain visible in the same budget view.
use serde::Serialize;
use sqlx::{FromRow, PgConnection};
use thiserror::Error;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::repository::Workspace;

pub const DEFAULT_BUDGET_CREDITS: i64 = 100;

#[derive(Debug, Error)]
pub enum ProjectBudgetError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("project budget is invalid")]
    InvalidBudget,
    #[error("project is unavailable")]
    NotFound,
    #[error("project budget is below current usage")]
    Conflict,
    #[error("project budget is exceeded")]
    Exceeded {
        budget: i64,
        used: i64,
        reserved: i64,
        estimate: i64,
    },
}

#[derive(Debug, FromRow)]
struct Summary {
    budget_credits: i64,
    used_credits: i64,
    reserved_credits: i64,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct ProjectBudgetEntry {
    pub id: Uuid,
    pub job_id: Uuid,
    /// freeze, settle or refund
    pub kind: String,
    pub balance_delta: i64,
    pub frozen_delta: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProjectBudget {
    pub project_id: Uuid,
    pub budget_credits: i64,
    pub used_credits: i64,
    pub reserved_credits: i64,
    pub remaining_credits: i64,
    pub entries: Vec<ProjectBudgetEntry>,
}

const SUMMARY: &str = "SELECT p.budget_credits,
    COALESCE((SELECT SUM(-l.frozen_delta - l.balance_delta)
              FROM credit_ledger l
              JOIN generation_jobs j ON j.freeze_id=l.freeze_id AND j.user_id=l.user_id
              JOIN songs s ON s.id=j.song_id AND s.user_id=j.user_id
              WHERE l.user_id=$1 AND s.project_id=p.id AND l.kind='settle'), 0)::BIGINT AS used_credits,
    COALESCE((SELECT SUM(f.frozen_delta)
              FROM credit_ledger f
              JOIN generation_jobs j ON j.freeze_id=f.id AND j.user_id=f.user_id
              JOIN songs s ON s.id=j.song_id AND s.user_id=j.user_id
              WHERE f.user_id=$1 AND s.project_id=p.id AND f.kind='freeze'
                AND j.status IN ('queued', 'running')), 0)::BIGINT AS reserved_credits
    FROM projects p
    WHERE p.user_id=$1 AND p.id=$2 AND p.deleted_at IS NULL";

async fn summary(
    conn: &mut PgConnection,
    user_id: Uuid,
    project_id: Uuid,
    lock: bool,
) -> Result<Summary, ProjectBudgetError> {
    let query = if lock {
        format!("{SUMMARY} FOR UPDATE")
    } else {
        SUMMARY.to_owned()
    };
    sqlx::query_as(&query)
        .bind(user_id)
        .bind(project_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(ProjectBudgetError::NotFound)
}

fn remaining(summary: &Summary) -> Result<i64, ProjectBudgetError> {
    summary
        .budget_credits
        .checked_sub(summary.used_credits)
        .and_then(|value| value.checked_sub(summary.reserved_credits))
        .ok_or(ProjectBudgetError::Conflict)
}

fn ensure_capacity(summary: &Summary, estimate: i64) -> Result<(), ProjectBudgetError> {
    let total = summary
        .used_credits
        .checked_add(summary.reserved_credits)
        .and_then(|value| value.checked_add(estimate))
        .ok_or(ProjectBudgetError::Exceeded {
            budget: summary.budget_credits,
            used: summary.used_credits,
            reserved: summary.reserved_credits,
            estimate,
        })?;
    if total > summary.budget_credits {
        return Err(ProjectBudgetError::Exceeded {
            budget: summary.budget_credits,
            used: summary.used_credits,
            reserved: summary.reserved_credits,
            estimate,
        });
    }
    Ok(())
}

async fn snapshot(
    conn: &mut PgConnection,
    user_id: Uuid,
    project_id: Uuid,
) -> Result<ProjectBudget, ProjectBudgetError> {
    let summary = summary(conn, user_id, project_id, false).await?;
    let entries = sqlx::query_as(
        "SELECT l.id, j.id AS job_id, l.kind, l.balance_delta, l.frozen_delta, l.created_at
         FROM credit_ledger l
         JOIN generation_jobs j ON j.freeze_id=l.id AND j.user_id=l.user_id
         JOIN songs s ON s.id=j.song_id AND s.user_id=j.user_id
         WHERE l.user_id=$1 AND s.project_id=$2 AND l.kind IN ('freeze','settle','refund')
         ORDER BY l.created_at DESC, l.id DESC LIMIT 100",
    )
    .bind(user_id)
    .bind(project_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(ProjectBudget {
        project_id,
        budget_credits: summary.budget_credits,
        used_credits: summary.used_credits,
        reserved_credits: summary.reserved_credits,
        remaining_credits: remaining(&summary)?,
        entries,
    })
}

impl Workspace {
    pub async fn project_budget(
        &self,
        project_id: Uuid,
    ) -> Result<ProjectBudget, ProjectBudgetError> {
        let mut tx = self.db.begin().await?;
        let budget = snapshot(&mut tx, self.user_id, project_id).await?;
        tx.commit().await?;
        Ok(budget)
    }

    pub async fn set_project_budget(
        &self,
        project_id: Uuid,
        budget_credits: i64,
    ) -> Result<ProjectBudget, ProjectBudgetError> {
        if budget_credits < 0 {
            return Err(ProjectBudgetError::InvalidBudget);
        }
        let mut tx = self.db.begin().await?;
        let current = summary(&mut tx, self.user_id, project_id, true).await?;
        let used_and_reserved = current
            .used_credits
            .checked_add(current.reserved_credits)
            .ok_or(ProjectBudgetError::Conflict)?;
        if budget_credits < used_and_reserved {
            return Err(ProjectBudgetError::Conflict);
        }
        sqlx::query("UPDATE projects SET budget_credits=$1, updated_at=clock_timestamp() WHERE user_id=$2 AND id=$3")
            .bind(budget_credits)
            .bind(self.user_id)
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
        let budget = snapshot(&mut tx, self.user_id, project_id).await?;
        tx.commit().await?;
        Ok(budget)
    }
}

/// Lock the project and verify the next reservation while the caller's
/// submission transaction remains open. This serializes submissions for one
/// project before the account freeze is posted.
pub(crate) async fn check_before_generation(
    conn: &mut PgConnection,
    user_id: Uuid,
    project_id: Uuid,
    estimate: i64,
) -> Result<(), ProjectBudgetError> {
    let summary = summary(conn, user_id, project_id, true).await?;
    ensure_capacity(&summary, estimate)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(budget: i64, used: i64, reserved: i64) -> Summary {
        Summary {
            budget_credits: budget,
            used_credits: used,
            reserved_credits: reserved,
        }
    }

    #[test]
    fn capacity_includes_in_flight_reservations_and_allows_exact_boundary() {
        assert!(ensure_capacity(&summary(10, 5, 3), 2).is_ok());
        assert!(matches!(
            ensure_capacity(&summary(10, 5, 3), 3),
            Err(ProjectBudgetError::Exceeded { .. })
        ));
    }

    #[test]
    fn capacity_rejects_arithmetic_overflow_without_writing() {
        assert!(matches!(
            ensure_capacity(&summary(i64::MAX, i64::MAX, 0), 1),
            Err(ProjectBudgetError::Exceeded { .. })
        ));
    }
}
