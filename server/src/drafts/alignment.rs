use super::LyricSection;
use crate::lyric_analysis::syllable_count;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Clone, Copy, Deserialize, Serialize, ToSchema, PartialEq)]
enum Meter {
    #[serde(rename = "2/4")]
    TwoFour,
    #[serde(rename = "3/4")]
    ThreeFour,
    #[serde(rename = "4/4")]
    FourFour,
    #[serde(rename = "6/8")]
    SixEight,
}

impl Meter {
    // In 6/8 each eighth-note slot can carry a syllable.
    fn slots(self) -> usize {
        match self {
            Self::TwoFour => 2,
            Self::ThreeFour => 3,
            Self::FourFour => 4,
            Self::SixEight => 6,
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct AlignmentSettings {
    meter: Meter,
    #[schema(minimum = 1, maximum = 4)]
    bars_per_line: u8,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
pub struct LyricAlignment {
    pub(super) settings: AlignmentSettings,
    lines: Vec<AlignedLine>,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
struct AlignedLine {
    /// One-based section and physical line, including skipped blank lines.
    section: usize,
    line: usize,
    syllables: usize,
    /// Filled slots in each target or overflow bar. Empty target bars have zero.
    bars: Vec<usize>,
    /// Estimated syllables minus target slots.
    delta: i32,
    flagged: bool,
}

impl AlignmentSettings {
    pub(super) fn valid(self) -> bool {
        (1..=4).contains(&self.bars_per_line)
    }

    pub(super) fn align(self, sections: &[LyricSection]) -> LyricAlignment {
        let slots = self.meter.slots();
        let target = slots * self.bars_per_line as usize;
        let mut lines = Vec::new();
        for (s, section) in sections.iter().enumerate() {
            for (l, text) in section.text.lines().enumerate() {
                let syllables = syllable_count(text);
                if syllables == 0 {
                    continue;
                }
                let delta = syllables as i32 - target as i32;
                let bars = (0..target.max(syllables))
                    .step_by(slots)
                    .map(|start| syllables.saturating_sub(start).min(slots))
                    .collect();
                lines.push(AlignedLine {
                    section: s + 1,
                    line: l + 1,
                    syllables,
                    bars,
                    delta,
                    flagged: delta.abs() >= 2,
                });
            }
        }
        LyricAlignment {
            settings: self,
            lines,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::SaveDraft;
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn alignment_matches_bilingual_fixture_and_roundtrips_as_json() {
        let sample: Value = serde_json::from_str(include_str!("alignment_fixture.json")).unwrap();
        let sections: Vec<LyricSection> =
            serde_json::from_value(sample["sections"].clone()).unwrap();
        let settings: AlignmentSettings =
            serde_json::from_value(sample["settings"].clone()).unwrap();
        let report = settings.align(&sections);
        let stored = json!(report);
        assert_eq!(stored["lines"], sample["lines"]);
        assert_eq!(stored["settings"], sample["settings"]);
        assert!(serde_json::from_value::<LyricAlignment>(stored).unwrap() == report);
    }

    #[test]
    fn bars_include_empty_slots_and_overflow_for_each_meter() {
        let sections =
            [
                serde_json::from_value(json!({"kind":"verse","text":"星\n山河空明月光照"}))
                    .unwrap(),
            ];
        for (meter, bars, delta) in [
            ("2/4", vec![2, 2, 2, 1], 3),
            ("3/4", vec![3, 3, 1], 1),
            ("4/4", vec![4, 3], -1),
            ("6/8", vec![6, 1], -5),
        ] {
            let settings: AlignmentSettings =
                serde_json::from_value(json!({"meter":meter,"bars_per_line":2})).unwrap();
            let report = settings.align(&sections);
            assert_eq!(report.lines[0].bars, [1, 0]);
            assert!(report.lines[0].flagged);
            assert_eq!(report.lines[1].bars, bars);
            assert_eq!(report.lines[1].delta, delta);
            assert_eq!(report.lines[1].flagged, delta.abs() >= 2);
        }
    }

    #[test]
    fn alignment_settings_distinguish_clear_from_omission_and_reject_forged_rows() {
        let mut input = json!({"revision":2,"sections":[{"kind":"verse","text":"Test"}]});
        let parse = |body: &Value| serde_json::from_value::<SaveDraft>(body.clone());
        assert!(parse(&input).unwrap().alignment.is_none());
        input["alignment"] = Value::Null;
        assert!(matches!(parse(&input).unwrap().alignment, Some(None)));
        for settings in [
            json!({"meter":"7/4","bars_per_line":1}),
            json!({"meter":"3/4","bars_per_line":0}),
            json!({"meter":"4/4","bars_per_line":5}),
            json!({"meter":"4/4","bars_per_line":1.5}),
            json!({"meter":"4/4","bars_per_line":1,"lines":[]}),
        ] {
            input["alignment"] = settings;
            assert!(!parse(&input).is_ok_and(|d| d.valid()));
        }
        input["alignment"] = json!({"meter":"6/8","bars_per_line":4});
        assert!(parse(&input).unwrap().valid());
    }
}
