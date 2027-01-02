//! Read-only account reconciliation and per-preview ledger history.
use serde::Serialize;
use sqlx::FromRow;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::repository::{Page, Workspace};

// Decimal strings preserve both BIGINT postings and PostgreSQL's wider SUMs
// across JSON clients. Missing accounts read as zero without creating a row.
const BALANCES: &str = "SELECT
    CAST(COALESCE((SELECT balance FROM credit_accounts WHERE user_id=$1), 0) AS TEXT) AS balance,
    CAST(COALESCE((SELECT frozen FROM credit_accounts WHERE user_id=$1), 0) AS TEXT) AS frozen,
    CAST(COALESCE(sum(balance_delta), 0) AS TEXT) AS ledger_balance,
    CAST(COALESCE(sum(frozen_delta), 0) AS TEXT) AS ledger_frozen
    FROM credit_ledger WHERE user_id=$1";

const PROJECTS: &str = "SELECT id, name FROM projects
    WHERE user_id=$1 AND deleted_at IS NULL ORDER BY name, id";

// The unique job.freeze_id identifies the entire hold. A deleted or trashed
// project must not remove a posting from account totals or disclose its labels.
const SCOPE: &str = "WITH jobs AS (
    SELECT j.id AS job_id, j.freeze_id, s.project_id, s.title AS song_title
    FROM generation_jobs j JOIN active_songs s ON s.id=j.song_id AND s.user_id=j.user_id
    WHERE j.user_id=$1 AND j.freeze_id IS NOT NULL
), postings AS (
    SELECT l.id, l.created_at, l.balance_delta, l.frozen_delta,
           CASE WHEN l.kind IN ('top_up','freeze','settle','refund') THEN l.kind ELSE 'other' END AS kind,
           CASE WHEN l.kind='freeze' THEN l.id
                WHEN l.kind IN ('settle','refund') THEN l.freeze_id END AS hold_id
    FROM credit_ledger l WHERE l.user_id=$1
), matched AS (
    SELECT p.*, j.job_id, j.project_id, j.song_title
    FROM postings p LEFT JOIN jobs j ON j.freeze_id=p.hold_id
    WHERE ($2::uuid IS NULL OR j.project_id=$2) AND ($3::uuid IS NULL OR j.job_id=$3)
)";

const TOTALS: &str = "SELECT count(*) AS entries,
    CAST(COALESCE(sum(CASE WHEN kind='top_up' THEN balance_delta ELSE 0 END),0) AS TEXT) AS added,
    CAST(COALESCE(sum(CASE WHEN kind='freeze' THEN frozen_delta ELSE 0 END),0) AS TEXT) AS reserved,
    CAST(COALESCE(sum(CASE WHEN kind='settle' THEN -CAST(frozen_delta AS numeric)-balance_delta ELSE 0 END),0) AS TEXT) AS charged,
    CAST(COALESCE(sum(CASE WHEN kind IN ('settle','refund') THEN balance_delta ELSE 0 END),0) AS TEXT) AS returned
    FROM matched";

const ENTRIES: &str = "SELECT id, kind, hold_id, job_id, project_id, song_title, created_at,
    CAST(balance_delta AS TEXT) AS balance_delta, CAST(frozen_delta AS TEXT) AS frozen_delta
    FROM matched ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5";

#[derive(FromRow, Serialize, ToSchema)]
pub struct AuditBalances {
    pub balance: String,
    pub frozen: String,
    pub ledger_balance: String,
    pub ledger_frozen: String,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct AuditTotals {
    pub entries: i64,
    pub added: String,
    pub reserved: String,
    pub charged: String,
    /// Includes unused credits released on a partial settlement.
    pub returned: String,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct AuditProject {
    pub id: Uuid,
    pub name: String,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct AuditEntry {
    pub id: Uuid,
    pub kind: String,
    pub hold_id: Option<Uuid>,
    pub job_id: Option<Uuid>,
    pub project_id: Option<Uuid>,
    pub song_title: Option<String>,
    pub balance_delta: String,
    pub frozen_delta: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Serialize, ToSchema)]
pub struct CreditAudit {
    /// Entire account, independent of filters and pagination.
    pub account: AuditBalances,
    /// All matching entries, before pagination.
    pub totals: AuditTotals,
    pub projects: Vec<AuditProject>,
    pub entries: Vec<AuditEntry>,
}

impl Workspace {
    pub async fn credit_audit(
        &self,
        project_id: Option<Uuid>,
        job_id: Option<Uuid>,
        page: Page,
    ) -> sqlx::Result<CreditAudit> {
        let mut tx = self.db.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let account = sqlx::query_as(BALANCES)
            .bind(self.user_id)
            .fetch_one(&mut *tx)
            .await?;
        let projects = sqlx::query_as(PROJECTS)
            .bind(self.user_id)
            .fetch_all(&mut *tx)
            .await?;
        let totals = sqlx::query_as(&format!("{SCOPE} {TOTALS}"))
            .bind(self.user_id)
            .bind(project_id)
            .bind(job_id)
            .fetch_one(&mut *tx)
            .await?;
        let entries = sqlx::query_as(&format!("{SCOPE} {ENTRIES}"))
            .bind(self.user_id)
            .bind(project_id)
            .bind(job_id)
            .bind(page.limit)
            .bind(page.offset)
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(CreditAudit {
            account,
            totals,
            projects,
            entries,
        })
    }
}
