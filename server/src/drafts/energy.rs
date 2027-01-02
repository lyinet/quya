use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum InstrumentDensity {
    Sparse,
    Medium,
    Dense,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ArrangementCue {
    Space,
    Pulse,
    Drive,
    Build,
    Lift,
    Drop,
    Layer,
    Thin,
}

/// Editable curve point. A draft can retain a plan independently of the last application.
#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EnergyPlan {
    #[schema(minimum = 1, maximum = 5)]
    level: u8,
    density: InstrumentDensity,
}

/// Frozen generation settings for one section, including the suggested transition.
#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SectionArrangement {
    #[schema(minimum = 1, maximum = 5)]
    level: u8,
    density: InstrumentDensity,
    cue: ArrangementCue,
}

impl EnergyPlan {
    pub(super) fn valid(&self) -> bool {
        (1..=5).contains(&self.level)
    }
}

impl SectionArrangement {
    pub(crate) fn valid(&self) -> bool {
        (1..=5).contains(&self.level)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{LyricSection, SaveDraft, release_section};
    use serde_json::{Value, json};

    #[test]
    fn energy_plan_and_applied_settings_round_trip_independently() {
        let original = json!({"kind":"verse","text":"Test","chords":["C"]});
        let parse = |v: &Value| serde_json::from_value::<LyricSection>(v.clone()).unwrap();
        assert_eq!(serde_json::to_value(parse(&original)).unwrap(), original);
        let mut plan = original.clone();
        plan["energy_plan"] = json!({"level":1,"density":"sparse"});
        let mut applied = plan.clone();
        applied["arrangement"] = json!({"level":5,"density":"dense","cue":"lift"});
        assert!(parse(&original) != parse(&plan));
        assert!(parse(&plan) != parse(&applied));
        assert!(parse(&applied).valid());
        assert_eq!(serde_json::to_value(parse(&applied)).unwrap(), applied);
        assert_eq!(
            serde_json::to_value(release_section(applied).unwrap()).unwrap(),
            json!({"kind":"verse","text":"Test"})
        );
    }

    #[test]
    fn energy_rejects_invalid_plans_and_generation_settings() {
        let accepts = |section: &Value| {
            serde_json::from_value::<SaveDraft>(json!({"revision":1, "sections":[section]}))
                .is_ok_and(|draft| draft.valid())
        };
        let mut section = json!({"kind":"verse","text":"Test"});
        for field in ["energy_plan", "arrangement"] {
            let mut valid = json!({"level":3,"density":"medium"});
            if field == "arrangement" {
                valid["cue"] = json!("pulse");
            }
            section[field] = valid.clone();
            assert!(accepts(&section));
            for (key, bad) in [
                ("level", json!(0)),
                ("level", json!(6)),
                ("level", json!(1.5)),
                ("level", json!("1")),
                ("density", json!("invalid")),
                ("cue", json!("unknown")),
                ("extra", json!(true)),
            ] {
                section[field] = valid.clone();
                section[field][key] = bad;
                assert!(!accepts(&section));
            }
            for bad in [Value::Null, json!({}), json!({"level":2})] {
                section[field] = bad;
                assert!(!accepts(&section));
            }
            section[field] = valid;
        }
    }
}
