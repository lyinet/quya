//! A fresh check of the local provider used by the offline generation pipeline.
use std::{future::Future, time::Duration};

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::time::{Instant, timeout};
use utoipa::ToSchema;

use super::{MOCK_MUSIC_MODEL, MockProvider, MusicProvider, ProviderError};

/// Each simulation applies only to the current request.
#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum HealthSimulation {
    Failure,
    Timeout,
    Empty,
}

#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProviderConnection {
    Connected,
    Failed,
    Timeout,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ModelCapability {
    Music,
    Text,
    Image,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProviderModel {
    pub id: &'static str,
    pub capability: ModelCapability,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProviderHealth {
    pub provider: &'static str,
    pub status: ProviderConnection,
    pub retryable: bool,
    pub latency_ms: u64,
    #[serde(with = "time::serde::rfc3339")]
    pub checked_at: OffsetDateTime,
    pub models: Vec<ProviderModel>,
}

impl MockProvider {
    async fn available_models(&self) -> Result<Vec<ProviderModel>, ProviderError> {
        // A lookup exercises the preview adapter without submitting a job. The
        // stateless simulator should have no result for this reserved identifier.
        if self.lookup_music("quya-health-check").await?.is_some() {
            return Err(ProviderError::InvalidOutput);
        }
        Ok(vec![
            ProviderModel {
                id: MOCK_MUSIC_MODEL,
                capability: ModelCapability::Music,
            },
            ProviderModel {
                id: "mock-text",
                capability: ModelCapability::Text,
            },
            ProviderModel {
                id: "mock-image",
                capability: ModelCapability::Image,
            },
        ])
    }

    pub async fn check_health(&self, simulate: Option<HealthSimulation>) -> ProviderHealth {
        let probe = async {
            match simulate {
                None => self.available_models().await,
                Some(HealthSimulation::Failure) => Err(ProviderError::Unavailable),
                Some(HealthSimulation::Timeout) => Err(ProviderError::Timeout),
                Some(HealthSimulation::Empty) => Ok(Vec::new()),
            }
        };
        check_catalog(probe, Duration::from_secs(3)).await
    }
}

async fn check_catalog(
    probe: impl Future<Output = Result<Vec<ProviderModel>, ProviderError>>,
    deadline: Duration,
) -> ProviderHealth {
    let start = Instant::now();
    let result = timeout(deadline, probe)
        .await
        .unwrap_or(Err(ProviderError::Timeout));
    let (status, retryable, models) = match result {
        Ok(models) => (ProviderConnection::Connected, false, models),
        Err(ProviderError::Timeout) => (ProviderConnection::Timeout, true, Vec::new()),
        Err(error) => (ProviderConnection::Failed, error.retryable(), Vec::new()),
    };
    ProviderHealth {
        provider: "mock",
        status,
        retryable,
        latency_ms: start.elapsed().as_millis() as u64,
        checked_at: OffsetDateTime::now_utc(),
        models,
    }
}

#[cfg(test)]
mod tests {
    use std::future::{pending, ready};

    use super::*;

    #[tokio::test]
    async fn empty_catalog_is_a_successful_connection() {
        let report = check_catalog(ready(Ok(vec![])), Duration::from_secs(1)).await;
        assert_eq!(report.status, ProviderConnection::Connected);
        assert!(report.models.is_empty());
        assert!(!report.retryable);
    }

    #[tokio::test]
    async fn failures_follow_the_provider_retry_policy_and_return_no_models() {
        for (error, status, retryable) in [
            (ProviderError::Unavailable, ProviderConnection::Failed, true),
            (
                ProviderError::Authentication,
                ProviderConnection::Failed,
                false,
            ),
            (ProviderError::Timeout, ProviderConnection::Timeout, true),
        ] {
            let report = check_catalog(ready(Err(error)), Duration::from_secs(1)).await;
            assert_eq!(report.status, status);
            assert_eq!(report.retryable, retryable);
            assert!(report.models.is_empty());
        }
    }

    #[tokio::test]
    async fn stalled_probe_expires_and_a_fresh_check_recovers() {
        let report = check_catalog(pending(), Duration::from_millis(5)).await;
        assert_eq!(report.status, ProviderConnection::Timeout);
        assert!(report.retryable && report.models.is_empty());
        assert!(report.latency_ms >= 5);
        let fresh = MockProvider.check_health(None).await;
        assert_eq!(fresh.status, ProviderConnection::Connected);
        assert!(!fresh.retryable);
        assert!(
            fresh
                .models
                .iter()
                .any(|model| model.id == MOCK_MUSIC_MODEL)
        );
    }
}
