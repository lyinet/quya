//! PostgreSQL queue. Provider and artifact I/O run outside the claim and completion locks.
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::{
    artifacts::{ArtifactStore, LocalArtifacts},
    domain::JobStatus,
    generations::{
        ProviderProfile, audio_url, bump_queue_version, lock_queue, next_queue_priority,
    },
    providers::{
        Generated, ImageProvider, LlmProvider, Media, MockRoute, MusicAdapter, MusicProvider,
        PreviewRecovery, ProviderError, preview_request,
    },
    repository::Workspace,
};

mod preview;
mod recovery;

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
    Storage,
}

impl Failure {
    fn code(&self) -> &'static str {
        match self {
            Self::Provider(error) => error.code(),
            Self::UnsupportedKind => "unsupported_kind",
            Self::LeaseExpired => "lease_expired",
            Self::AttemptsExhausted => "attempts_exhausted",
            Self::Storage => "artifact_unavailable",
            Self::CostOverflow => "cost_overflow",
        }
    }

    fn retryable(&self) -> bool {
        match self {
            Self::Provider(error) => error.retryable(),
            Self::LeaseExpired | Self::Storage => true,
            _ => false,
        }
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
    user_id: Uuid,
    freeze_id: Option<Uuid>,
    kind: String,
    prompt: Option<String>,
    #[sqlx(try_from = "Option<String>")]
    provider_profile: ProviderProfile,
    status: JobStatus,
    attempts: i32,
    #[sqlx(json(nullable))]
    recovery: Option<PreviewRecovery>,
    cost_credits: i64,
    #[sqlx(skip)]
    result: Option<Value>,
    #[sqlx(skip)]
    error_code: Option<String>,
}

impl QueueJob {
    fn simulated_delay(&self) -> Duration {
        if self.kind != "music" || self.freeze_id.is_none() {
            return Duration::ZERO;
        }
        match self.provider_profile {
            ProviderProfile::Fast => Duration::from_millis(500),
            ProviderProfile::Balanced => Duration::from_secs(1),
            ProviderProfile::HighQuality => Duration::from_secs(2),
        }
    }

