use super::{DraftError, DraftSnapshot};
use crate::drafts::{LyricSection, melody};
use serde::Deserialize;
use utoipa::ToSchema;

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
enum Side {
    Left,
    Right,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct MergePlan {
    #[schema(minimum = 1)]
    pub(super) right: i32,
    /// One decision per position, up to the longer source. A missing side omits that position.
    #[schema(min_items = 1, max_items = 32)]
    choices: Vec<Side>,
    /// Source of the entire melody and alignment settings.
    tracks: Side,
    /// Only submit after reviewing the resulting sections.
    confirmed: bool,
}

impl MergePlan {
    pub(super) fn valid(&self, left: i32, revision: i32) -> bool {
        self.confirmed
            && self.right != left
            && (1..=revision).contains(&self.right)
            && (1..=32).contains(&self.choices.len())
    }

    pub(super) fn apply(
        self,
        left: DraftSnapshot,
        right: DraftSnapshot,
        target: i32,
    ) -> Result<DraftSnapshot, DraftError> {
        if left.draft_id != right.draft_id
            || self.right != right.revision
            || self.choices.len() != left.sections.len().max(right.sections.len())
        {
            return Err(DraftError::Invalid);
        }
        // Advance both iterators even when a section is omitted. Repeated kinds
        // stay distinct and the next decision always addresses its original slot.
        let mut a = left.sections.into_iter();
        let mut b = right.sections.into_iter();
        let sections: Vec<_> = self
            .choices
            .into_iter()
            .filter_map(|side| {
                let (x, y) = (a.next(), b.next());
                match side {
                    Side::Left => x,
                    Side::Right => y,
                }
            })
            .collect();
        let (melody, alignment) = match self.tracks {
            Side::Left => (left.melody, left.alignment),
            Side::Right => (right.melody, right.alignment),
        };
        if sections.is_empty()
            || !sections.iter().all(LyricSection::valid)
            || !melody::valid(&melody)
            || alignment.as_ref().is_some_and(|a| !a.settings.valid())
        {
            return Err(DraftError::Invalid);
        }
        Ok(DraftSnapshot {
            draft_id: left.draft_id,
            revision: target,
            alignment: alignment.map(|a| a.settings.align(&sections)),
            sections,
            melody,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drafts::{AlignmentSettings, ChangeHead};
    use serde_json::{Value, json};
    use uuid::Uuid;

    fn pair() -> (DraftSnapshot, DraftSnapshot) {
        let draft_id = Uuid::new_v4();
        let left = DraftSnapshot {
            draft_id,
            revision: 2,
            sections: serde_json::from_value(json!([
                {"kind":"verse","text":"Left","chords":["F"]},
                {"kind":"verse","text":"Repeat","chords":["Dm"]}
            ]))
            .unwrap(),
            melody: vec![],
            alignment: None,
        };
        let settings: AlignmentSettings =
            serde_json::from_value(json!({"meter":"3/4","bars_per_line":1})).unwrap();
        let mut right = DraftSnapshot {
            draft_id,
            revision: 5,
            sections: serde_json::from_value(json!([
                {"kind":"intro","text":"Right","chords":["C"]},
                {"kind":"verse","text":"Repeat","chords":["G"]},
                {"kind":"outro","text":"星光"}
            ]))
            .unwrap(),
            melody: serde_json::from_value(json!([{"pitch":62,"start":4,"end":6}])).unwrap(),
            alignment: None,
        };
        right.alignment = Some(settings.align(&right.sections));
        (left, right)
    }

    fn change(choices: Value, tracks: &str) -> ChangeHead {
        serde_json::from_value(json!({
            "action":"merge","revision":8,"source":2,
            "merge":{"right":5,"choices":choices,"tracks":tracks,"confirmed":true}
        }))
        .unwrap()
    }

    #[test]
    fn merge_preserves_whole_sections_and_realigns_the_selected_track() {
        let change = change(json!(["left", "right", "left"]), "right");
        assert!(change.valid());
        assert!(matches!(change.target(9), Err(DraftError::Changed)));
        let target = change.target(8).unwrap();
        let (left, right) = pair();
        let result = change.merge.unwrap().apply(left, right, target).unwrap();
        let (left, right) = pair();
        assert_eq!(result.revision, 9);
        assert_eq!(result.sections.len(), 2);
        assert!(result.sections[0] == left.sections[0]);
        assert!(result.sections[1] == right.sections[1]);
        assert!(result.melody == right.melody);
        let expected = right.alignment.unwrap().settings.align(&result.sections);
        assert!(result.alignment == Some(expected));
    }

    #[test]
    fn merge_can_include_a_one_sided_tail_and_disable_alignment() {
        let (left, right) = pair();
        let result = change(json!(["right", "left", "right"]), "left")
            .merge
            .unwrap()
            .apply(left, right, 9)
            .unwrap();
        assert_eq!(result.sections.len(), 3);
        assert_eq!(result.sections[0].text, "Right");
        assert_eq!(result.sections[1].chords, ["Dm"]);
        assert_eq!(result.sections[2].text, "星光");
        assert!(result.melody.is_empty() && result.alignment.is_none());
    }

    #[test]
    fn merge_rejects_incomplete_extra_and_cross_draft_selections() {
        for choices in [
            json!(["left", "right"]),
            json!(["left", "right", "right", "left"]),
        ] {
            let (left, right) = pair();
            assert!(matches!(
                change(choices, "left").merge.unwrap().apply(left, right, 9),
                Err(DraftError::Invalid)
            ));
        }
        let (left, mut right) = pair();
        right.draft_id = Uuid::new_v4();
        let plan = change(json!(["left", "right", "right"]), "left")
            .merge
            .unwrap();
        assert!(matches!(
            plan.apply(left, right, 9),
            Err(DraftError::Invalid)
        ));
    }
}
