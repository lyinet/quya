use super::*;

impl PreviewRecovery {
    pub(super) fn active(provider: MockRoute) -> Self {
        Self {
            provider,
            next_provider: None,
            retryable: None,
            backoff_seconds: 0,
            max_attempts: MAX_ATTEMPTS,
        }
    }

    pub(super) fn record_failure(&mut self, reason: &Failure, delay: i32) {
        self.retryable = Some(reason.retryable());
        self.backoff_seconds = delay;
        // Pending work must be reconciled on its original route. Storage
        // errors and expired leases do not imply that a provider is down.
        self.next_provider = (delay > 0).then(|| match reason {
            Failure::Provider(
                ProviderError::Unavailable | ProviderError::Timeout | ProviderError::RateLimited,
            ) => self.provider.fallback(),
            _ => self.provider,
        });
    }
}

impl QueueJob {
    pub(super) fn configure_recovery<P: MusicProvider>(&mut self) {
        if P::LOCAL_FAILOVER && self.kind == "music" && self.freeze_id.is_some() {
            self.recovery
                .get_or_insert_with(|| PreviewRecovery::active(MockRoute::MockA));
        } else {
            self.recovery = None;
        }
    }

    pub(super) async fn audit_recovery(
        &self,
        conn: &mut PgConnection,
        decision: PreviewRecovery,
    ) -> sqlx::Result<()> {
        // The parent lock is held. Only annotate the trigger row created by
        // this transition. A missing event must roll back the job change too.
        let written = sqlx::query(
            "UPDATE generation_job_events SET recovery=$4
             WHERE job_id=$1 AND status=$2 AND attempts=$3 AND stage IS NULL
               AND recovery IS NULL AND sequence=(
                   SELECT max(sequence) FROM generation_job_events WHERE job_id=$1
               )",
        )
        .bind(self.id)
        .bind(self.status)
        .bind(self.attempts)
        .bind(sqlx::types::Json(decision))
        .execute(conn)
        .await?;
        if written.rows_affected() != 1 {
            return Err(sqlx::Error::Protocol("missing preview transition".into()));
        }
        Ok(())
    }
}
