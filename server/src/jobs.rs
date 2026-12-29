//! PostgreSQL-backed queue. Only the short claim transaction holds a row lock.
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::{
    domain::JobStatus,
    providers::{Generated, ImageProvider, LlmProvider, Media, MusicProvider, ProviderError},
};

const MAX_ATTEMPTS: i32 = 3;
const LEASE_SECONDS: i32 = 60;
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Debug, PartialEq, Eq)]
enum Failure {
    Provider(ProviderError),
    UnsupportedKind,
    LeaseExpired,
    AttemptsExhausted,
    CostOverflow,
}

impl Failure {
    fn code(&self) -> &'static str {
        match self {
            Self::Provider(ProviderError::InvalidInput) => "invalid_input",
            Self::Provider(ProviderError::Unavailable) => "provider_unavailable",
            Self::Provider(ProviderError::Timeout) => "provider_timeout",
            Self::UnsupportedKind => "unsupported_kind",
            Self::LeaseExpired => "lease_expired",
            Self::AttemptsExhausted => "attempts_exhausted",
            Self::CostOverflow => "cost_overflow",
        }
    }

    fn retryable(&self) -> bool {
        matches!(
            self,
            Self::LeaseExpired
                | Self::Provider(ProviderError::Unavailable | ProviderError::Timeout)
        )
    }
}

enum Action {
    Claim,
    Complete(Generated<Value>),
    Fail(Failure),
}

/// Queue projection. A missing prompt defaults to empty text, a non-string to
/// None (invalid). Old results and errors never carry over to a new attempt.
#[derive(FromRow)]
struct QueueJob {
    id: Uuid,
    kind: String,
    prompt: Option<String>,
    status: JobStatus,
    attempts: i32,
    cost_credits: i64,
    #[sqlx(skip)]
    result: Option<Value>,
    #[sqlx(skip)]
    error_code: Option<String>,
}

impl QueueJob {
    /// Returns the delay until the next claim or recovery. Invalid edges never mutate the job.
    fn advance(&mut self, action: Action) -> Option<i32> {
        use JobStatus::*;
        match (self.status, action) {
            (Queued, Action::Claim) if self.attempts < MAX_ATTEMPTS => {
                self.status = Running;
                self.attempts += 1;
                self.error_code = None;
                self.result = None;
                Some(LEASE_SECONDS)
            }
            // S3 allowed rows with any non-negative attempts count.
            (Queued, Action::Claim) => Some(self.fail(Failure::AttemptsExhausted)),
            (Running, Action::Complete(generated)) => {
                let Some(cost) = self
                    .cost_credits
                    .checked_add(i64::from(generated.cost_credits))
                else {
                    return Some(self.fail(Failure::CostOverflow));
                };
                self.status = Succeeded;
                self.result = Some(generated.output);
                self.cost_credits = cost;
                self.error_code = None;
                Some(0)
            }
            (Running, Action::Fail(reason)) => Some(self.fail(reason)),
            _ => None,
        }
    }

    fn fail(&mut self, reason: Failure) -> i32 {
        self.error_code = Some(reason.code().into());
        self.result = None;
        if reason.retryable() && self.attempts < MAX_ATTEMPTS {
            self.status = JobStatus::Queued;
            1 << (self.attempts - 1).max(0)
        } else {
            self.status = JobStatus::Failed;
            0
        }
    }

    async fn persist(&mut self, conn: &mut PgConnection, action: Action) -> sqlx::Result<()> {
        let status = self.status;
        let attempts = self.attempts;
        let completing = !matches!(action, Action::Claim | Action::Fail(Failure::LeaseExpired));
        let delay = self
            .advance(action)
            .ok_or_else(|| sqlx::Error::Protocol("invalid job transition".into()))?;
        // A plain UPDATE can evaluate its WHERE clause before waiting on a row
        // lock. Lock the matching attempt first, then check the actual deadline.
        let saved = sqlx::query(
            "WITH locked AS MATERIALIZED (
                 SELECT id, available_at FROM generation_jobs
                 WHERE id=$1 AND status=$2 AND attempts=$3 FOR NO KEY UPDATE
             )
             UPDATE generation_jobs AS j SET status=$4, attempts=$5, cost_credits=$6,
                result=$7, error_code=$8, updated_at=clock_timestamp(),
                available_at=clock_timestamp() + make_interval(secs => $9::int)
             FROM locked WHERE j.id=locked.id
                AND (NOT $10 OR locked.available_at > clock_timestamp())",
        )
        .bind(self.id)
        .bind(status)
        .bind(attempts)
        .bind(self.status)
        .bind(self.attempts)
        .bind(self.cost_credits)
        .bind(&self.result)
        .bind(&self.error_code)
        .bind(delay)
        .bind(completing)
        .execute(conn)
        .await?;
        if saved.rows_affected() == 0 {
            tracing::debug!(job_id = %self.id, attempts, "任务已删除或租约已失效，丢弃迟到的结果");
        }
        Ok(())
    }
}