    /// Returns the delay until the next claim or recovery. Invalid edges never mutate the job.
    fn advance(&mut self, action: Action) -> Option<i32> {
        use JobStatus::*;
        match (self.status, action) {
            (Queued, Action::Claim) if self.attempts < MAX_ATTEMPTS => {
                self.status = Running;
                self.attempts += 1;
                if let Some(previous) = self.recovery {
                    self.recovery = Some(PreviewRecovery::active(
                        previous.next_provider.unwrap_or(previous.provider),
                    ));
                }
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
        let delay = if reason.retryable() && self.attempts < MAX_ATTEMPTS {
            self.status = JobStatus::Queued;
            1 << (self.attempts - 1).max(0)
        } else {
            self.status = JobStatus::Failed;
            0
        };
        if let Some(decision) = &mut self.recovery {
            decision.record_failure(&reason, delay);
        }
        delay
    }

    async fn persist(&mut self, conn: &mut PgConnection, action: Action) -> sqlx::Result<bool> {
        let status = self.status;
        let attempts = self.attempts;
        let completing = !matches!(action, Action::Claim | Action::Fail(Failure::LeaseExpired));
        let delay = self
            .advance(action)
            .ok_or_else(|| sqlx::Error::Protocol("invalid job transition".into()))?;
        // A newly failed preview changes the account retry selection even
        // when it was already running. Lock before the job and its settlement.
        let newly_failed = self.status == JobStatus::Failed && self.freeze_id.is_some();
        if newly_failed {
            lock_queue(conn).await?;
        }
        // A retry rejoins at the tail. Its old priority may already be in use.
        let retry_priority = if self.status == JobStatus::Queued {
            Some(next_queue_priority(conn).await?)
        } else {
            None
        };
        // A plain UPDATE can evaluate its WHERE clause before waiting on a row
        // lock. Lock the matching attempt first, then check the actual deadline.
        let saved = sqlx::query(
            "WITH locked AS MATERIALIZED (
                 SELECT id, available_at FROM generation_jobs
                 WHERE id=$1 AND status=$2 AND attempts=$3 FOR NO KEY UPDATE
             )
             UPDATE generation_jobs AS j SET status=$4, attempts=$5, cost_credits=$6,
                result=$7, error_code=$8, updated_at=clock_timestamp(),
                queue_priority=COALESCE($11, j.queue_priority),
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
        .bind(retry_priority)
        .execute(&mut *conn)
        .await?;
        if saved.rows_affected() == 0 {
            tracing::debug!(job_id = %self.id, attempts, "任务已删除或租约已失效，丢弃迟到的结果");
        } else {
            if let Some(decision) = self.recovery {
                self.audit_recovery(conn, decision).await?;
            }
            if status == JobStatus::Queued || self.status == JobStatus::Queued || newly_failed {
                bump_queue_version(conn).await?;
            }
        }
        Ok(saved.rows_affected() == 1)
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

pub struct Worker<P, S = LocalArtifacts> {
    db: PgPool,
    provider: P,
    store: S,
    simulate_progress: bool,
}

impl<S: ArtifactStore> Worker<crate::providers::MockProvider, S> {
    /// Give the local preview a visible running stage in the interactive server.
    pub fn with_simulated_progress(mut self) -> Self {
        self.simulate_progress = true;
        self
    }
}

impl<P: LlmProvider + MusicProvider + ImageProvider> Worker<P> {
    pub fn new(db: PgPool, provider: P) -> Self {
        Self::with_store(db, provider, LocalArtifacts::default())
    }
}

impl<P: LlmProvider + MusicProvider + ImageProvider, S: ArtifactStore> Worker<P, S> {
    pub fn with_store(db: PgPool, provider: P, store: S) -> Self {
        Self {
            db,
            provider,
            store,
            simulate_progress: false,
        }
    }

    async fn persist(
        &self,
        conn: &mut PgConnection,
        job: &mut QueueJob,
        action: Action,
    ) -> sqlx::Result<bool> {
        let applied = job.persist(conn, action).await?;
        if applied
            && job.status.is_terminal()
            && let Some(hold) = job.freeze_id
        {
            Workspace::new(self.db.clone(), job.user_id)
                .finish_generation(
                    conn,
                    job.id,
                    hold,
                    job.cost_credits,
                    job.status == JobStatus::Succeeded,
                )
                .await?;
        }
        Ok(applied)
    }

    // An expired or losing worker can only discard its own attempt. Never
    // delete on ambiguous commit failure. Lease recovery will check again.
    async fn discard(&self, job: &QueueJob) {
        if job.freeze_id.is_some() && self.store.discard(job.id, job.attempts).await.is_err() {
            tracing::warn!(job_id = %job.id, "Could not remove unused preview");
        }
    }

    async fn execute(
        &self,
        job: &mut QueueJob,
        progress: &impl preview::PreviewProgress,
    ) -> sqlx::Result<Option<Action>> {
        let delay = if self.simulate_progress {
            job.simulated_delay()
        } else {
            Duration::ZERO
        };
        let call = async {
            if job.kind == "music" && job.freeze_id.is_some() {
                return preview::run(job, &self.provider, &self.store, progress, delay).await;
            }
            Ok(Some(match generate(&self.provider, job).await {
                Ok(output) => Action::Complete(output),
                Err(reason) => Action::Fail(reason),
            }))
        };
        match timeout(PROVIDER_TIMEOUT + delay, call).await {
            Ok(outcome) => outcome,
            Err(_) => Ok(Some(Action::Fail(Failure::Provider(
                ProviderError::Timeout,
            )))),
        }
    }

    /// Process one ready job or expired lease. Returns false only when idle.
    pub async fn run_once(&self) -> sqlx::Result<bool> {
        let mut tx = self.db.begin().await?;
        // Serialize claims with reorders and pause changes, never the provider call.
        // Expired running leases still need recovery. A requeued attempt must wait.
        lock_queue(&mut tx).await?;
        // Expire only the current deadlines, including on empty queues. This
        // statement sees replacements committed by the previous lock holder.
        // A sweep changes the shared version once, independently of a claim.
        let expired = sqlx::query(
            "DELETE FROM generation_queue_pauses WHERE resume_at <= statement_timestamp()",
        )
        .execute(&mut *tx)
        .await?;
        if expired.rows_affected() > 0 {
            bump_queue_version(&mut tx).await?;
        }
        // Decode only the string we use. Legacy JSONB can contain e.g. numeric
        // metadata outside serde_json::Value's range and must not stall polling.
        let job = sqlx::query_as::<_, QueueJob>(
            "SELECT id, user_id, freeze_id, kind, status, attempts, cost_credits,
                    preview_recovery(id) AS recovery,
                    params->>'provider_profile' AS provider_profile,
                    CASE WHEN freeze_id IS NOT NULL THEN params::text
                         WHEN NOT params ? 'prompt' THEN ''
                         WHEN jsonb_typeof(params->'prompt') = 'string' THEN params->>'prompt'
                    END AS prompt
             FROM active_generation_jobs AS generation_jobs
             WHERE status IN ('queued', 'running') AND available_at <= statement_timestamp()
               AND (status = 'running' OR NOT EXISTS (
                   SELECT 1 FROM generation_queue_pauses p
                   WHERE p.user_id = generation_jobs.user_id
               ))
             ORDER BY (status = 'running') DESC,
                      CASE WHEN status = 'queued' THEN queue_priority ELSE 0 END,
                      available_at, created_at, id
             LIMIT 1 FOR UPDATE SKIP LOCKED",
        )
        .fetch_optional(&mut *tx)
        .await?;
        let Some(mut job) = job else {
            tx.commit().await?;
            return Ok(false);
        };
        job.configure_recovery::<P>();
        let action = match job.status {
            JobStatus::Running => Action::Fail(Failure::LeaseExpired),
            _ => Action::Claim,
        };
        self.persist(&mut tx, &mut job, action).await?;
        tx.commit().await?;
        if job.status == JobStatus::Running {
            let Some(action) = self.execute(&mut job, &self.db).await? else {
                // Lost the lease or cancelled before storing any audio.
                return Ok(true);
            };
            let mut tx = self.db.begin().await?;
            let applied = self.persist(&mut tx, &mut job, action).await?;
            tx.commit().await?;
            if !applied || job.status != JobStatus::Succeeded {
                self.discard(&job).await;
            }
        } else {
            self.discard(&job).await;
        }
        Ok(true)
    }

    pub async fn run(self) {
        loop {
            match self.run_once().await {
                Ok(true) => continue,
                Ok(false) => {
                    if crate::project_trash::clean_project_audio(&self.db, &self.store)
                        .await
                        .is_err()
                    {
                        tracing::warn!("Project audio cleanup will retry");
                    }
                    sleep(POLL_INTERVAL).await;
                }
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
    mod failover;
    use super::*;
    use crate::{domain::JobStatus::*, providers::MockProvider};
    use sqlx::postgres::PgConnectOptions;

    use crate::domain::PreviewStage::{self, *};
    #[derive(Default)]
    struct Trace {
        stages: std::sync::Mutex<Vec<PreviewStage>>,
        stop_at: Option<PreviewStage>,
        standby_for: Option<Uuid>,
    }

    impl preview::PreviewProgress for Trace {
        async fn standby(&self, user_id: Uuid) -> sqlx::Result<bool> {
            assert_eq!(self.stages.lock().unwrap().last(), Some(&Rendering));
            Ok(self.standby_for == Some(user_id))
        }

        async fn record(&self, _: &QueueJob, stage: PreviewStage) -> sqlx::Result<bool> {
            if self.stop_at == Some(stage) {
                return Ok(false);
            }
            self.stages.lock().unwrap().push(stage);
            Ok(true)
        }
    }

    fn queued(kind: &str) -> QueueJob {
        QueueJob {
            id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            freeze_id: None,
            kind: kind.into(),
            status: Queued,
            prompt: Some("雨巷".into()),
            provider_profile: ProviderProfile::default(),
            attempts: 0,
            recovery: None,
            cost_credits: 0,
            result: None,
            error_code: None,
        }
    }

    #[test]
    fn simulated_delay_depends_only_on_the_preview_snapshot() {
        let mut job = queued("music");
        assert_eq!(job.simulated_delay(), Duration::ZERO);
        job.freeze_id = Some(Uuid::nil());
        for (profile, millis) in [("fast", 500), ("balanced", 1000), ("high_quality", 2000)] {
            job.provider_profile = Some(profile.to_owned()).into();
            for attempt in 1..=MAX_ATTEMPTS {
                job.attempts = attempt;
                assert_eq!(job.simulated_delay(), Duration::from_millis(millis));
            }
        }
        job.kind = "image".into();
        assert_eq!(job.simulated_delay(), Duration::ZERO);
    }

    fn synthetic_preview(profile: &str) -> Value {
        json!({
            "provider": "mock", "provider_profile": profile, "source_revision": 1,
            "direction": {"title":"Orbit","genre":"pop","mood":"calm",
                "instruments":["synth"],"vocals":"soft","perspective":"first"},
            "sections": [{"kind":"verse","text":"Synthetic sample"}]
        })
    }

    #[tokio::test]
    async fn preview_stages_stop_before_writing_on_failed_validation_or_lost_ownership() {
        let root = std::env::temp_dir().join(format!("quya-stop-{}", Uuid::new_v4()));
        let worker = Worker::with_store(
            PgPool::connect_lazy_with(PgConnectOptions::new()),
            MockProvider,
            LocalArtifacts::new(&root),
        );
        let mut job = queued("music");
        job.freeze_id = Some(Uuid::nil());
        let mut params = synthetic_preview("fast");
        job.prompt = Some(params.to_string());
        job.advance(Action::Claim);
        for (stop, expected) in [
            (Preparing, vec![]),
            (Rendering, vec![Preparing]),
            (Saving, vec![Preparing, Rendering]),
        ] {
            let trace = Trace {
                stop_at: Some(stop),
                ..Trace::default()
            };
            assert!(worker.execute(&mut job, &trace).await.unwrap().is_none());
            assert_eq!(trace.stages.into_inner().unwrap(), expected);
            assert!(!root.exists());
        }
        params["simulate_failure"] = json!(true);
        job.prompt = Some(params.to_string());
        let trace = Trace::default();
        let outcome = worker.execute(&mut job, &trace).await.unwrap().unwrap();
        assert_eq!(trace.stages.into_inner().unwrap(), [Preparing]);
        assert_eq!(job.advance(outcome), Some(0));
        assert_eq!((job.status, job.cost_credits), (Failed, 0));
        assert_eq!(job.error_code.as_deref(), Some("simulated_failure"));
        assert!(!root.exists());
    }

    #[tokio::test]
    async fn profiled_mock_previews_save_the_same_tone_and_charge_once_without_a_key() {
        let root = std::env::temp_dir().join(format!("quya-profile-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        // Record stages locally, without claiming from a database.
        let worker = Worker::with_store(
            PgPool::connect_lazy_with(PgConnectOptions::new()),
            MockProvider,
            store.clone(),
        );
        let mut original = None;
        for (profile, copy) in ["fast", "balanced", "high_quality"]
            .into_iter()
            .flat_map(|tier| [(tier, None), (tier, Some(2))])
        {
            let mut job = queued("music");
            job.freeze_id = Some(Uuid::nil());
            job.provider_profile = Some(profile.to_owned()).into();
            let mut params = synthetic_preview(profile);
            if let Some(number) = copy {
                params["provider_profile_copy"] = json!(number);
                params["provider_profile_name"] = json!("Synthetic night");
            }
            job.prompt = Some(params.to_string());
            assert_eq!(job.advance(Action::Claim), Some(LEASE_SECONDS));
            let trace = Trace::default();
            let outcome = worker.execute(&mut job, &trace).await.unwrap().unwrap();
            assert_eq!(
                trace.stages.into_inner().unwrap(),
                [Preparing, Rendering, Saving]
            );
            assert_eq!(job.advance(outcome), Some(0));
            assert_eq!(job.advance(complete()), None);
            assert_eq!(
                (job.status, job.cost_credits, job.attempts),
                (Succeeded, 5, 1)
            );
            let wav = store.read(job.id, job.attempts).await.unwrap();
            assert!(wav.starts_with(b"RIFF"));
            assert_eq!(&wav, original.get_or_insert_with(|| wav.clone()));
            worker.discard(&job).await;
        }
        tokio::fs::remove_dir(root).await.unwrap();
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
    fn preview_errors_share_the_queue_budget_and_do_not_charge() {
        use ProviderError::*;
        for (error, delays) in [
            (SimulatedFailure, &[0][..]),
            (Authentication, &[0]),
            (InvalidInput, &[0]),
            (InvalidOutput, &[0]),
            (RateLimited, &[1, 2, 0]),
            (Timeout, &[1, 2, 0]),
            (Unavailable, &[1, 2, 0]),
            (Pending, &[1, 2, 0]),
        ] {
            let mut job = queued("music");
            for &delay in delays {
                assert_eq!(job.advance(Action::Claim), Some(LEASE_SECONDS));
                assert_eq!(
                    job.advance(Action::Fail(Failure::Provider(error))),
                    Some(delay)
                );
                assert_eq!(job.error_code.as_deref(), Some(error.code()));
                assert_eq!(job.cost_credits, 0);
            }
            assert_eq!(job.status, Failed);
            assert_eq!(job.advance(Action::Claim), None);
        }
    }

    #[test]
    fn storage_failure_retries_without_charging_and_invalid_output_stops() {
        let mut job = queued("music");
        for delay in [1, 2, 0] {
            job.advance(Action::Claim);
            assert_eq!(job.advance(Action::Fail(Failure::Storage)), Some(delay));
            assert_eq!(job.cost_credits, 0);
            assert_eq!(job.error_code.as_deref(), Some("artifact_unavailable"));
        }
        assert_eq!(job.status, Failed);
        let mut job = queued("music");
        job.advance(Action::Claim);
        assert_eq!(
            job.advance(Action::Fail(Failure::Provider(
                ProviderError::InvalidOutput
            ))),
            Some(0)
        );
        assert_eq!(job.status, Failed);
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
            let outcome = worker.execute(&mut job, &worker.db).await.unwrap().unwrap();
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
            let outcome = worker.execute(&mut job, &worker.db).await.unwrap().unwrap();
            job.advance(outcome);
            assert_eq!((job.status, job.attempts), (Failed, 1));
            assert_eq!(job.error_code.as_deref(), Some(code));
            assert!(job.result.is_none());
        }
    }
}
