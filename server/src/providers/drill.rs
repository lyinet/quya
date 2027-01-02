//! Local probes and the routing decision for ordinary simulated previews.
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::time::{Duration, Instant, timeout};
use utoipa::ToSchema;

use super::{LocalMusicProvider, MockRoute, MusicProvider, ProviderError};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DrillAction {
    Check,
    Timeout,
    Http503,
    Undo,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProbeStatus {
    Healthy,
    Timeout,
    Http503,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
pub struct DrillProbe {
    pub status: ProbeStatus,
    pub latency_ms: u64,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
pub struct DrillRecord {
    pub action: DrillAction,
    pub primary: DrillProbe,
    pub standby: DrillProbe,
    pub active: MockRoute,
    #[serde(with = "time::serde::rfc3339")]
    pub checked_at: OffsetDateTime,
}

async fn probe(route: MockRoute, fault: ProbeStatus) -> DrillProbe {
    let local = LocalMusicProvider {
        route,
        variation: None,
        scenario: None,
        attempt: 1,
    };
    let start = Instant::now();
    let lookup = async {
        match fault {
            ProbeStatus::Timeout => std::future::pending().await,
            ProbeStatus::Http503 => Err(ProviderError::from_http_status(503)),
            ProbeStatus::Healthy => local.lookup_music("quya-drill-check").await,
        }
    };
    let status = match timeout(Duration::from_millis(25), lookup).await {
        Ok(Ok(None)) => ProbeStatus::Healthy,
        Err(_) | Ok(Err(ProviderError::Timeout)) => ProbeStatus::Timeout,
        _ => ProbeStatus::Http503,
    };
    DrillProbe {
        status,
        latency_ms: start.elapsed().as_millis() as u64,
    }
}

impl DrillRecord {
    pub(crate) async fn run(previous: Option<&Self>, action: DrillAction) -> Option<Self> {
        use MockRoute::{MockA, MockB};
        let last = previous.map_or(ProbeStatus::Healthy, |row| row.primary.status);
        // Checking again observes the injected outage until explicitly undone.
        let fault = match action {
            DrillAction::Check => last,
            DrillAction::Undo if last != ProbeStatus::Healthy => ProbeStatus::Healthy,
            DrillAction::Timeout if last == ProbeStatus::Healthy => ProbeStatus::Timeout,
            DrillAction::Http503 if last == ProbeStatus::Healthy => ProbeStatus::Http503,
            _ => return None,
        };
        let primary = probe(MockA, fault).await;
        let standby = probe(MockB, ProbeStatus::Healthy).await;
        let active = match (primary.status, standby.status) {
            (ProbeStatus::Healthy, _) => MockA,
            (_, ProbeStatus::Healthy) => MockB,
            _ => return None,
        };
        Some(Self {
            action,
            primary,
            standby,
            active,
            checked_at: OffsetDateTime::now_utc(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn provider_drill_checks_preserve_outage_and_undo_restores_primary() {
        for (action, status) in [
            (DrillAction::Timeout, ProbeStatus::Timeout),
            (DrillAction::Http503, ProbeStatus::Http503),
        ] {
            let initial = DrillRecord::run(None, DrillAction::Check).await.unwrap();
            assert_eq!(initial.active, MockRoute::MockA);
            assert!(
                DrillRecord::run(Some(&initial), DrillAction::Undo)
                    .await
                    .is_none()
            );
            let failed = DrillRecord::run(Some(&initial), action).await.unwrap();
            assert_eq!(failed.primary.status, status);
            if action == DrillAction::Timeout {
                assert!(failed.primary.latency_ms >= 25);
            }
            assert_eq!(failed.standby.status, ProbeStatus::Healthy);
            assert_eq!(failed.active, MockRoute::MockB);
            assert!(DrillRecord::run(Some(&failed), action).await.is_none());
            let saved = serde_json::to_value(&failed).unwrap();
            assert_eq!(saved["active"], "mock_b");
            assert_eq!(
                saved["primary"]["status"],
                if action == DrillAction::Timeout {
                    "timeout"
                } else {
                    "http503"
                }
            );
            let saved = serde_json::from_value(saved).unwrap();
            let again = DrillRecord::run(Some(&saved), DrillAction::Check)
                .await
                .unwrap();
            assert_eq!(again.primary.status, status);
            let undo = DrillRecord::run(Some(&again), DrillAction::Undo)
                .await
                .unwrap();
            assert_eq!(undo.primary.status, ProbeStatus::Healthy);
            assert_eq!(undo.active, MockRoute::MockA);
        }
    }
}
