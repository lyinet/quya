//! Asynchronous generation contracts. Providers return bytes, not storage URLs.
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
    InvalidInput,
    Unavailable,
    Timeout,
}

pub type ProviderResult<T> = Result<Generated<T>, ProviderError>;

pub trait LlmProvider: Sync {
    fn generate_text(&self, prompt: &str) -> impl Future<Output = ProviderResult<String>> + Send;
}

pub trait MusicProvider: Sync {
    fn generate_music(&self, prompt: &str) -> impl Future<Output = ProviderResult<Media>> + Send;
}

pub trait ImageProvider: Sync {
    fn generate_image(&self, prompt: &str) -> impl Future<Output = ProviderResult<Media>> + Send;
}

#[derive(Clone, Copy, Default)]
pub struct MockProvider;

// Keep the fixture stable across Rust versions and machines.
fn seed(prompt: &str) -> u32 {
    prompt
        .bytes()
        .fold(0u32, |n, b| n.wrapping_mul(31).wrapping_add(u32::from(b)))
}

impl LlmProvider for MockProvider {
    async fn generate_text(&self, prompt: &str) -> ProviderResult<String> {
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

impl MusicProvider for MockProvider {
    async fn generate_music(&self, prompt: &str) -> ProviderResult<Media> {
        Ok(Generated {
            output: Media {
                content_type: "audio/wav",
                bytes: preview_tone(seed(prompt)),
            },
            cost_credits: 5,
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