fn media_result(media: Generated<Media>) -> Generated<Value> {
    Generated {
        output: json!({
            "content_type": media.output.content_type,
            "data_base64": STANDARD.encode(media.output.bytes),
        }),
        cost_credits: media.cost_credits,
    }
}

async fn generate(
    provider: &(impl LlmProvider + MusicProvider + ImageProvider),
    job: &QueueJob,
) -> Result<Generated<Value>, Failure> {
    let prompt = job
        .prompt
        .as_deref()
        .ok_or(Failure::Provider(ProviderError::InvalidInput))?;
    let kind = job.kind.as_str();
    match kind {
        "lyrics" | "text" | "llm" => {
            let text = provider
                .generate_text(prompt)
                .await
                .map_err(Failure::Provider)?;
            let field = if kind == "lyrics" { "lyrics" } else { "text" };
            Ok(Generated {
                output: json!({(field): text.output}),
                cost_credits: text.cost_credits,
            })
        }
        "music" => provider
            .generate_music(prompt)
            .await
            .map(media_result)
            .map_err(Failure::Provider),
        "image" => provider
            .generate_image(prompt)
            .await
            .map(media_result)
            .map_err(Failure::Provider),
        _ => Err(Failure::UnsupportedKind),
    }
}

pub struct Worker<P> {
    db: PgPool,
    provider: P,
}

impl<P: LlmProvider + MusicProvider + ImageProvider> Worker<P> {
    pub fn new(db: PgPool, provider: P) -> Self {
        Self { db, provider }
    }

    async fn execute(&self, job: &QueueJob) -> Action {
        let call = generate(&self.provider, job);
        match timeout(PROVIDER_TIMEOUT, call).await {
            Ok(Ok(output)) => Action::Complete(output),
            Ok(Err(reason)) => Action::Fail(reason),
            Err(_) => Action::Fail(Failure::Provider(ProviderError::Timeout)),
        }
    }

