//! Preview checkpoints share the job's event sequence, never its input or media.
use super::*;
use crate::domain::PreviewStage;

pub(super) trait PreviewProgress: Sync {
    fn standby(&self, user_id: Uuid) -> impl Future<Output = sqlx::Result<bool>> + Send;

    /// False means this attempt no longer owns the job. Stop without settling.
    fn record(
        &self,
        job: &QueueJob,
        stage: PreviewStage,
    ) -> impl Future<Output = sqlx::Result<bool>> + Send;
}

impl PreviewProgress for PgPool {
    async fn standby(&self, user_id: Uuid) -> sqlx::Result<bool> {
        crate::generations::drill_standby(self, user_id).await
    }

    async fn record(&self, job: &QueueJob, stage: PreviewStage) -> sqlx::Result<bool> {
        // Serialize with cancellation and the status trigger. Check the deadline
        // after locking, then release the lock before any provider or file I/O.
        let saved = sqlx::query(
            "WITH locked AS MATERIALIZED (
                SELECT id, status, attempts, cost_credits, available_at
                FROM active_generation_jobs
                WHERE id=$1 AND user_id=$2 AND status='running' AND attempts=$3
                FOR NO KEY UPDATE
             )
             INSERT INTO generation_job_events
                 (job_id, sequence, status, attempts, cost_credits, updated_at, stage)
             SELECT id, (SELECT coalesce(max(sequence), 0) + 1
                         FROM generation_job_events WHERE job_id=locked.id),
                    status, attempts, cost_credits, clock_timestamp(), $4
             FROM locked WHERE available_at > clock_timestamp()",
        )
        .bind(job.id)
        .bind(job.user_id)
        .bind(job.attempts)
        .bind(stage)
        .execute(self)
        .await?;
        Ok(saved.rows_affected() == 1)
    }
}

pub(super) async fn run(
    job: &mut QueueJob,
    provider: &impl MusicProvider,
    store: &impl ArtifactStore,
    progress: &impl PreviewProgress,
    delay: Duration,
) -> sqlx::Result<Option<Action>> {
    use PreviewStage::*;
    if !progress.record(job, Preparing).await? {
        return Ok(None);
    }
    let step = delay / 3;
    if !step.is_zero() {
        sleep(step).await;
    }
    let (request, scenario) =
        match preview_request(job.id, job.prompt.as_deref().unwrap_or_default()) {
            Ok(request) => request,
            Err(error) => return Ok(Some(Action::Fail(Failure::Provider(error)))),
        };
    if !progress.record(job, Rendering).await? {
        return Ok(None);
    }
    if !step.is_zero() {
        sleep(step).await;
    }
    let retry = job.attempts > 1;
    let rendered = if let Some(decision) = &mut job.recovery {
        // Preserve explicit recovery scenarios and reconciliation of retries.
        // A drill never reclaims a job or replaces its reserved credits.
        if !retry && scenario.is_none() && progress.standby(job.user_id).await? {
            decision.provider = MockRoute::MockB;
        }
        let local = crate::providers::LocalMusicProvider {
            route: decision.provider,
            variation: None,
            scenario,
            attempt: job.attempts,
        };
        MusicAdapter(&local).generate(&request, retry).await
    } else {
        MusicAdapter(provider).generate(&request, retry).await
    };
    let media = match rendered {
        Ok(media) => media,
        Err(error) => return Ok(Some(Action::Fail(Failure::Provider(error)))),
    };
    if !progress.record(job, Saving).await? {
        return Ok(None);
    }
    if store
        .put(job.id, job.attempts, &media.output.bytes)
        .await
        .is_err()
    {
        return Ok(Some(Action::Fail(Failure::Storage)));
    }
    if !delay.is_zero() {
        sleep(delay - step * 2).await;
    }
    Ok(Some(Action::Complete(Generated {
        output: json!({"audio_url": audio_url(job.id), "content_type": media.output.content_type}),
        cost_credits: media.cost_credits,
    })))
}
