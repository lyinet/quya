//! Transport-neutral contracts. Never include secrets or raw upstream errors.
use std::future::Future;

#[derive(Debug, PartialEq, Eq)]
pub struct Generated<T> {
    pub output: T,
    pub cost_credits: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Media {
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
}

/// Never put raw upstream messages, request bodies or credentials in a job.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderError {
    SimulatedFailure,
    InvalidInput,
    InvalidOutput,
    Authentication,
    RateLimited,
    Pending,
    Unavailable,
    Timeout,
}

pub type ProviderResult<T> = Result<Generated<T>, ProviderError>;

impl ProviderError {
    /// Only non-success status codes belong here. No provider message is retained.
    pub fn from_http_status(status: u16) -> Self {
        match status {
            401 | 403 => Self::Authentication,
            429 => Self::RateLimited,
            408 | 504 => Self::Timeout,
            400..=499 => Self::InvalidInput,
            500..=599 => Self::Unavailable,
            _ => Self::InvalidOutput,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::SimulatedFailure => "simulated_failure",
            Self::InvalidInput => "invalid_input",
            Self::InvalidOutput => "invalid_output",
            Self::Authentication => "provider_auth",
            Self::RateLimited => "provider_rate_limited",
            Self::Timeout => "provider_timeout",
            Self::Unavailable => "provider_unavailable",
            Self::Pending => "provider_pending",
        }
    }

    pub fn retryable(self) -> bool {
        matches!(
            self,
            Self::RateLimited | Self::Timeout | Self::Unavailable | Self::Pending
        )
    }
}

pub(crate) const MOCK_MUSIC_COST: u32 = 5;
pub(crate) const MOCK_MUSIC_MODEL: &str = "mock-music";

/// Routing has already checked endpoint syntax, health and music capability.
/// S10b deliberately has no live transport, even for a configured channel.
pub(crate) struct PreviewPlan<'a> {
    pub route_model: &'a str,
    pub mock_reason: &'static str,
}

impl<'a> PreviewPlan<'a> {
    pub fn offline(route: Option<(&'a str, bool)>) -> Self {
        let (route_model, mock_reason) = match route {
            None => (MOCK_MUSIC_MODEL, "no_route"),
            Some((model, _))
                if model.trim().is_empty()
                    || model.chars().count() > 120
                    || model.contains(char::is_control) =>
            {
                (MOCK_MUSIC_MODEL, "invalid_config")
            }
            Some((model, false)) => (model.trim(), "missing_key"),
            Some((model, true)) => (model.trim(), "offline"),
        };
        Self {
            route_model,
            mock_reason,
        }
    }
}

/// Opaque per-job key stays stable across attempts. No Debug on lyric content.
pub struct MusicRequest {
    pub idempotency_key: String,
    pub revision: i32,
    pub model: String,
    pub prompt: String,
}

pub enum MusicReply {
    Queued,
    Running,
    Completed {
        content_type: String,
        audio: Vec<u8>,
        credits: u32,
    },
    Rejected {
        status: u16,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum MusicStatus {
    Queued,
    Running,
    Succeeded(Generated<Media>),
    Failed(ProviderError),
}

pub trait MusicProvider: Sync {
    /// Only stateless local simulators may switch routes. Stateful adapters
    /// must reconcile with the original provider and idempotency key.
    const LOCAL_FAILOVER: bool = false;

    fn generate_music(&self, prompt: &str) -> impl Future<Output = ProviderResult<Media>> + Send;

    /// Stateless generators finish inline. Stateful providers override both
    /// operations and deduplicate submissions by request.idempotency_key.
    fn submit_music(
        &self,
        request: &MusicRequest,
    ) -> impl Future<Output = Result<MusicReply, ProviderError>> + Send {
        async move {
            let generated = self.generate_music(&request.prompt).await?;
            Ok(MusicReply::Completed {
                content_type: generated.output.content_type.into(),
                audio: generated.output.bytes,
                credits: generated.cost_credits,
            })
        }
    }

    /// None means definitely absent. Ambiguous lookups must return Err.
    fn lookup_music(
        &self,
        _key: &str,
    ) -> impl Future<Output = Result<Option<MusicReply>, ProviderError>> + Send {
        std::future::ready(Ok(None))
    }
}

pub struct MusicAdapter<'a, P>(pub &'a P);

impl<P: MusicProvider> MusicAdapter<'_, P> {
    /// Read only. A status observation cannot change a lease, settle or publish.
    pub async fn reconcile(&self, key: &str) -> Result<Option<MusicStatus>, ProviderError> {
        if key.trim().is_empty() {
            return Err(ProviderError::InvalidInput);
        }
        Ok(self.0.lookup_music(key).await?.map(map_reply))
    }

