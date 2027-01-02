//! Asynchronous generation contracts. Providers return bytes, not storage URLs.
use std::future::Future;

use serde::Serialize;
use utoipa::ToSchema;

use crate::domain::Inspiration;

mod contract;
mod drill;
mod health;
mod recovery;
pub use contract::*;
pub use drill::{DrillAction, DrillProbe, DrillRecord, ProbeStatus};
pub use health::{
    HealthSimulation, ModelCapability, ProviderConnection, ProviderHealth, ProviderModel,
};
pub(crate) use recovery::LocalMusicProvider;
pub use recovery::{MockRoute, MockScenario, PreviewRecovery};

pub trait LlmProvider: Sync {
    fn generate_text(&self, prompt: &str) -> impl Future<Output = ProviderResult<String>> + Send;
}

pub trait ImageProvider: Sync {
    fn generate_image(&self, prompt: &str) -> impl Future<Output = ProviderResult<Media>> + Send;
}

#[derive(Clone, Copy, Default)]
pub struct MockProvider;

/// Public provider metadata is deliberately static and contains no route,
/// credential, environment or database information.
#[derive(Debug, Serialize, ToSchema, PartialEq, Eq)]
pub struct ProviderStatus {
    pub id: &'static str,
    pub status: &'static str,
    pub enabled: bool,
}

#[derive(Debug, Serialize, ToSchema, PartialEq, Eq)]
pub struct ProviderStatusResponse {
    pub revision: u32,
    pub providers: Vec<ProviderStatus>,
}

