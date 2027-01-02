//! Stateless local simulators. The queue owns the retry schedule and records
//! the chosen route before dispatch. These never look up configured channels.
use super::{
    Media, MockProvider, MusicProvider, ProviderError, ProviderResult, preview_tone, seed,
};
use rand::Rng;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MockRoute {
    MockA,
    MockB,
    MockC,
}

impl MockRoute {
    pub(crate) fn fallback(self) -> Self {
        match self {
            Self::MockA => Self::MockB,
            Self::MockB | Self::MockC => Self::MockC,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MockScenario {
    RetryOnce,
    Failover,
    Exhaust,
    Reject,
}

/// Public decision on a single status transition. Attempts, error code, status
/// and timestamp live on the enclosing job event. No raw provider data.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
pub struct PreviewRecovery {
    pub provider: MockRoute,
    pub next_provider: Option<MockRoute>,
    pub retryable: Option<bool>,
    pub backoff_seconds: i32,
    pub max_attempts: i32,
}

pub(crate) struct LocalMusicProvider {
    pub route: MockRoute,
    pub scenario: Option<MockScenario>,
    pub attempt: i32,
    pub variation: Option<u32>,
}

const B_OFFSET: u32 = 37;

impl LocalMusicProvider {
    /// Sample inside the simulators. Both receive the exact same creative input.
    /// A uniform starting pitch and a symmetric gap hide the usual fixed B offset.
    pub(crate) fn blind_pair(rng: &mut impl Rng) -> [Self; 2] {
        let first = rng.gen_range(0..440);
        let gap = rng.gen_range(B_OFFSET..=440 - B_OFFSET);
        let local = |route, shift| Self {
            route,
            variation: Some(shift),
            scenario: None,
            attempt: 1,
        };
        [
            local(MockRoute::MockA, first),
            local(MockRoute::MockB, (first + gap - B_OFFSET) % 440),
        ]
    }
}

impl MusicProvider for LocalMusicProvider {
    async fn generate_music(&self, prompt: &str) -> ProviderResult<Media> {
        use MockRoute::*;
        use MockScenario::*;
        use ProviderError::*;
        // Each injected outage belongs to a provider, not an attempt. A
        // misrouted retry would encounter the same outage again.
        match (self.scenario, self.route) {
            (Some(RetryOnce), _) if self.attempt == 1 => return Err(Pending),
            (Some(Failover | Exhaust), MockA) => return Err(Unavailable),
            (Some(Failover | Exhaust), MockB) => return Err(RateLimited),
            (Some(Exhaust), MockC) => return Err(Timeout),
            (Some(Reject), _) => return Err(SimulatedFailure),
            _ => {}
        }
        match self.route {
            MockA if self.variation.is_none() => MockProvider.generate_music(prompt).await,
            route => {
                // Distinct deterministic test tones, identical billing and format.
                let offset = match route {
                    MockA => 0,
                    MockB => B_OFFSET,
                    MockC => 73,
                };
                let pitch = match self.variation {
                    Some(shift) => seed(prompt) % 440 + offset + shift,
                    None => seed(prompt).wrapping_add(offset),
                };
                Ok(super::Generated {
                    output: Media {
                        content_type: "audio/wav",
                        bytes: preview_tone(pitch),
                    },
                    cost_credits: super::MOCK_MUSIC_COST,
                })
            }
        }
    }
}
