use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// MIDI pitch and a half-open tick range. Four ticks per beat, starting at zero.
/// 音高为 MIDI 编号，每拍四格，起点包含、终点不包含。
#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MelodyNote {
    #[schema(minimum = 0, maximum = 127)]
    pitch: u8,
    #[schema(minimum = 0, maximum = 4095)]
    start: u16,
    #[schema(minimum = 1, maximum = 4096)]
    end: u16,
}

pub(super) fn valid(notes: &[MelodyNote]) -> bool {
    notes.len() <= 512
        && notes
            .iter()
            .all(|n| n.pitch <= 127 && n.start < n.end && n.end <= 4096)
        && notes.windows(2).all(|pair| pair[0].end <= pair[1].start)
}

#[cfg(test)]
mod tests {
    use super::super::SaveDraft;
    use serde_json::{Value, json};

    fn accepts(track: Value) -> bool {
        serde_json::from_value::<SaveDraft>(json!({
            "revision":1, "sections":[{"kind":"verse","text":"Fixture"}], "melody":track
        }))
        .is_ok_and(|draft| draft.valid())
    }

    #[test]
    fn accepts_adjacent_notes_and_rejects_malformed_boundaries() {
        let a = json!({"pitch":0,"start":0,"end":1});
        let b = json!({"pitch":127,"start":1,"end":4096});
        assert!(accepts(json!([])));
        assert!(accepts(json!([a, b])));
        for track in [
            Value::Null,
            json!({}),
            json!([b, a]),
            json!([a, a]),
            json!([b,{"pitch":10,"start":2,"end":3}]),
            json!([{"pitch":128,"start":0,"end":1}]),
            json!([{"pitch":-1,"start":0,"end":1}]),
            json!([{"pitch":1.5,"start":0,"end":1}]),
            json!([{"pitch":2,"start":0.5,"end":1}]),
            json!([{"pitch":2,"start":-1,"end":1}]),
            json!([{"pitch":2,"start":1,"end":1}]),
            json!([{"pitch":2,"start":2,"end":1}]),
            json!([{"pitch":2,"start":0,"end":4097}]),
            json!([{"pitch":2,"start":0}]),
            json!([{"pitch":2,"start":0,"end":1,"extra":true}]),
        ] {
            assert!(!accepts(track.clone()), "{track}");
        }
    }

    #[test]
    fn track_size_is_bounded_even_for_valid_notes() {
        let mut notes: Vec<_> = (0..513)
            .map(|n| json!({"pitch":60,"start":n,"end":n+1}))
            .collect();
        assert!(!accepts(json!(notes)));
        notes.pop();
        assert!(accepts(json!(notes)));
    }
}
