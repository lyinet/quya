//! One active mock preview per saved revision. Submission and completion each have
//! one database commit, with the existing leased queue between them.
mod attachment;
mod batch;
mod comparison;
mod drill;
mod profiles;
pub use attachment::GenerationAttachment;
pub use batch::{
    GenerationAction, GenerationBatch, GenerationItem, GenerationOutcome, GenerationReceipt,
};
pub use comparison::{
    ComparisonAction, ComparisonCommand, ComparisonPair, ComparisonReveal, ProviderComparison,
    ProviderScore,
};
pub(crate) use drill::drill_standby;
pub use drill::{DrillTask, ProviderDrill, RunDrill};
pub use profiles::{
    DefaultProviderProfile, DeleteProviderProfile, DeletedProviderProfile,
    DuplicateProviderProfile, ProviderProfileCopy, ProviderProfiles, RenameProviderProfile,
};

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Acquire, FromRow, PgConnection};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    channels::ChannelError,
    credits::{self, CreditError, Operation},
    domain::{JobStatus, NewVersion, PreviewStage},
    drafts::{Genes, LyricSection},
    project_budget::{self, ProjectBudgetError},
    providers::{MOCK_MUSIC_COST, MOCK_MUSIC_MODEL, MockScenario, PreviewPlan, PreviewRecovery},
    repository::{Channels, Workspace},
};

/// Simulation timing only. Routing and credit cost are independent of this choice.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProviderProfile {
    Fast,
    #[default]
    Balanced,
    HighQuality,
}

// Read JSONB text projections defensively so old metadata cannot block the queue.
// Incoming submissions use the strict enum deserializer instead.
impl From<Option<String>> for ProviderProfile {
    fn from(saved: Option<String>) -> Self {
        saved
            .and_then(|name| serde_json::from_value(Value::String(name)).ok())
            .unwrap_or_default()
    }
}

// An omitted field can inherit a preference. Explicit null is still invalid.
fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SubmitGeneration {
    draft_id: Uuid,
    #[schema(minimum = 1)]
    revision: i32,
    /// Omit both fields for the account default, falling back to Balanced.
    /// A retry always uses the original job's profile.
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = ProviderProfile, required = false)]
    provider_profile: Option<ProviderProfile>,
    /// Optional account-scoped copy of the chosen tier.
    #[schema(minimum = 1)]
    provider_profile_copy: Option<i32>,
    /// Explicitly resubmit the latest failed or cancelled job for this revision.
    retry_of: Option<Uuid>,
    /// Fail this first simulated preview once. Retries always run normally.
    #[serde(default)]
    simulate_failure: bool,
    /// A local fault scenario for this submission only. Never inherited on replay.
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = MockScenario, required = false)]
    simulate_recovery: Option<MockScenario>,
}