    /// Only the queue owns the attempt budget and backoff. Never resubmit
    /// after an ambiguous lookup or when an upstream job is still pending.
    pub async fn generate(&self, request: &MusicRequest, retry: bool) -> ProviderResult<Media> {
        if request.idempotency_key.trim().is_empty()
            || request.revision < 1
            || request.model.trim().is_empty()
            || request.prompt.trim().is_empty()
        {
            return Err(ProviderError::InvalidInput);
        }
        let prior = if retry {
            self.reconcile(&request.idempotency_key).await?
        } else {
            None
        };
        let status = match prior {
            Some(status) => status,
            None => map_reply(self.0.submit_music(request).await?),
        };
        match status {
            MusicStatus::Succeeded(media) => Ok(media),
            MusicStatus::Failed(error) => Err(error),
            MusicStatus::Queued | MusicStatus::Running => Err(ProviderError::Pending),
        }
    }
}

fn map_reply(reply: MusicReply) -> MusicStatus {
    match reply {
        MusicReply::Queued => MusicStatus::Queued,
        MusicReply::Running => MusicStatus::Running,
        MusicReply::Rejected { status } => {
            MusicStatus::Failed(ProviderError::from_http_status(status))
        }
        MusicReply::Completed {
            content_type,
            audio,
            credits,
        } => {
            if content_type != "audio/wav"
                || !(1..=MOCK_MUSIC_COST).contains(&credits)
                || !valid_pcm(&audio)
            {
                return MusicStatus::Failed(ProviderError::InvalidOutput);
            }
            MusicStatus::Succeeded(Generated {
                output: Media {
                    content_type: "audio/wav",
                    bytes: audio,
                },
                cost_credits: credits,
            })
        }
    }
}

// The preview contract accepts canonical PCM WAV. Other encodings and extra
// chunks must be normalized by a future transport before this boundary.
fn valid_pcm(bytes: &[u8]) -> bool {
    if bytes.len() <= 44 || bytes.len() > u32::MAX as usize {
        return false;
    }
    let field = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
    let frame = u16::from_le_bytes([bytes[32], bytes[33]]);
    &bytes[..4] == b"RIFF"
        && field(4) == (bytes.len() - 8) as u32
        && &bytes[8..16] == b"WAVEfmt "
        && field(16) == 16
        && bytes[20..22] == [1, 0]
        && (1..=2).contains(&channels)
        && frame == channels * 2
        && bytes[34..36] == [16, 0]
        && field(24) > 0
        && field(24).checked_mul(u32::from(frame)) == Some(field(28))
        && &bytes[36..40] == b"data"
        && field(40) == (bytes.len() - 44) as u32
        && field(40).is_multiple_of(u32::from(frame))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::task::{Context, Poll, Waker};

    #[test]
    fn offline_plan_needs_no_secret_and_checks_legacy_metadata() {
        assert_eq!(PreviewPlan::offline(None).mock_reason, "no_route");
        for model in [" ", "bad\nmodel", &"a".repeat(121)] {
            let plan = PreviewPlan::offline(Some((model, true)));
            assert_eq!(
                (plan.route_model, plan.mock_reason),
                ("mock-music", "invalid_config")
            );
        }
        for (present, reason) in [(false, "missing_key"), (true, "offline")] {
            let plan = PreviewPlan::offline(Some(("demo", present)));
            assert_eq!((plan.route_model, plan.mock_reason), ("demo", reason));
        }
    }

    #[test]
    fn simulated_failure_waits_for_an_explicit_retry() {
        let error = ProviderError::SimulatedFailure;
        assert_eq!(error.code(), "simulated_failure");
        assert!(!error.retryable());
    }

    #[test]
    fn rejection_codes_and_retry_policy_are_stable() {
        for (status, code, retryable) in [
            (400, "invalid_input", false),
            (401, "provider_auth", false),
            (403, "provider_auth", false),
            (429, "provider_rate_limited", true),
            (408, "provider_timeout", true),
            (504, "provider_timeout", true),
            (500, "provider_unavailable", true),
            (503, "provider_unavailable", true),
            (200, "invalid_output", false),
        ] {
            let MusicStatus::Failed(error) = map_reply(MusicReply::Rejected { status }) else {
                panic!("unexpected success");
            };
            assert_eq!((error.code(), error.retryable()), (code, retryable));
        }
        assert_eq!(map_reply(MusicReply::Queued), MusicStatus::Queued);
        assert_eq!(map_reply(MusicReply::Running), MusicStatus::Running);
    }

    fn wav() -> Vec<u8> {
        b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0".to_vec()
    }

    fn completed() -> MusicReply {
        MusicReply::Completed {
            content_type: "audio/wav".into(),
            audio: wav(),
            credits: 3,
        }
    }

    #[test]
    fn rejects_invalid_audio_and_unfunded_costs_before_storage() {
        for (mime, bytes, credits) in [
            ("audio/mpeg", wav(), 1),
            ("audio/wav", vec![], 1),
            ("audio/wav", wav(), 0),
            ("audio/wav", wav(), 6),
            ("audio/wav", wav()[..45].to_vec(), 1),
        ] {
            assert_eq!(
                map_reply(MusicReply::Completed {
                    content_type: mime.into(),
                    audio: bytes,
                    credits
                }),
                MusicStatus::Failed(ProviderError::InvalidOutput)
            );
        }
        for i in [0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 36, 40] {
            let mut bytes = wav();
            bytes[i] ^= 0xff;
            assert!(!valid_pcm(&bytes));
        }
    }

    // Test doubles complete synchronously, without an executor or timer.
    fn ready<T>(future: impl Future<Output = T>) -> T {
        match std::pin::pin!(future).poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Ready(result) => result,
            Poll::Pending => panic!("fake unexpectedly waited for I/O"),
        }
    }