    /// Process one ready job or expired lease. Returns false only when idle.
    pub async fn run_once(&self) -> sqlx::Result<bool> {
        let mut tx = self.db.begin().await?;
        // Decode only the string we use. Legacy JSONB can contain e.g. numeric
        // metadata outside serde_json::Value's range and must not stall polling.
        let job = sqlx::query_as::<_, QueueJob>(
            "SELECT id, kind, status, attempts, cost_credits,
                    CASE WHEN NOT params ? 'prompt' THEN ''
                         WHEN jsonb_typeof(params->'prompt') = 'string' THEN params->>'prompt'
                    END AS prompt
             FROM generation_jobs
             WHERE status IN ('queued', 'running') AND available_at <= now()
             ORDER BY available_at, created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?;
        let Some(mut job) = job else {
            tx.commit().await?;
            return Ok(false);
        };
        let action = match job.status {
            JobStatus::Running => Action::Fail(Failure::LeaseExpired),
            _ => Action::Claim,
        };
        job.persist(&mut tx, action).await?;
        tx.commit().await?;
        if job.status == JobStatus::Running {
            let action = self.execute(&job).await;
            let mut conn = self.db.acquire().await?;
            job.persist(&mut conn, action).await?;
        }
        Ok(true)
    }

    pub async fn run(self) {
        loop {
            match self.run_once().await {
                Ok(true) => continue,
                Ok(false) => sleep(POLL_INTERVAL).await,
                Err(_) => {
                    tracing::warn!("任务队列数据库操作失败，稍后重试");
                    sleep(Duration::from_secs(1)).await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{domain::JobStatus::*, providers::MockProvider};
    use sqlx::postgres::PgConnectOptions;

    fn queued(kind: &str) -> QueueJob {
        QueueJob {
            id: Uuid::new_v4(),
            kind: kind.into(),
            status: Queued,
            prompt: Some("雨巷".into()),
            attempts: 0,
            cost_credits: 0,
            result: None,
            error_code: None,
        }
    }

    fn complete() -> Action {
        Action::Complete(Generated {
            output: json!({"text":"ok"}),
            cost_credits: 2,
        })
    }

    #[test]
    fn state_machine_guards_order_and_charges_once() {
        let mut job = queued("text");
        assert_eq!(job.advance(complete()), None);
        assert_eq!(job.advance(Action::Fail(Failure::UnsupportedKind)), None);
        assert_eq!(job.advance(Action::Claim), Some(LEASE_SECONDS));
        assert_eq!(job.advance(Action::Claim), None);
        assert_eq!((job.status, job.attempts), (Running, 1));
        assert_eq!(job.advance(complete()), Some(0));
        assert!(job.status.is_terminal());
        for action in [
            Action::Claim,
            complete(),
            Action::Fail(Failure::LeaseExpired),
        ] {
            assert_eq!(job.advance(action), None);
        }
        assert_eq!((job.status, job.cost_credits), (Succeeded, 2));
        assert_eq!(job.result, Some(json!({"text":"ok"})));
    }

    #[test]
    fn state_machine_retries_only_transient_errors_and_stops_at_limit() {
        let mut job = queued("music");
        for (attempt, failure, delay) in [
            (1, Failure::Provider(ProviderError::Unavailable), 1),
            (2, Failure::Provider(ProviderError::Timeout), 2),
            (3, Failure::LeaseExpired, 0),
        ] {
            assert_eq!(job.advance(Action::Claim), Some(LEASE_SECONDS));
            assert_eq!(job.attempts, attempt);
            assert!(job.error_code.is_none());
            assert_eq!(job.advance(Action::Fail(failure)), Some(delay));
            assert_eq!(job.status, if delay > 0 { Queued } else { Failed });
            assert_eq!(job.cost_credits, 0);
        }
        assert_eq!(job.advance(Action::Claim), None);
        assert_eq!(job.advance(complete()), None);
        assert!(job.status.is_terminal());
        assert_eq!(job.error_code.as_deref(), Some("lease_expired"));
    }

    #[test]
    fn legacy_counts_cannot_wrap_or_block_the_queue() {
        let mut job = queued("music");
        job.attempts = i32::MAX;
        assert_eq!(job.advance(Action::Claim), Some(0));
        assert_eq!(job.status, Failed);
        assert_eq!(job.error_code.as_deref(), Some("attempts_exhausted"));
        let mut job = queued("text");
        job.cost_credits = i64::MAX;
        job.advance(Action::Claim);
        assert_eq!(job.advance(complete()), Some(0));
        assert_eq!((job.status, job.cost_credits), (Failed, i64::MAX));
        assert_eq!(job.error_code.as_deref(), Some("cost_overflow"));
    }

    #[tokio::test]
    async fn worker_dispatches_each_kind_and_rejects_bad_input_without_retry() {
        let db = PgPool::connect_lazy_with(PgConnectOptions::new());
        let worker = Worker::new(db, MockProvider);
        for (kind, field, cost) in [
            ("lyrics", "lyrics", 1),
            ("text", "text", 1),
            ("llm", "text", 1),
            ("music", "data_base64", 5),
            ("image", "data_base64", 2),
        ] {
            let mut job = queued(kind);
            job.advance(Action::Claim);
            let outcome = worker.execute(&job).await;
            job.advance(outcome);
            assert_eq!((job.status, job.cost_credits), (Succeeded, cost));
            assert!(job.result.unwrap()[field].is_string());
        }
        for (kind, prompt, code) in [
            ("video", Some(String::new()), "unsupported_kind"),
            ("music", None, "invalid_input"),
        ] {
            let mut job = queued(kind);
            job.prompt = prompt;
            job.advance(Action::Claim);
            let outcome = worker.execute(&job).await;
            job.advance(outcome);
            assert_eq!((job.status, job.attempts), (Failed, 1));
            assert_eq!(job.error_code.as_deref(), Some(code));
            assert!(job.result.is_none());
        }
    }
}