impl SubmitGeneration {
    fn scenario(&self) -> Result<Option<MockScenario>, GenerationError> {
        if self.retry_of.is_some() {
            return Ok(None);
        }
        match (self.simulate_failure, self.simulate_recovery) {
            (true, Some(_)) => Err(GenerationError::Invalid),
            (true, None) => Ok(Some(MockScenario::Reject)),
            (false, scenario) => Ok(scenario),
        }
    }
}

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum QueueMove {
    Up,
    Down,
    Top,
    Raise,
    Lower,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReorderGeneration {
    pub(crate) action: QueueMove,
    #[schema(minimum = 0)]
    pub(crate) queue_version: i64,
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct QueuedPreview {
    pub id: Uuid,
    pub song_title: String,
    pub revision: i32,
    pub queue_position: i64,
    #[schema(required = true)]
    pub estimated_wait_seconds: Option<i64>,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct GenerationQueue {
    /// Whether the worker skips this account's queued jobs across all songs.
    pub paused: bool,
    /// Scheduled resume instant. Null for active queues and manual pauses.
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(required = true)]
    pub resume_at: Option<OffsetDateTime>,
    /// Cancellable previews across all songs owned by this account.
    pub queued_count: i64,
    /// Only this account's queued previews, ordered by shared position.
    #[sqlx(json)]
    pub items: Vec<QueuedPreview>,
    /// All historical failed previews, including superseded attempts.
    pub failed_count: i64,
    /// Latest failures that have no active replacement for their revision.
    pub retryable_count: i64,
    pub queue_version: i64,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetQueuePause {
    pub paused: bool,
    /// Future RFC 3339 instant for a pause. Omit or send null to clear the timer.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub resume_at: Option<OffsetDateTime>,
    #[schema(minimum = 0)]
    pub queue_version: i64,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CancelQueuedGenerations {
    #[schema(minimum = 0)]
    pub queue_version: i64,
}

#[derive(Serialize, ToSchema)]
pub struct QueueCancellation {
    pub cancelled_count: i64,
    pub refunded_credits: i64,
    pub queue_version: i64,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RetryFailedGenerations {
    #[schema(minimum = 0)]
    pub queue_version: i64,
}

#[derive(Serialize, ToSchema)]
pub struct QueueRetry {
    pub retried_count: i64,
    pub skipped_count: i64,
    pub failed_count: i64,
    pub queue_version: i64,
    /// Failed preview ID to newly queued preview ID, only for successful retries.
    pub retries: BTreeMap<Uuid, Uuid>,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct Generation {
    pub id: Uuid,
    pub source_draft_id: Uuid,
    pub snapshot_revision: Option<i32>,
    pub attached_version_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<PreviewStage>,
    #[schema(minimum = 0, maximum = 100)]
    pub progress_percent: i32,
    pub status: JobStatus,
    pub revision: i32,
    pub attempts: i32,
    #[sqlx(json(nullable))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<PreviewRecovery>,
    pub cost_credits: i64,
    pub error_code: Option<String>,
    pub version_id: Option<Uuid>,
    pub version_number: Option<i32>,
    pub audio_url: Option<String>,
    pub mock: bool,
    pub mock_reason: Option<String>,
    #[sqlx(try_from = "Option<String>")]
    pub provider_profile: ProviderProfile,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(minimum = 1)]
    pub provider_profile_copy: Option<i32>,
    /// Custom label frozen at submission. Absent for numbered and built-in profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_profile_name: Option<String>,
    /// One-based position in the shared queue. Null outside the queued state.
    pub queue_position: Option<i64>,
    /// Approximate time to dispatch, including retry delay. Null while paused.
    pub estimated_wait_seconds: Option<i64>,
    /// Version of the shared queue order used for conditional reordering.
    pub queue_version: i64,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct GenerationHistory {
    pub id: Uuid,
    pub source_draft_id: Uuid,
    pub snapshot_revision: Option<i32>,
    pub attached_version_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<PreviewStage>,
    #[schema(minimum = 0, maximum = 100)]
    pub progress_percent: i32,
    pub status: JobStatus,
    pub revision: i32,
    pub attempts: i32,
    #[sqlx(json(nullable))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<PreviewRecovery>,
    pub cost_credits: i64,
    pub error_code: Option<String>,
    pub version_id: Option<Uuid>,
    pub version_number: Option<i32>,
    pub audio_url: Option<String>,
    pub mock: bool,
    pub mock_reason: Option<String>,
    #[sqlx(try_from = "Option<String>")]
    pub provider_profile: ProviderProfile,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(minimum = 1)]
    pub provider_profile_copy: Option<i32>,
    /// Custom label frozen at submission. Absent for numbered and built-in profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_profile_name: Option<String>,
    /// One-based position in the shared queue. Null outside the queued state.
    pub queue_position: Option<i64>,
    /// Approximate time to dispatch, including retry delay. Null while paused.
    pub estimated_wait_seconds: Option<i64>,
    /// Version of the shared queue order used for conditional reordering.
    pub queue_version: i64,
    #[schema(value_type = Object)]
    pub params: Value,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Debug, thiserror::Error)]
pub enum GenerationError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error(transparent)]
    Route(#[from] ChannelError),
    #[error(transparent)]
    Credit(#[from] CreditError),
    #[error(transparent)]
    ProjectBudget(#[from] ProjectBudgetError),
    #[error("Invalid provider profile copy number")]
    InvalidProfileCopy,
    #[error("Profile copy not found in this account")]
    ProfileCopyNotFound,
    #[error("Invalid provider profile name")]
    InvalidProfileName,
    #[error("Provider profile name taken or reserved")]
    ProfileNameTaken,
    #[error("Invalid revision")]
    Invalid,
    #[error("Draft revision or previous job changed")]
    Changed,
    #[error("Only queued or running generations can be cancelled")]
    NotQueued,
    #[error("The draft snapshot or its attached result changed")]
    AttachmentConflict,
    #[error("Invalid queue version")]
    InvalidQueueVersion,
    #[error("Invalid selection or credit confirmation")]
    InvalidBatch,
    #[error("Invalid queue resume time")]
    InvalidResumeTime,
    #[error("Only queued generations can be reprioritized")]
    NotReorderable,
    #[error("Provider drill changed")]
    DrillConflict,
    #[error("Provider comparison changed")]
    ComparisonConflict,
    #[error("The generation queue changed")]
    QueueConflict,
}

// Keep the account count and the batch selection identical. A later success
// or cancellation also supersedes a failure, even after it leaves the queue.
const FAILED_PREVIEWS: &str = "SELECT j.id, j.created_at, NOT EXISTS (
        SELECT 1 FROM active_generation_jobs n
        WHERE n.user_id=j.user_id AND n.source_draft_id=j.source_draft_id
          AND n.source_revision=j.source_revision
          AND (n.status IN ('queued','running') OR (n.created_at,n.id) > (j.created_at,j.id))
     ) AS retryable
     FROM active_generation_jobs j
     WHERE j.user_id=$1 AND j.status='failed' AND j.freeze_id IS NOT NULL";

const DETAIL: &str =
    "SELECT j.id, j.status, j.source_revision AS revision, j.attempts, j.cost_credits,
            j.source_draft_id, j.snapshot_revision, j.attached_version_id, j.stage, j.progress_percent,
            preview_recovery(j.id) AS recovery,
            j.error_code, v.id AS version_id, v.version_number, v.audio_url,
            COALESCE(j.params->>'provider', 'mock') = 'mock' AS mock,
            j.params->>'mock_reason' AS mock_reason,
            j.params->>'provider_profile' AS provider_profile,
            (j.params->>'provider_profile_copy')::integer AS provider_profile_copy,
            j.params->>'provider_profile_name' AS provider_profile_name,
            q.queue_position, q.estimated_wait_seconds, qs.version AS queue_version
     FROM generation_tasks j LEFT JOIN song_versions v ON v.generation_job_id = j.id
     LEFT JOIN generation_queue_positions q ON q.id = j.id
     CROSS JOIN generation_queue_state qs
     WHERE j.user_id = $1 AND j.id = $2 AND j.freeze_id IS NOT NULL";

#[derive(FromRow)]
struct Source {
    song_id: Uuid,
    project_id: Uuid,
    revision: i32,
    head_revision: i32,
    params: Value,
    sections: sqlx::types::Json<Vec<LyricSection>>,
}

#[derive(FromRow)]
struct PreviousPreview {
    id: Uuid,
    status: JobStatus,
    #[sqlx(try_from = "Option<String>")]
    profile: ProviderProfile,
    copy_number: Option<i32>,
    custom_name: Option<String>,
}

impl Source {
    async fn lock(conn: &mut PgConnection, owner: Uuid, draft_id: Uuid) -> sqlx::Result<Self> {
        sqlx::query_as(
            "SELECT s.id AS song_id, s.project_id, l.revision, l.head_revision, v.params, l.sections
             FROM lyrics l JOIN song_versions v ON v.id = l.version_id
             JOIN active_songs s ON s.id = v.song_id WHERE s.user_id=$1 AND l.draft_id=$2
             FOR UPDATE OF l",
        )
        .bind(owner)
        .bind(draft_id)
        .fetch_one(conn)
        .await
    }

    // A source version may carry an unrelated copy and label. Only the
    // authenticated selection or the previous job can provide these fields.
    fn preview_params(
        self,
        profile: ProviderProfile,
        copy: Option<i32>,
        name: Option<String>,
    ) -> Value {
        let mut params = self.params;
        // Checking out an older snapshot increments the write revision only.
        // Pin its real revision now so replays survive later edits and switches.
        if self.head_revision != self.revision {
            params["source_head_revision"] = json!(self.head_revision);
        } else if let Some(snapshot) = params.as_object_mut() {
            snapshot.remove("source_head_revision");
        }
        // Only the applied settings belong to the job. Keep empty positions
        // when a draft gains sections after applying an arrangement.
        let mut sections = self.sections.0;
        let arrangement: Vec<_> = sections
            .iter_mut()
            .map(|section| {
                section.energy_plan = None;
                section.arrangement.take()
            })
            .collect();
        if arrangement.iter().any(Option::is_some) {
            params["arrangement"] = json!(arrangement);
        } else if let Some(snapshot) = params.as_object_mut() {
            snapshot.remove("arrangement");
        }
        params["sections"] = json!(sections);
        params["provider_profile"] = json!(profile);
        if let Some(snapshot) = params.as_object_mut() {
            snapshot.remove("provider_profile_copy");
            snapshot.remove("provider_profile_name");
            if let Some(number) = copy {
                snapshot.insert("provider_profile_copy".into(), json!(number));
                if let Some(name) = name {
                    snapshot.insert("provider_profile_name".into(), Value::String(name));
                }
            }
        }
        params
    }
}

#[derive(FromRow)]
struct ReplaySource {
    draft_id: Uuid,
    song_id: Uuid,
    project_id: Uuid,
    revision: i32,
    params: Value,
}

#[derive(FromRow)]
struct QueueRow {
    id: Uuid,
    status: JobStatus,
    queue_priority: i64,
    available_at: OffsetDateTime,
    created_at: OffsetDateTime,
}

// All changes to the queued set take this lock before locking a job. Read
// the tail in a separate statement so it includes the previous lock holder's commit.
pub(crate) async fn lock_queue(conn: &mut PgConnection) -> sqlx::Result<i64> {
    sqlx::query_scalar("SELECT version FROM generation_queue_state WHERE id=TRUE FOR UPDATE")
        .fetch_one(conn)
        .await
}

pub(crate) async fn next_queue_priority(conn: &mut PgConnection) -> sqlx::Result<i64> {
    lock_queue(conn).await?;
    sqlx::query_scalar(
        "SELECT COALESCE(MAX(queue_priority), 0) + 1
         FROM generation_jobs WHERE status='queued'",
    )
    .fetch_one(conn)
    .await
}

pub(crate) async fn bump_queue_version(conn: &mut PgConnection) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "UPDATE generation_queue_state SET version=version+1 WHERE id=TRUE RETURNING version",
    )
    .fetch_one(conn)
    .await
}

// Batch retries and replays keep the frozen profile, including the legacy default.
// Never copy a one-shot failure instruction to a new attempt.
fn prepare_preview(params: &mut Value, scenario: Option<MockScenario>) {
    if params["provider_profile"].is_null() {
        params["provider_profile"] = json!(ProviderProfile::default());
    }
    if let Some(snapshot) = params.as_object_mut() {
        snapshot.remove("simulate_failure");
        snapshot.remove("simulate_recovery");
    }
    match scenario {
        Some(MockScenario::Reject) => params["simulate_failure"] = json!(true),
        Some(other) => params["simulate_recovery"] = json!(other),
        None => {}
    }
}

impl Workspace {
    pub async fn generation(&self, id: Uuid) -> sqlx::Result<Generation> {
        sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn generation_history(&self, song_id: Uuid) -> sqlx::Result<Vec<GenerationHistory>> {
        sqlx::query_as(
            "SELECT j.id, j.status, j.source_revision AS revision, j.attempts,
                    j.source_draft_id, j.snapshot_revision, j.attached_version_id, j.stage, j.progress_percent,
                    preview_recovery(j.id) AS recovery,
                    j.cost_credits, j.error_code, v.id AS version_id,
                    v.version_number, v.audio_url,
                    COALESCE(j.params->>'provider', 'mock') = 'mock' AS mock,
                    j.params->>'mock_reason' AS mock_reason,
                    j.params->>'provider_profile' AS provider_profile,
                    (j.params->>'provider_profile_copy')::integer AS provider_profile_copy,
                    j.params->>'provider_profile_name' AS provider_profile_name,
                    q.queue_position, q.estimated_wait_seconds, qs.version AS queue_version,
                    j.params - 'sections' AS params, j.created_at
             FROM generation_tasks j
             LEFT JOIN song_versions v ON v.generation_job_id = j.id
             LEFT JOIN generation_queue_positions q ON q.id = j.id
             CROSS JOIN generation_queue_state qs
             WHERE j.user_id = $1 AND j.song_id = $2
               AND j.source_draft_id IS NOT NULL
             ORDER BY j.created_at DESC, j.id DESC",
        )
        .bind(self.user_id)
        .bind(song_id)
        .fetch_all(&self.db)
        .await
    }

    pub async fn submit_generation(
        &self,
        input: SubmitGeneration,
    ) -> Result<Generation, GenerationError> {
        if input.revision < 1 {
            return Err(GenerationError::Invalid);
        }
        let scenario = input.scenario()?;
        let mut tx = self.db.begin().await?;
        // All submissions take the queue lock before the lyrics lock. A batch
        // may insert a referencing job for this draft in the same transaction.
        lock_queue(&mut tx).await?;
        // Serialize duplicate submissions with each other and with lyric edits.
        let source = Source::lock(&mut tx, self.user_id, input.draft_id).await?;
        if source.revision != input.revision {
            return Err(GenerationError::Changed);
        }
        let previous: Option<PreviousPreview> = sqlx::query_as(
            "SELECT id, status, params->>'provider_profile' AS profile,
                    (params->>'provider_profile_copy')::integer AS copy_number,
                    params->>'provider_profile_name' AS custom_name
             FROM active_generation_jobs
             WHERE user_id=$1 AND source_draft_id=$2 AND source_revision=$3
             ORDER BY created_at DESC, id DESC LIMIT 1",
        )
        .bind(self.user_id)
        .bind(input.draft_id)
        .bind(input.revision)
        .fetch_optional(&mut *tx)
        .await?;
        let id = match previous {
            Some(PreviousPreview { id, status, .. })
                if !matches!(status, JobStatus::Failed | JobStatus::Cancelled)
                    || input.retry_of != Some(id) =>
            {
                id
            }
            None if input.retry_of.is_some() => return Err(GenerationError::Changed),
            previous => {
                let (profile, copy, name) = if let Some(saved) = previous {
                    (saved.profile, saved.copy_number, saved.custom_name)
                } else if input.provider_profile.is_none() && input.provider_profile_copy.is_none()
                {
                    self.default_profile_snapshot(&mut tx).await?
                } else {
                    // Legacy copy-only submissions refer to a Balanced copy.
                    let profile = input.provider_profile.unwrap_or_default();
                    let name = match input.provider_profile_copy {
                        Some(number) => self.require_profile_copy(&mut tx, profile, number).await?,
                        None => None,
                    };
                    (profile, input.provider_profile_copy, name)
                };
                let id = self
                    .enqueue_generation(
                        &mut tx,
                        input.draft_id,
                        source.revision,
                        source.song_id,
                        source.project_id,
                        source.preview_params(profile, copy, name),
                        scenario,
                    )
                    .await?;
                bump_queue_version(&mut tx).await?;
                id
            }
        };
        let result = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn generation_queue(&self) -> sqlx::Result<GenerationQueue> {
        let mut conn = self.db.acquire().await?;
        self.queue_snapshot(&mut conn).await
    }

    async fn queue_snapshot(&self, conn: &mut PgConnection) -> sqlx::Result<GenerationQueue> {
        // One statement gives even an empty account a consistent state and version.
        sqlx::query_as(&format!(
            "SELECT p.user_id IS NOT NULL AS paused, p.resume_at,
                    queued_count, items,
                    failed_count, retryable_count, version AS queue_version
             FROM generation_queue_state
             LEFT JOIN generation_queue_pauses p ON p.user_id=$1
             CROSS JOIN (
                 SELECT count(*) AS queued_count,
                        COALESCE(jsonb_agg(jsonb_build_object(
                            'id', j.id, 'song_title', s.title, 'revision', j.source_revision,
                            'queue_position', q.queue_position,
                            'estimated_wait_seconds', q.estimated_wait_seconds
                        ) ORDER BY q.queue_position), '[]'::jsonb) AS items
                 FROM active_generation_jobs j
                 JOIN active_songs s ON s.id=j.song_id AND s.user_id=j.user_id
                 JOIN generation_queue_positions q ON q.id=j.id
                 WHERE j.user_id=$1 AND j.status='queued' AND j.freeze_id IS NOT NULL
             ) AS previews
             CROSS JOIN (
                 SELECT count(*) AS failed_count,
                        count(*) FILTER (WHERE retryable) AS retryable_count
                 FROM ({FAILED_PREVIEWS}) AS failures
             ) AS totals WHERE id=TRUE"
        ))
        .bind(self.user_id)
        .fetch_one(conn)
        .await
    }

    pub async fn set_queue_pause(
        &self,
        input: SetQueuePause,
    ) -> Result<GenerationQueue, GenerationError> {
        if input.queue_version < 0 {
            return Err(GenerationError::InvalidQueueVersion);
        }
        let mut tx = self.db.begin().await?;
        // Serialize with claims. Never change job state, priority or credit holds.
        if lock_queue(&mut tx).await? != input.queue_version {
            return Err(GenerationError::QueueConflict);
        }
        // Check database time after the lock wait, using the worker's clock.
        if let Some(deadline) = input.resume_at
            && (!input.paused
                || !sqlx::query_scalar::<_, bool>("SELECT $1::timestamptz > statement_timestamp()")
                    .bind(deadline)
                    .fetch_one(&mut *tx)
                    .await?)
        {
            return Err(GenerationError::InvalidResumeTime);
        }
        let updated = if input.paused {
            sqlx::query(
                "INSERT INTO generation_queue_pauses (user_id, resume_at) VALUES ($1, $2)
                 ON CONFLICT (user_id) DO UPDATE SET resume_at=EXCLUDED.resume_at
                 WHERE generation_queue_pauses.resume_at IS DISTINCT FROM EXCLUDED.resume_at",
            )
            .bind(self.user_id)
            .bind(input.resume_at)
            .execute(&mut *tx)
            .await?
        } else {
            sqlx::query("DELETE FROM generation_queue_pauses WHERE user_id=$1")
                .bind(self.user_id)
                .execute(&mut *tx)
                .await?
        };
        if updated.rows_affected() > 0 {
            bump_queue_version(&mut tx).await?;
        }
        let snapshot = self.queue_snapshot(&mut tx).await?;
        tx.commit().await?;
        Ok(snapshot)
    }

    pub async fn retry_failed_generations(
        &self,
        input: RetryFailedGenerations,
    ) -> Result<QueueRetry, GenerationError> {
        if input.queue_version < 0 {
            return Err(GenerationError::InvalidQueueVersion);
        }
        let mut tx = self.db.begin().await?;
        let mut version = lock_queue(&mut tx).await?;
        if version != input.queue_version {
            return Err(GenerationError::QueueConflict);
        }
        // Freeze the selection before inserting replacements. Oldest first
        // makes the outcome deterministic when only some holds can be funded.
        let jobs: Vec<(Uuid, bool)> = sqlx::query_as(&format!(
            "SELECT id, retryable FROM ({FAILED_PREVIEWS}) AS failures ORDER BY created_at, id"
        ))
        .bind(self.user_id)
        .fetch_all(&mut *tx)
        .await?;
        let mut retries = BTreeMap::new();
        let mut skipped_count = 0;
        let mut failed_count = 0;
        for (id, retryable) in jobs {
            if !retryable {
                skipped_count += 1;
                continue;
            }
            // Each savepoint includes the freeze, insert and event. An insert
            // error after a hold must leave neither the hold nor a partial job.
            let mut item = tx.begin().await?;
            match self.retry_failed_preview(&mut item, id).await {
                Ok(next) => {
                    item.commit().await?;
                    retries.insert(id, next);
                }
                Err(_) => {
                    item.rollback().await?;
                    failed_count += 1;
                }
            }
        }
        if !retries.is_empty() {
            version = bump_queue_version(&mut tx).await?;
        }
        tx.commit().await?;
        Ok(QueueRetry {
            retried_count: retries.len() as i64,
            skipped_count,
            failed_count,
            queue_version: version,
            retries,
        })
    }

    async fn retry_failed_preview(
        &self,
        conn: &mut PgConnection,
        id: Uuid,
    ) -> Result<Uuid, GenerationError> {
        // Never reopen or refund the original hold. The worker must already
        // have closed it with a full refund in the failed job's transaction.
        let source: ReplaySource = sqlx::query_as(
            "SELECT j.source_draft_id AS draft_id, j.song_id, s.project_id,
                    j.source_revision AS revision, j.params
             FROM active_generation_jobs j JOIN active_songs s
               ON s.id=j.song_id AND s.user_id=j.user_id
             JOIN credit_ledger r
               ON r.user_id=j.user_id AND r.freeze_id=j.freeze_id AND r.kind='refund'
                  AND r.frozen_delta < 0 AND r.balance_delta = -r.frozen_delta
             WHERE j.user_id=$1 AND j.id=$2 AND j.status='failed'
               AND j.source_draft_id IS NOT NULL
               AND jsonb_typeof(j.params->'sections')='array'
             FOR UPDATE OF j",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
        self.enqueue_generation(
            conn,
            source.draft_id,
            source.revision,
            source.song_id,
            source.project_id,
            source.params,
            None,
        )
        .await
    }

    pub async fn cancel_queued_generations(
        &self,
        input: CancelQueuedGenerations,
    ) -> Result<QueueCancellation, GenerationError> {
        if input.queue_version < 0 {
            return Err(GenerationError::InvalidQueueVersion);
        }
        let mut tx = self.db.begin().await?;
        let mut version = lock_queue(&mut tx).await?;
        if version != input.queue_version {
            return Err(GenerationError::QueueConflict);
        }
        // As with a single cancel, lock the queue before the jobs and their holds.
        // Include retries in backoff. Never skip a locked row or partially commit.
        let jobs: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM active_generation_jobs
             WHERE user_id=$1 AND status='queued' AND freeze_id IS NOT NULL
             ORDER BY queue_priority, available_at, created_at, id FOR UPDATE",
        )
        .bind(self.user_id)
        .fetch_all(&mut *tx)
        .await?;
        let mut cancelled_count = 0;
        let mut refunded_credits = 0;
        for id in jobs {
            refunded_credits += self.cancel_locked_generation(&mut tx, id).await?;
            cancelled_count += 1;
        }
        if cancelled_count > 0 {
            version = bump_queue_version(&mut tx).await?;
        }
        tx.commit().await?;
        Ok(QueueCancellation {
            cancelled_count,
            refunded_credits,
            queue_version: version,
        })
    }

    // Callers hold the queue lock and have verified the locked job is queued or running.
    pub(crate) async fn cancel_locked_generation(
        &self,
        conn: &mut PgConnection,
        id: Uuid,
    ) -> sqlx::Result<i64> {
        let hold: Uuid = sqlx::query_scalar(
            "UPDATE generation_jobs SET status='cancelled', error_code=NULL,
                    updated_at=clock_timestamp()
             WHERE id=$1 AND user_id=$2 AND status IN ('queued', 'running') AND freeze_id IS NOT NULL
             RETURNING freeze_id",
        )
        .bind(id)
        .bind(self.user_id)
        .fetch_one(&mut *conn)
        .await?;
        self.finish_generation(conn, id, hold, 0, false).await
    }

    pub async fn cancel_generation(&self, id: Uuid) -> Result<Generation, GenerationError> {
        let mut tx = self.db.begin().await?;
        lock_queue(&mut tx).await?;
        // A worker claim locks this same row. Recheck the status after acquiring it.
        let status: JobStatus = sqlx::query_scalar(
            "SELECT status FROM active_generation_jobs
             WHERE user_id=$1 AND id=$2 AND freeze_id IS NOT NULL FOR UPDATE",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        match status {
            JobStatus::Queued | JobStatus::Running => {
                self.cancel_locked_generation(&mut tx, id).await?;
                bump_queue_version(&mut tx).await?;
            }
            // A lost HTTP response may cause a repeat. Never close the hold twice.
            JobStatus::Cancelled => {}
            _ => return Err(GenerationError::NotQueued),
        }
        let result = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn reorder_generation(
        &self,
        id: Uuid,
        input: ReorderGeneration,
    ) -> Result<Generation, GenerationError> {
        if input.queue_version < 0 {
            return Err(GenerationError::InvalidQueueVersion);
        }
        let mut tx = self.db.begin().await?;
        let version = lock_queue(&mut tx).await?;
        let current: QueueRow = sqlx::query_as(
            "SELECT id, status, queue_priority, available_at, created_at
             FROM active_generation_jobs
             WHERE user_id=$1 AND id=$2 AND freeze_id IS NOT NULL
             FOR UPDATE",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if current.status != JobStatus::Queued {
            return Err(GenerationError::NotReorderable);
        }
        if version != input.queue_version {
            return Err(GenerationError::QueueConflict);
        }

        // Raise/lower swap two of this account's slots, leaving other owners'
        // priorities intact. The existing shared ordering controls remain available.
        let owner =
            matches!(input.action, QueueMove::Raise | QueueMove::Lower).then_some(self.user_id);
        let neighbor: Option<QueueRow> = match input.action {
            QueueMove::Top => {
                sqlx::query_as(
                    "SELECT id, status, queue_priority, available_at, created_at
                     FROM active_generation_jobs WHERE status='queued'
                     ORDER BY queue_priority, available_at, created_at, id
                     LIMIT 1 FOR UPDATE",
                )
                .fetch_optional(&mut *tx)
                .await?
            }
            QueueMove::Up | QueueMove::Raise => {
                sqlx::query_as(
                    "SELECT id, status, queue_priority, available_at, created_at
                     FROM active_generation_jobs
                     WHERE status='queued'
                       AND ($5::uuid IS NULL OR (user_id=$5 AND freeze_id IS NOT NULL))
                       AND (queue_priority, available_at, created_at, id)
                           < ($1, $2, $3, $4)
                     ORDER BY queue_priority DESC, available_at DESC, created_at DESC, id DESC
                     LIMIT 1 FOR UPDATE",
                )
                .bind(current.queue_priority)
                .bind(current.available_at)
                .bind(current.created_at)
                .bind(current.id)
                .bind(owner)
                .fetch_optional(&mut *tx)
                .await?
            }
            QueueMove::Down | QueueMove::Lower => {
                sqlx::query_as(
                    "SELECT id, status, queue_priority, available_at, created_at
                     FROM active_generation_jobs
                     WHERE status='queued'
                       AND ($5::uuid IS NULL OR (user_id=$5 AND freeze_id IS NOT NULL))
                       AND (queue_priority, available_at, created_at, id)
                           > ($1, $2, $3, $4)
                     ORDER BY queue_priority, available_at, created_at, id
                     LIMIT 1 FOR UPDATE",
                )
                .bind(current.queue_priority)
                .bind(current.available_at)
                .bind(current.created_at)
                .bind(current.id)
                .bind(owner)
                .fetch_optional(&mut *tx)
                .await?
            }
        };
        let changed = match neighbor {
            Some(neighbor) if neighbor.id != current.id => {
                let new_priority = match input.action {
                    QueueMove::Top => {
                        // Hidden queue slots must still be unique on restore.
                        let first: i64 = sqlx::query_scalar(
                            "SELECT MIN(queue_priority) FROM generation_jobs WHERE status='queued'",
                        )
                        .fetch_one(&mut *tx)
                        .await?;
                        first.checked_sub(1).ok_or(GenerationError::QueueConflict)?
                    }
                    _ => neighbor.queue_priority,
                };
                sqlx::query(
                    "UPDATE generation_jobs
                     SET queue_priority=$1, updated_at=clock_timestamp() WHERE id=$2",
                )
                .bind(new_priority)
                .bind(current.id)
                .execute(&mut *tx)
                .await?;
                if !matches!(input.action, QueueMove::Top) {
                    sqlx::query(
                        "UPDATE generation_jobs
                         SET queue_priority=$1, updated_at=clock_timestamp() WHERE id=$2",
                    )
                    .bind(current.queue_priority)
                    .bind(neighbor.id)
                    .execute(&mut *tx)
                    .await?;
                }
                true
            }
            _ => false,
        };
        if changed {
            bump_queue_version(&mut tx).await?;
        }
        let result = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn replay_generation(&self, id: Uuid) -> Result<Generation, GenerationError> {
        let mut tx = self.db.begin().await?;
        lock_queue(&mut tx).await?;
        // Serialize retries with submit and with replays of other jobs for this revision.
        let source: ReplaySource = sqlx::query_as(
            "SELECT j.source_draft_id AS draft_id, j.song_id, s.project_id,
                    j.source_revision AS revision, j.params
             FROM active_generation_jobs j JOIN active_songs s
               ON s.id=j.song_id AND s.user_id=j.user_id
             JOIN lyrics l ON l.draft_id = j.source_draft_id
             WHERE j.user_id = $1 AND j.id = $2 AND j.freeze_id IS NOT NULL
             FOR UPDATE OF l",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        // If a cancellation owns the job lock, wait for it and recheck the
        // active predicate before deciding whether to reserve a new hold.
        let active: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM active_generation_jobs
             WHERE user_id = $1 AND source_draft_id = $2 AND source_revision = $3
               AND status IN ('queued', 'running')
             ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE",
        )
        .bind(self.user_id)
        .bind(source.draft_id)
        .bind(source.revision)
        .fetch_optional(&mut *tx)
        .await?;
        let id = match active {
            Some(id) => id,
            None => {
                let id = self
                    .enqueue_generation(
                        &mut tx,
                        source.draft_id,
                        source.revision,
                        source.song_id,
                        source.project_id,
                        source.params,
                        None,
                    )
                    .await?;
                bump_queue_version(&mut tx).await?;
                id
            }
        };
        let result = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    // The caller holds the queue lock and bumps its version once per
    // committed action, even when that action enqueues multiple previews.
    async fn enqueue_generation(
        &self,
        conn: &mut PgConnection,
        draft_id: Uuid,
        revision: i32,
        song_id: Uuid,
        project_id: Uuid,
        mut params: Value,
        scenario: Option<MockScenario>,
    ) -> Result<Uuid, GenerationError> {
        prepare_preview(&mut params, scenario);
        // Rank enabled music channels, but never contact them in mock mode.
        let route = Channels::music_route(conn).await?;
        let channel = route.as_ref().map(|(r, _)| r.channel_id);
        let plan = PreviewPlan::offline(
            route
                .as_ref()
                .map(|(r, has_key)| (r.model.as_str(), *has_key)),
        );
        params["provider"] = json!("mock");
        params["mock_reason"] = json!(plan.mock_reason);
        params["route_model"] = json!(plan.route_model);
        params["source_revision"] = json!(revision);
        let id = Uuid::new_v4();
        let queue_priority = next_queue_priority(conn).await?;
        project_budget::check_before_generation(
            conn,
            self.user_id,
            project_id,
            i64::from(MOCK_MUSIC_COST),
        )
        .await?;
        let hold = credits::post_in(
            conn,
            self.user_id,
            Operation::Freeze {
                amount: i64::from(MOCK_MUSIC_COST),
            },
            &format!("generation:{id}:hold"),
        )
        .await?;
        sqlx::query(
            "INSERT INTO generation_jobs
               (id, user_id, song_id, kind, channel_id, params, source_draft_id,
                source_revision, freeze_id, queue_priority, created_at)
             VALUES ($1,$2,$3,'music',$4,$5,$6,$7,$8,$9,clock_timestamp())",
        )
        .bind(id)
        .bind(self.user_id)
        .bind(song_id)
        .bind(channel)
        .bind(params)
        .bind(draft_id)
        .bind(revision)
        .bind(hold.id)
        .bind(queue_priority)
        .execute(&mut *conn)
        .await?;
        Ok(id)
    }

    /// The worker or cancellation path owns the job lock in this transaction.
    /// Return the credits actually released to the balance. A failed settlement
    /// rolls back both the state change and its event.
    pub(crate) async fn finish_generation(
        &self,
        conn: &mut PgConnection,
        id: Uuid,
        freeze_id: Uuid,
        cost: i64,
        success: bool,
    ) -> sqlx::Result<i64> {
        if success {
            let (song, parent, mut params): (Uuid, Uuid, Value) = sqlx::query_as(
                "SELECT j.song_id, l.version_id, j.params FROM active_generation_jobs j
                 JOIN lyrics l ON l.draft_id = j.source_draft_id
                 WHERE j.id=$1 AND j.user_id=$2",
            )
            .bind(id)
            .bind(self.user_id)
            .fetch_one(&mut *conn)
            .await?;
            let sections = params
                .as_object_mut()
                .and_then(|p| p.remove("sections"))
                .ok_or_else(|| sqlx::Error::Protocol("missing generation snapshot".into()))?;
            if let Some(snapshot) = params.as_object_mut() {
                snapshot.remove("simulate_recovery");
            }
            let version = self
                .insert_version(
                    conn,
                    song,
                    &NewVersion {
                        parent_version_id: Some(parent),
                        change_summary: "Mock preview / 模拟试听".into(),
                        genes: json!(Genes::extract(&Value::Null, &params)),
                        params,
                    },
                )
                .await?;
            sqlx::query(
                "UPDATE song_versions SET generation_job_id=$1, model=$5,
                    audio_url=$2, cost_credits=$3 WHERE id=$4",
            )
            .bind(id)
            .bind(audio_url(id))
            .bind(cost)
            .bind(version.id)
            .bind(MOCK_MUSIC_MODEL)
            .execute(&mut *conn)
            .await?;
            sqlx::query("INSERT INTO lyrics (version_id, sections) VALUES ($1,$2)")
                .bind(version.id)
                .bind(sections)
                .execute(&mut *conn)
                .await?;
        }
        let entry = credits::post_in(
            conn,
            self.user_id,
            Operation::Settle {
                freeze_id,
                cost: if success { cost } else { 0 },
            },
            &format!("generation:{id}:close"),
        )
        .await
        .map_err(|error| match error {
            CreditError::Database(e) => e,
            _ => sqlx::Error::Protocol("generation hold cannot be closed".into()),
        })?;
        Ok(entry.balance_delta)
    }
}

pub(crate) fn audio_url(id: Uuid) -> String {
    format!("/api/generations/{id}/audio")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_profile_defaults_and_rejects_unknown_submissions() {
        let mut body = json!({"draft_id": Uuid::nil(), "revision": 1});
        let parse = |value| serde_json::from_value::<SubmitGeneration>(value);
        assert_eq!(parse(body.clone()).unwrap().provider_profile, None);
        for name in ["fast", "balanced", "high_quality"] {
            body["provider_profile"] = json!(name);
            let profile = parse(body.clone()).unwrap().provider_profile.unwrap();
            assert_eq!(json!(profile), name);
            assert_eq!(ProviderProfile::from(Some(name.to_owned())), profile);
        }
        for invalid in [json!("live"), json!(null), json!(1)] {
            body["provider_profile"] = invalid;
            assert!(parse(body.clone()).is_err());
        }
    }

    #[test]
    fn energy_only_applied_parameters_reach_history_and_the_provider() {
        use crate::providers::preview_request;
        let id = Uuid::nil();
        let source = |sections: Value| {
            Source {
                song_id: id,
                project_id: id,
                revision: 3,
                head_revision: 3,
                params: json!({"provider":"mock","source_revision":3,"arrangement":["stale"],
                "direction":{"title":"Test","genre":"pop","mood":"calm",
                    "instruments":["synth"],"vocals":"soft","perspective":"first"}}),
                sections: sqlx::types::Json(serde_json::from_value(sections).unwrap()),
            }
            .preview_params(ProviderProfile::Balanced, None, None)
        };
        let prompt = |snapshot: &Value| {
            let request = preview_request(id, &snapshot.to_string()).unwrap().0;
            serde_json::from_str::<Value>(&request.prompt).unwrap()
        };
        let original =
            json!([{"kind":"verse","text":"One","chords":["C"]},{"kind":"chorus","text":"Two"}]);
        let legacy = source(original.clone());
        assert!(legacy.get("arrangement").is_none());
        let mut sections = original.clone();
        sections[1]["energy_plan"] = json!({"level":1,"density":"sparse"});
        assert_eq!(source(sections.clone()), legacy);
        let applied = json!({"level":5,"density":"dense","cue":"lift"});
        sections[1]["arrangement"] = applied.clone();
        let mut job = source(sections);
        assert_eq!(job["sections"], original);
        assert_eq!(job["arrangement"], json!([null, applied]));
        let mut expected = prompt(&legacy);
        expected["arrangement"] = job["arrangement"].clone();
        assert_eq!(prompt(&job), expected);
        job["arrangement"][1]["level"] = json!(6);
        assert!(preview_request(id, &job.to_string()).is_err());
        job["arrangement"] = json!([applied]);
        assert!(preview_request(id, &job.to_string()).is_err());
    }

    #[test]
    fn generation_task_keeps_checked_out_snapshot_across_replays() {
        let source = |head_revision| Source {
            song_id: Uuid::nil(),
            project_id: Uuid::nil(),
            revision: 7,
            head_revision,
            params: json!({"source_head_revision": 99}),
            sections: sqlx::types::Json(Vec::new()),
        };
        let mut params = source(2).preview_params(ProviderProfile::Fast, None, None);
        prepare_preview(&mut params, Some(MockScenario::Reject));
        assert_eq!(params["simulate_failure"], true);
        prepare_preview(&mut params, None);
        assert!(params.get("simulate_failure").is_none());
        assert_eq!(params["source_head_revision"], 2);
        assert!(
            source(7)
                .preview_params(ProviderProfile::Fast, None, None)
                .get("source_head_revision")
                .is_none()
        );
    }

    #[test]
    fn a_new_preview_replaces_the_entire_source_profile() {
        let source = || Source {
            song_id: Uuid::nil(),
            project_id: Uuid::nil(),
            revision: 2,
            head_revision: 2,
            params: json!({"provider_profile": "fast", "provider_profile_copy": 7, "provider_profile_name": "Stale",
                           "direction": {"title": "Orbit"}}),
            sections: sqlx::types::Json(
                serde_json::from_value(json!([{"kind":"verse", "text":"Synthetic"}])).unwrap(),
            ),
        };
        let mut expected = json!({
            "direction": {"title": "Orbit"},
            "sections": [{"kind":"verse", "text":"Synthetic"}],
            "provider_profile": "fast"
        });
        assert_eq!(
            source().preview_params(ProviderProfile::Fast, None, None),
            expected
        );
        for profile in [
            ProviderProfile::Fast,
            ProviderProfile::Balanced,
            ProviderProfile::HighQuality,
        ] {
            expected["provider_profile"] = json!(profile);
            expected["provider_profile_copy"] = json!(2);
            assert_eq!(source().preview_params(profile, Some(2), None), expected);
            expected["provider_profile_name"] = json!("Night");
            assert_eq!(
                source().preview_params(profile, Some(2), Some("Night".into())),
                expected
            );
            expected
                .as_object_mut()
                .unwrap()
                .remove("provider_profile_name");
        }
    }

    #[test]
    fn replay_keeps_the_profile_but_drops_one_shot_failure() {
        let mut params = json!({"provider_profile": "high_quality", "provider_profile_copy": 2, "provider_profile_name": "Night"});
        prepare_preview(&mut params, Some(MockScenario::Reject));
        assert_eq!(params["simulate_failure"], true);
        prepare_preview(&mut params, Some(MockScenario::Failover));
        assert_eq!(params["simulate_recovery"], "failover");
        assert!(params.get("simulate_failure").is_none());
        prepare_preview(&mut params, None);
        assert_eq!(
            params,
            json!({"provider_profile": "high_quality", "provider_profile_copy": 2, "provider_profile_name": "Night"})
        );
        let mut legacy = json!({});
        prepare_preview(&mut legacy, None);
        assert_eq!(legacy["provider_profile"], "balanced");
        assert_eq!(ProviderProfile::from(None), ProviderProfile::Balanced);
        assert_eq!(
            ProviderProfile::from(Some("unknown".into())),
            ProviderProfile::Balanced
        );
    }
}