pub fn registered_status() -> ProviderStatusResponse {
    ProviderStatusResponse {
        revision: 1,
        providers: vec![
            ProviderStatus {
                id: "mock",
                status: "available",
                enabled: true,
            },
            ProviderStatus {
                id: "live",
                status: "unconfigured",
                enabled: false,
            },
        ],
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct InspirationAnalysis {
    pub category: String,
    pub emotion: String,
    pub mock: bool,
}

pub trait InspirationAnalyzer: Sync {
    fn analyze(
        &self,
        idea: &Inspiration,
    ) -> impl Future<Output = Result<InspirationAnalysis, ProviderError>> + Send;
}

impl InspirationAnalyzer for MockProvider {
    async fn analyze(&self, idea: &Inspiration) -> Result<InspirationAnalysis, ProviderError> {
        let mentions = |words: &[&str]| {
            words.iter().any(|word| {
                idea.content.contains(word) || idea.tags.iter().any(|tag| tag.contains(word))
            })
        };
        let category = match idea.kind.as_str() {
            "voice" | "humming" | "ambient" => "声音素材",
            "photo" | "video" => "画面意象",
            "story" | "diary" | "dream" => "叙事片段",
            _ if mentions(&["旋律", "和弦", "节奏"]) => "旋律构思",
            _ => "歌词片段",
        };
        let emotion = if mentions(&["失眠", "孤独", "难过", "悲伤", "离别"]) {
            "忧伤"
        } else if mentions(&["开心", "快乐", "欢快", "雀跃"]) {
            "喜悦"
        } else if mentions(&["想念", "思念", "想家", "故乡"]) {
            "思念"
        } else if mentions(&["温暖", "拥抱", "阳光"]) {
            "温暖"
        } else {
            "平静"
        };
        Ok(InspirationAnalysis {
            category: category.into(),
            emotion: emotion.into(),
            mock: true,
        })
    }
}

// Keep the fixture stable across Rust versions and machines.
fn seed(prompt: &str) -> u32 {
    prompt
        .bytes()
        .fold(0u32, |n, b| n.wrapping_mul(31).wrapping_add(u32::from(b)))
}

impl LlmProvider for MockProvider {
    async fn generate_text(&self, prompt: &str) -> ProviderResult<String> {
        if let Some(output) = crate::producers::mock::response(prompt) {
            return Ok(Generated {
                output,
                cost_credits: 1,
            });
        }
        let theme: String = prompt
            .trim()
            .chars()
            .take(32)
            .map(|ch| if ch.is_whitespace() { ' ' } else { ch })
            .collect();
        let theme = if theme.is_empty() { "微光" } else { &theme };
        Ok(Generated {
            output: format!(
                "[主歌]\n把{theme}折进一张车票\n沿着窗上的雨点出发\n\n[副歌]\n等风翻过这一页\n{theme}就在下一站发芽"
            ),
            cost_credits: 1,
        })
    }
}

/// Project only the required creative inputs from the immutable job snapshot.
/// In particular, never forward session, owner, routing or billing metadata.
pub(crate) fn preview_request(
    id: uuid::Uuid,
    snapshot: &str,
) -> Result<(MusicRequest, Option<MockScenario>), ProviderError> {
    #[derive(serde::Deserialize)]
    struct Snapshot {
        provider: String,
        #[serde(default)]
        simulate_failure: bool,
        simulate_recovery: Option<MockScenario>,
        source_revision: i32,
        direction: crate::producers::Direction,
        sections: Vec<crate::drafts::LyricSection>,
        arrangement: Option<Vec<Option<crate::drafts::SectionArrangement>>>,
    }

    let data: Snapshot = serde_json::from_str(snapshot).map_err(|_| ProviderError::InvalidInput)?;
    if data.provider != "mock"
        || data.source_revision < 1
        || !(1..=32).contains(&data.sections.len())
        || data
            .sections
            .iter()
            .any(|s| !s.valid() || s.energy_plan.is_some() || s.arrangement.is_some())
        || data.arrangement.as_ref().is_some_and(|values| {
            values.len() != data.sections.len() || values.iter().flatten().any(|a| !a.valid())
        })
    {
        return Err(ProviderError::InvalidInput);
    }
    // This local outcome ends the job before any artifact is written.
    // The ordinary failed-job transaction refunds the hold and permits a new job.
    if data.simulate_failure {
        return Err(ProviderError::SimulatedFailure);
    }
    let mut prompt = serde_json::json!({
        "direction": data.direction,
        "sections": data.sections,
    });
    if let Some(arrangement) = data.arrangement {
        prompt["arrangement"] = serde_json::json!(arrangement);
    }
    let request = MusicRequest {
        idempotency_key: id.to_string(),
        revision: data.source_revision,
        model: MOCK_MUSIC_MODEL.into(),
        prompt: prompt.to_string(),
    };
    Ok((request, data.simulate_recovery))
}

impl MusicProvider for MockProvider {
    const LOCAL_FAILOVER: bool = true;

    async fn generate_music(&self, prompt: &str) -> ProviderResult<Media> {
        Ok(Generated {
            output: Media {
                content_type: "audio/wav",
                bytes: preview_tone(seed(prompt)),
            },
            cost_credits: MOCK_MUSIC_COST,
        })
    }
}

/// One second of mono 16-bit PCM. Integer triangle wave with a short fade at both ends.
fn preview_tone(seed: u32) -> Vec<u8> {
    const RATE: u32 = 8_000;
    const SIZE: u32 = RATE * 2;
    let mut wav = Vec::with_capacity(44 + SIZE as usize);
    wav.extend(b"RIFF");
    wav.extend((36 + SIZE).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes()); // PCM
    wav.extend(1u16.to_le_bytes()); // mono
    wav.extend(RATE.to_le_bytes());
    wav.extend(SIZE.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(SIZE.to_le_bytes());
    let frequency = 220 + seed % 440;
    for i in 0..RATE {
        let phase = i * frequency % RATE;
        let sample = (phase as i32 - 4000).abs() * 4 - 8000;
        let gain = i.min(RATE - 1 - i).min(160) as i32;
        wav.extend(((sample * gain / 160) as i16).to_le_bytes());
    }
    wav
}

impl ImageProvider for MockProvider {
    async fn generate_image(&self, prompt: &str) -> ProviderResult<Media> {
        let color = seed(prompt) & 0xffffff;
        // Only numeric colors enter the SVG, never prompt text.
        let svg = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="#{color:06x}"/><circle cx="128" cy="128" r="80" fill="none" stroke="white" stroke-width="8"/></svg>"##
        );
        Ok(Generated {
            output: Media {
                content_type: "image/svg+xml",
                bytes: svg.into_bytes(),
            },
            cost_credits: 2,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_projects_only_the_saved_creative_fields() {
        use serde_json::{Value, json};
        let id = uuid::Uuid::from_u128(42);
        let mut snapshot = json!({
            "provider": "mock", "route_model": "offline-demo", "source_revision": 2,
            "session_id": "discard", "other": "discard",
            "direction": {"title":"Orbit","genre":"pop","mood":"calm",
                "instruments":["synth"],"vocals":"soft","perspective":"first"},
            "sections":[{"kind":"verse","text":"Sample"},{"kind":"chorus","text":"测试"}]
        });
        let (request, scenario) = preview_request(id, &snapshot.to_string()).unwrap();
        assert_eq!(scenario, None);
        assert_eq!(request.idempotency_key, id.to_string());
        assert_eq!(request.revision, 2);
        assert_eq!(request.model, MOCK_MUSIC_MODEL);
        assert_eq!(
            serde_json::from_str::<Value>(&request.prompt).unwrap(),
            json!({"direction":snapshot["direction"],"sections":snapshot["sections"]})
        );
        snapshot["simulate_failure"] = json!(true);
        assert_eq!(
            preview_request(id, &snapshot.to_string()).err(),
            Some(ProviderError::SimulatedFailure)
        );
        assert!(!ProviderError::SimulatedFailure.retryable());
        snapshot["simulate_failure"] = json!(false);
        assert_eq!(
            preview_request(id, &snapshot.to_string()).unwrap().0.prompt,
            request.prompt
        );
        for (key, value) in [
            ("source_revision", json!(0)),
            ("provider", json!("unknown")),
            ("sections", json!([])),
            ("sections", json!([{"kind":"intro","text":"  "}])),
        ] {
            let old = snapshot[key].take();
            snapshot[key] = value;
            assert_eq!(
                preview_request(id, &snapshot.to_string()).err(),
                Some(ProviderError::InvalidInput)
            );
            snapshot[key] = old;
        }
    }

    #[tokio::test]
    async fn mock_produces_repeatable_lyrics_audio_and_image() {
        let mock = MockProvider;
        let lyrics = mock.generate_text("雨巷").await.unwrap();
        assert_eq!(lyrics, mock.generate_text("雨巷").await.unwrap());
        assert!(lyrics.output.contains("[副歌]"));
        assert!(lyrics.output.contains("雨巷"));

        let audio = mock.generate_music("雨巷").await.unwrap();
        assert_eq!(audio, mock.generate_music("雨巷").await.unwrap());
        assert_ne!(audio, mock.generate_music("晴天").await.unwrap());
        let wav = audio.output.bytes;
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 16_044);
        assert!(wav[44..].iter().any(|&b| b != 0));

        let image = mock.generate_image("<test>").await.unwrap();
        assert_eq!(image, mock.generate_image("<test>").await.unwrap());
        let svg = String::from_utf8(image.output.bytes).unwrap();
        assert!(svg.starts_with("<svg "));
        assert!(!svg.contains("<test>"));
    }
}
