use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{Direction, DraftError, Genes, valid_text};

/// Base is available only for a field absent from both version snapshots.
#[derive(Clone, Copy, Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GeneChoice {
    First,
    Second,
    Merge,
    Base,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct FusionFields {
    genre: GeneChoice,
    mood: GeneChoice,
    instruments: GeneChoice,
    vocals: GeneChoice,
    perspective: GeneChoice,
}

impl GeneChoice {
    fn pick<T>(
        self,
        first: Option<T>,
        second: Option<T>,
        base: T,
        merge: fn(T, T) -> Option<T>,
    ) -> Result<T, DraftError> {
        match (self, first, second) {
            (Self::First, a, _) => a,
            (Self::Second, _, b) => b,
            (Self::Merge, Some(a), Some(b)) => merge(a, b),
            (Self::Base, None, None) => Some(base),
            _ => None,
        }
        .ok_or(DraftError::Invalid)
    }
}

// Keep these rules in sync with web/src/fusion.ts. On overflow the user
// can choose a single source and keep its complete value.
fn merge_text(first: String, second: String) -> Option<String> {
    let (a, b) = (first.trim(), second.trim());
    let text = if a == b {
        a.to_owned()
    } else {
        format!("{a} / {b}")
    };
    valid_text(&text, 200).then_some(text)
}

fn merge_instruments(first: Vec<String>, second: Vec<String>) -> Option<Vec<String>> {
    let mut instruments: Vec<String> = Vec::new();
    for item in first.iter().chain(&second) {
        let name = item.trim();
        if !instruments.iter().any(|n| n.eq_ignore_ascii_case(name)) {
            instruments.push(name.to_owned());
        }
    }
    (instruments.len() <= 8).then_some(instruments)
}

impl FusionFields {
    pub(super) fn apply(
        &self,
        a: Genes,
        b: Genes,
        base: Direction,
    ) -> Result<Direction, DraftError> {
        if a == Genes::default() || b == Genes::default() {
            return Err(DraftError::Invalid);
        }
        Ok(Direction {
            title: base.title,
            genre: self.genre.pick(a.genre, b.genre, base.genre, merge_text)?,
            mood: self.mood.pick(a.mood, b.mood, base.mood, merge_text)?,
            instruments: self.instruments.pick(
                a.instruments,
                b.instruments,
                base.instruments,
                merge_instruments,
            )?,
            vocals: self
                .vocals
                .pick(a.vocals, b.vocals, base.vocals, merge_text)?,
            perspective: self.perspective.pick(
                a.perspective,
                b.perspective,
                base.perspective,
                merge_text,
            )?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{GeneChoice::*, *};

    fn base() -> Direction {
        Direction {
            title: "Orbit".into(),
            genre: "pop".into(),
            mood: "warm".into(),
            instruments: vec!["bells".into()],
            vocals: "choir".into(),
            perspective: "we".into(),
        }
    }

    #[test]
    fn picks_one_source_or_merges_in_order_and_keeps_the_base_title() {
        let a = Genes {
            genre: Some("folk".into()),
            mood: Some("calm".into()),
            instruments: Some(vec![" Piano ".into(), "笛子".into()]),
            vocals: Some("solo".into()),
            perspective: Some("I".into()),
        };
        let b = Genes {
            genre: Some("jazz".into()),
            mood: Some("bright".into()),
            instruments: Some(vec!["piano".into(), "bass".into(), "　笛子".into()]),
            vocals: Some("duet".into()),
            perspective: Some("you".into()),
        };
        let fields = FusionFields {
            genre: First,
            mood: Second,
            instruments: Merge,
            vocals: Merge,
            perspective: Second,
        };
        let result = fields.apply(a, b, base()).unwrap();
        assert_eq!(result.title, "Orbit");
        assert_eq!(result.genre, "folk");
        assert_eq!(result.mood, "bright");
        assert_eq!(result.instruments, ["Piano", "笛子", "bass"]);
        assert_eq!(result.vocals, "solo / duet");
        assert_eq!(result.perspective, "you");
    }

    #[test]
    fn partial_versions_cannot_claim_unavailable_fields_or_hide_available_ones() {
        let a = || Genes {
            mood: Some("calm".into()),
            ..Genes::default()
        };
        let b = || Genes {
            vocals: Some("solo".into()),
            ..Genes::default()
        };
        let mut fields = FusionFields {
            genre: Base,
            mood: First,
            instruments: Base,
            vocals: Second,
            perspective: Base,
        };
        let result = fields.apply(a(), b(), base()).unwrap();
        assert_eq!(result.genre, "pop");
        assert_eq!(result.instruments, ["bells"]);
        assert_eq!(result.vocals, "solo");
        assert_eq!(result.mood, "calm");
        assert_eq!(result.perspective, "we");
        for choice in [Base, Merge, Second] {
            fields.mood = choice;
            assert!(matches!(
                fields.apply(a(), b(), base()),
                Err(DraftError::Invalid)
            ));
        }
        fields.mood = Base;
        assert!(matches!(
            fields.apply(Genes::default(), b(), base()),
            Err(DraftError::Invalid)
        ));
        fields.mood = First;
        fields.vocals = Base;
        assert!(matches!(
            fields.apply(a(), Genes::default(), base()),
            Err(DraftError::Invalid)
        ));
    }

    #[test]
    fn merges_respect_unicode_and_instrument_limits_without_truncating() {
        assert_eq!(
            merge_text("　jazz ".into(), "jazz".into()).as_deref(),
            Some("jazz")
        );
        assert_eq!(
            merge_text("🎶".repeat(196), "风".into())
                .unwrap()
                .chars()
                .count(),
            200
        );
        assert!(merge_text("🎶".repeat(196), "风雨".into()).is_none());
        let eight = || (0..8).map(|i| i.to_string()).collect();
        assert_eq!(
            merge_instruments(eight(), vec![" 7 ".into()])
                .unwrap()
                .len(),
            8
        );
        assert!(merge_instruments(eight(), vec!["8".into()]).is_none());
    }
}
