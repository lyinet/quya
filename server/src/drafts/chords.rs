//! Chord symbols on a draft section. Keep in sync with web/src/drafts.ts.

fn after_note(value: &str) -> Option<&str> {
    let mut chars = value.chars();
    if !matches!(chars.next(), Some('A'..='G')) {
        return None;
    }
    let suffix = chars.as_str();
    Some(suffix.strip_prefix(['#', 'b', '♯', '♭']).unwrap_or(suffix))
}

fn symbol(value: &str) -> bool {
    let (main, bass) = value
        .split_once('/')
        .map_or((value, None), |(m, b)| (m, Some(b)));
    if bass.is_some_and(|b| after_note(b) != Some("")) {
        return false;
    }
    matches!(
        after_note(main),
        Some(
            "" | "m"
                | "maj"
                | "min"
                | "M"
                | "5"
                | "6"
                | "m6"
                | "7"
                | "m7"
                | "maj7"
                | "M7"
                | "min7"
                | "mMaj7"
                | "9"
                | "m9"
                | "maj9"
                | "11"
                | "m11"
                | "13"
                | "m13"
                | "maj13"
                | "dim"
                | "dim7"
                | "aug"
                | "aug7"
                | "sus2"
                | "sus4"
                | "7sus4"
                | "add9"
                | "madd9"
                | "m7b5"
                | "7b5"
                | "7#5"
                | "7b9"
                | "7#9"
        )
    )
}

pub(super) fn valid(chords: &[String]) -> bool {
    chords.len() <= 64 && chords.iter().all(|c| symbol(c))
}

#[cfg(test)]
mod tests {
    use super::super::{LyricSection, SaveDraft};
    use serde_json::json;

    #[test]
    fn chord_snapshots_round_trip_and_distinguish_edits_from_retries() {
        let legacy = json!({"kind":"verse", "text":"Synthetic"});
        let original: LyricSection = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(&original).unwrap(), legacy);
        let mut section = legacy;
        section["chords"] = json!(["Bbmaj7/D", "F♯m7", "E♭sus4", "C/G", "C/G"]);
        let saved: LyricSection = serde_json::from_value(section.clone()).unwrap();
        assert!(saved.valid() && saved != original);
        let stored = serde_json::to_value(&saved).unwrap();
        assert_eq!(stored, section);
        assert!(saved == serde_json::from_value(stored).unwrap());
        let mut reordered: LyricSection = serde_json::from_value(section).unwrap();
        reordered.chords.swap(0, 1);
        assert!(saved != reordered);
    }

    #[test]
    fn chord_validation_rejects_invalid_symbols_and_overflow() {
        let accepted = |chords| {
            serde_json::from_value::<SaveDraft>(json!({
                "revision": 1, "sections":[{"kind":"verse", "text":"Demo", "chords":chords}]
            }))
            .is_ok_and(|input| input.valid())
        };
        assert!(accepted(json!(vec!["C#m7b5/G"; 64])));
        assert!(!accepted(json!(vec!["C"; 65])));
        for value in [
            "",
            "H7",
            "A##",
            "Dm/",
            "E/B/F",
            "A/X",
            "C4",
            "C major",
            "C\n",
            "Db<script>",
        ] {
            assert!(!accepted(json!([value])));
        }
        for malformed in [json!(null), json!("C"), json!([1]), json!([{}])] {
            assert!(!accepted(malformed));
        }
    }
}