    fn request() -> MusicRequest {
        MusicRequest {
            idempotency_key: "job-7".into(),
            revision: 3,
            model: "demo".into(),
            prompt: "sample".into(),
        }
    }

    struct Fake {
        lookup: fn() -> Result<Option<MusicReply>, ProviderError>,
        submit: fn() -> Result<MusicReply, ProviderError>,
    }

    impl MusicProvider for Fake {
        async fn generate_music(&self, _: &str) -> ProviderResult<Media> {
            panic!("legacy call")
        }

        async fn submit_music(&self, req: &MusicRequest) -> Result<MusicReply, ProviderError> {
            assert_eq!((req.idempotency_key.as_str(), req.revision), ("job-7", 3));
            assert_eq!(
                (req.model.as_str(), req.prompt.as_str()),
                ("demo", "sample")
            );
            (self.submit)()
        }

        async fn lookup_music(&self, key: &str) -> Result<Option<MusicReply>, ProviderError> {
            assert_eq!(key, "job-7");
            (self.lookup)()
        }
    }

    #[test]
    fn first_submission_and_confirmed_absence_use_the_same_key() {
        let mut fake = Fake {
            lookup: || panic!("unnecessary lookup"),
            submit: || Ok(completed()),
        };
        let result = ready(MusicAdapter(&fake).generate(&request(), false)).unwrap();
        assert_eq!(result.cost_credits, 3);
        assert_eq!(result.output.bytes, wav());
        fake.lookup = || Ok(None);
        assert_eq!(
            ready(MusicAdapter(&fake).generate(&request(), true)),
            Ok(result)
        );
        fake.submit = || Ok(MusicReply::Queued);
        assert_eq!(
            ready(MusicAdapter(&fake).generate(&request(), false)),
            Err(ProviderError::Pending)
        );
    }

    #[test]
    fn reconcile_never_resubmits_known_or_ambiguous_jobs() {
        let mut fake = Fake {
            lookup: || Ok(Some(completed())),
            submit: || panic!("duplicate"),
        };
        let result = ready(MusicAdapter(&fake).generate(&request(), true)).unwrap();
        assert_eq!(result.output.bytes, wav());
        fake.lookup = || Ok(Some(MusicReply::Running));
        assert_eq!(
            ready(MusicAdapter(&fake).generate(&request(), true)),
            Err(ProviderError::Pending)
        );
        fake.lookup = || Ok(Some(MusicReply::Rejected { status: 403 }));
        assert_eq!(
            ready(MusicAdapter(&fake).generate(&request(), true)),
            Err(ProviderError::Authentication)
        );
        fake.lookup = || Err(ProviderError::Timeout);
        assert_eq!(
            ready(MusicAdapter(&fake).generate(&request(), true)),
            Err(ProviderError::Timeout)
        );
    }

    #[test]
    fn malformed_requests_do_not_reach_a_transport() {
        let fake = Fake {
            lookup: || panic!("lookup"),
            submit: || panic!("submission"),
        };
        let mut req = request();
        req.idempotency_key.clear();
        assert_eq!(
            ready(MusicAdapter(&fake).generate(&req, true)),
            Err(ProviderError::InvalidInput)
        );
        assert_eq!(
            ready(MusicAdapter(&fake).reconcile(" ")),
            Err(ProviderError::InvalidInput)
        );
    }
}
