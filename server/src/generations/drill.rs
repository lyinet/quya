use super::*;
use crate::providers::{DrillAction, DrillRecord};
use sqlx::{PgPool, types::Json};

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RunDrill {
    action: DrillAction,
    /// Only an initial health check can omit the last observed revision.
    #[schema(minimum = 0)]
    revision: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema, FromRow)]
pub struct DrillTask {
    id: Uuid,
    status: JobStatus,
    progress_percent: i32,
    /// Confirmed output route. An in-flight dispatch can still change.
    provider: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProviderDrill {
    revision: i64,
    records: Vec<DrillRecord>,
    tasks: Vec<DrillTask>,
}

impl ProviderDrill {
    async fn apply(&mut self, command: RunDrill) -> Result<(), GenerationError> {
        if command.revision.is_some_and(|v| v != self.revision)
            || (command.action != DrillAction::Check
                && (command.revision.is_none() || self.records.is_empty()))
        {
            return Err(GenerationError::DrillConflict);
        }
        let record = DrillRecord::run(self.records.first(), command.action)
            .await
            .ok_or(GenerationError::DrillConflict)?;
        self.revision += 1;
        self.records.insert(0, record);
        self.records.truncate(20);
        Ok(())
    }
}

impl Workspace {
    pub async fn provider_drill(
        &self,
        command: Option<RunDrill>,
    ) -> Result<ProviderDrill, GenerationError> {
        let saved: Option<(i64, Json<Vec<DrillRecord>>)> =
            sqlx::query_as("SELECT revision, records FROM provider_drills WHERE user_id=$1")
                .bind(self.user_id)
                .fetch_optional(&self.db)
                .await?;
        let (revision, Json(records)) = saved.unwrap_or((0, Json(Vec::new())));
        let mut report = ProviderDrill {
            revision,
            records,
            tasks: Vec::new(),
        };
        // Probe before taking any locks. A concurrent command must not be overwritten.
        if let Some(command) = command {
            report.apply(command).await?;
        }
        let mut tx = self.db.begin().await?;
        if report.revision != revision {
            let write = sqlx::query(
                "INSERT INTO provider_drills (user_id, revision, records) VALUES ($1,$2,$3)
                 ON CONFLICT (user_id) DO UPDATE SET revision=EXCLUDED.revision, records=EXCLUDED.records
                 WHERE provider_drills.revision=$4"
            ).bind(self.user_id).bind(report.revision).bind(Json(&report.records))
                .bind(revision).execute(&mut *tx).await?;
            if write.rows_affected() != 1 {
                return Err(GenerationError::DrillConflict);
            }
        }
        report.tasks = sqlx::query_as(
            "SELECT id, status, progress_percent,
                    CASE WHEN status='succeeded' THEN preview_recovery(id)->>'provider' END AS provider
             FROM generation_tasks
             WHERE user_id=$1 AND freeze_id IS NOT NULL AND params->>'provider'='mock'
               AND NOT (params ? 'simulate_recovery' OR params ? 'simulate_failure')
             ORDER BY (status IN ('queued','running')) DESC, updated_at DESC, id DESC LIMIT 8"
        ).bind(self.user_id).fetch_all(&mut *tx).await?;
        tx.commit().await?;
        Ok(report)
    }
}

/// Resolve at dispatch so a running preview can follow a switch after its claim.
pub(crate) async fn drill_standby(db: &PgPool, user_id: Uuid) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM provider_drills
         WHERE user_id=$1 AND records->0->>'active'='mock_b')",
    )
    .bind(user_id)
    .fetch_one(db)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use DrillAction::*;

    #[tokio::test]
    async fn provider_drill_rejects_stale_commands_and_bounds_the_account_log() {
        let mut report = ProviderDrill {
            revision: 0,
            records: vec![],
            tasks: vec![],
        };
        let command = |action, revision| RunDrill { action, revision };
        assert!(report.apply(command(Http503, Some(0))).await.is_err());
        report.apply(command(Check, None)).await.unwrap();
        assert!(report.apply(command(Http503, None)).await.is_err());
        report.apply(command(Http503, Some(1))).await.unwrap();
        assert!(report.apply(command(Undo, Some(1))).await.is_err());
        assert_eq!(report.revision, 2);
        assert_eq!(report.records[0].active, crate::providers::MockRoute::MockB);
        report.apply(command(Undo, Some(2))).await.unwrap();
        for _ in 0..21 {
            report.apply(command(Check, None)).await.unwrap();
        }
        assert_eq!((report.revision, report.records.len()), (24, 20));
        for bad in [
            json!({"action":"external"}),
            json!({"action":"check","url":"invalid"}),
        ] {
            assert!(serde_json::from_value::<RunDrill>(bad).is_err());
        }
    }
}
