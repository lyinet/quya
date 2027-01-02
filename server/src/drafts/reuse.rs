//! Only copy musical fields and explicitly selected lyrics. A manual version's
//! params are user input and cannot establish a session or a source reference.
mod fusion;

use fusion::FusionFields;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgConnection};
use utoipa::ToSchema;
use uuid::Uuid;

use super::{DETAIL, Draft, DraftError, LyricSection, SectionKind, valid_text};
use crate::{producers::Direction, repository::Workspace};

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct VersionRef {
    version_id: Uuid,
    #[schema(minimum = 1)]
    version_number: i32,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ChorusRef {
    source: VersionRef,
    #[schema(minimum = 1)]
    revision: i32,
    /// Zero-based position in the original lyrics, including non-chorus sections.
    #[schema(minimum = 0, maximum = 31)]
    section_index: usize,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DraftReuse {
    base_draft_id: Uuid,
    /// First gene source and same-song parent, including for fusion.
    genes: Option<VersionRef>,
    chorus: Option<ChorusRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fusion: Option<GeneFusion>,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GeneFusion {
    /// Second gene source, distinct from the first and in the same song.
    source: VersionRef,
    fields: FusionFields,
}

#[derive(Default, Serialize, ToSchema, PartialEq)]
pub struct Genes {
    #[serde(skip_serializing_if = "Option::is_none")]
    genre: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mood: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    instruments: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vocals: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    perspective: Option<String>,
}

// Older drafts and previews only have params.direction. Manual versions also
// use styles and array-valued moods. Ignore unknown or malformed fields.
impl Genes {
    pub(crate) fn extract(genes: &Value, params: &Value) -> Self {
        let sources = [genes, &params["direction"], params];
        let text = |names: &[&str]| {
            sources.iter().find_map(|source| {
                names.iter().find_map(|name| {
                    let value = &source[*name];
                    let text = if let Some(values) = value.as_array() {
                        values
                            .iter()
                            .map(|v| v.as_str().filter(|s| valid_text(s, 200)))
                            .collect::<Option<Vec<_>>>()?
                            .join(", ")
                    } else {
                        value.as_str()?.to_owned()
                    };
                    valid_text(&text, 200).then_some(text)
                })
            })
        };
        let instruments = sources.iter().find_map(|source| {
            let items = source["instruments"].as_array()?;
            if !(1..=8).contains(&items.len()) {
                return None;
            }
            let mut seen = std::collections::HashSet::new();
            items
                .iter()
                .map(|v| {
                    let name = v.as_str()?;
                    (valid_text(name, 40) && seen.insert(name.trim())).then(|| name.to_owned())
                })
                .collect()
        });
        Self {
            genre: text(&["genre", "style", "styles"]),
            mood: text(&["mood"]),
            instruments,
            vocals: text(&["vocals"]),
            perspective: text(&["perspective"]),
        }
    }

    fn apply(self, base: Direction) -> Direction {
        Direction {
            title: base.title,
            genre: self.genre.unwrap_or(base.genre),
            mood: self.mood.unwrap_or(base.mood),
            instruments: self.instruments.unwrap_or(base.instruments),
            vocals: self.vocals.unwrap_or(base.vocals),
            perspective: self.perspective.unwrap_or(base.perspective),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct Chorus {
    section_index: usize,
    text: String,
}

#[derive(Serialize, ToSchema)]
pub struct VersionReuse {
    source: VersionRef,
    genes: Genes,
    /// Existing preview only. Never accept a playback URL from manual params.
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_url: Option<String>,
    revision: Option<i32>,
    choruses: Vec<Chorus>,
    #[serde(skip)]
    song_id: Uuid,
}

#[derive(FromRow)]
struct Snapshot {
    song_id: Uuid,
    version_number: i32,
    audio_job_id: Option<Uuid>,
    genes: Value,
    params: Value,
    revision: Option<i32>,
    sections: Option<Value>,
}

fn choruses(sections: Option<&Value>) -> Vec<Chorus> {
    sections
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(32)
        .enumerate()
        .filter_map(|(section_index, section)| {
            let text = section["text"].as_str()?;
            (section["kind"] == "chorus" && valid_text(text, 4000)).then(|| Chorus {
                section_index,
                text: text.to_owned(),
            })
        })
        .collect()
}

async fn read_source(conn: &mut PgConnection, user: Uuid, id: Uuid) -> sqlx::Result<VersionReuse> {
    // Pin editable lyrics through the first save. Manual versions may have no lyrics.
    let row: Snapshot = sqlx::query_as(
        "SELECT v.song_id, v.version_number, v.genes, v.params, l.revision, l.sections,
                CASE WHEN v.audio_url IS NOT NULL THEN v.generation_job_id END AS audio_job_id
         FROM song_versions v JOIN active_songs s ON s.id = v.song_id
         LEFT JOIN LATERAL (
            SELECT revision, sections FROM lyrics WHERE version_id = v.id FOR SHARE
         ) l ON true
         WHERE s.user_id = $1 AND v.id = $2",
    )
    .bind(user)
    .bind(id)
    .fetch_one(conn)
    .await?;
    Ok(VersionReuse {
        source: VersionRef {
            version_id: id,
            version_number: row.version_number,
        },
        song_id: row.song_id,
        genes: Genes::extract(&row.genes, &row.params),
        audio_url: row.audio_job_id.map(crate::generations::audio_url),
        revision: row.revision,
        choruses: choruses(row.sections.as_ref()),
    })
}

impl Workspace {
    pub async fn version_reuse(&self, id: Uuid) -> sqlx::Result<VersionReuse> {
        let mut conn = self.db.acquire().await?;
        read_source(&mut conn, self.user_id, id).await
    }
}

impl DraftReuse {
    // The open draft supplies the trusted session, title and missing fields.
    // Do not look up a potentially replaced set of Banju cards.
    pub(super) async fn resolve(
        &self,
        conn: &mut PgConnection,
        user: Uuid,
        session: Uuid,
        sections: &[LyricSection],
    ) -> Result<(Direction, Uuid, Uuid), DraftError> {
        let primary = self
            .genes
            .as_ref()
            .or_else(|| self.chorus.as_ref().map(|c| &c.source))
            .ok_or(DraftError::Invalid)?;
        let base: Draft = sqlx::query_as(DETAIL)
            .bind(user)
            .bind(self.base_draft_id)
            .fetch_one(&mut *conn)
            .await?;
        let source = read_source(conn, user, primary.version_id).await?;
        if base.song_id != source.song_id || base.session_id != session || source.source != *primary
        {
            return Err(DraftError::Invalid);
        }
        if let Some(fusion) = &self.fusion {
            if self.genes.is_none()
                || self.chorus.is_some()
                || fusion.source.version_id == primary.version_id
            {
                return Err(DraftError::Invalid);
            }
            let second = read_source(conn, user, fusion.source.version_id).await?;
            if second.song_id != base.song_id || second.source != fusion.source {
                return Err(DraftError::Invalid);
            }
            let direction = fusion
                .fields
                .apply(source.genes, second.genes, base.direction)?;
            return Ok((direction, base.song_id, primary.version_id));
        }
        if let Some(reference) = &self.chorus {
            let other;
            let lyrics = if reference.source.version_id == primary.version_id {
                &source
            } else {
                other = read_source(conn, user, reference.source.version_id).await?;
                &other
            };
            reference.validate(base.song_id, lyrics, sections)?;
        }
        let direction = if self.genes.is_some() {
            if source.genes == Genes::default() {
                return Err(DraftError::Invalid);
            }
            source.genes.apply(base.direction)
        } else {
            base.direction
        };
        Ok((direction, base.song_id, primary.version_id))
    }
}

impl ChorusRef {
    fn validate(
        &self,
        song: Uuid,
        lyrics: &VersionReuse,
        sections: &[LyricSection],
    ) -> Result<(), DraftError> {
        if lyrics.song_id != song || lyrics.source != self.source || self.revision < 1 {
            return Err(DraftError::Invalid);
        }
        // A version without lyrics never had a selectable revision.
        let revision = lyrics.revision.ok_or(DraftError::Invalid)?;
        if revision != self.revision {
            return Err(DraftError::Changed);
        }
        let original = lyrics
            .choruses
            .iter()
            .find(|c| c.section_index == self.section_index)
            .ok_or(DraftError::Invalid)?;
        if !sections
            .iter()
            .any(|s| s.kind == SectionKind::Chorus && s.text == original.text)
        {
            return Err(DraftError::Invalid);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn manual_genes_are_bounded_and_fall_back_field_by_field() {
        let genes = json!({
            "style":"folk", "mood":["still","warm"], "instruments":["flute"," flute "],
            "perspective":"  ", "vocals":false, "title":"ignore"
        });
        let params = json!({
            "direction":{"genre":"pop","instruments":["钢琴"],"mood":"bright","vocals":"duet"},
            "perspective":"we"
        });
        let output = Genes::extract(&genes, &params);
        assert_eq!(output.genre.as_deref(), Some("folk"));
        assert_eq!(output.mood.as_deref(), Some("still, warm"));
        assert_eq!(output.instruments.unwrap(), ["钢琴"]);
        assert_eq!(output.vocals.as_deref(), Some("duet"));
        assert_eq!(output.perspective.as_deref(), Some("we"));
        for invalid in [
            json!({"instruments":[],"style":[],"mood":[null]}),
            json!({"instruments":["x"," x"],"mood":"\0","vocals":"  "}),
            json!({"instruments":["a","b","c","d","e","f","g","h","i"]}),
            json!({"genre":"🎶".repeat(201),"instruments":["a".repeat(41)]}),
        ] {
            assert!(Genes::extract(&invalid, &Value::Null) == Genes::default());
        }
    }

    #[test]
    fn only_selected_fields_replace_the_base_direction() {
        let base = Direction {
            title: "Toy".into(),
            genre: "pop".into(),
            mood: "sunny".into(),
            instruments: vec!["bells".into()],
            vocals: "solo".into(),
            perspective: "we".into(),
        };
        let fields = json!({"title":"ignored","mood":"calm","instruments":["笛子","piano"]});
        let merged = Genes::extract(&fields, &Value::Null).apply(base);
        assert_eq!(merged.title, "Toy");
        assert_eq!(merged.genre, "pop");
        assert_eq!(merged.mood, "calm");
        assert_eq!(merged.instruments, ["笛子", "piano"]);
        assert_eq!(merged.vocals, "solo");
        assert_eq!(merged.perspective, "we");
    }

    #[test]
    fn chorus_validation_distinguishes_missing_lyrics_from_stale_revisions() {
        let song = Uuid::default();
        let source = || VersionRef {
            version_id: Uuid::default(),
            version_number: 2,
        };
        let mut reference = ChorusRef {
            source: source(),
            revision: 1,
            section_index: 0,
        };
        let mut version = VersionReuse {
            source: source(),
            genes: Genes::default(),
            audio_url: None,
            revision: None,
            choruses: vec![],
            song_id: song,
        };
        let mut sections = [LyricSection {
            kind: SectionKind::Chorus,
            text: "  乙\n\nA  ".into(),
            chords: Vec::new(),
            energy_plan: None,
            arrangement: None,
        }];
        assert!(matches!(
            reference.validate(song, &version, &sections),
            Err(DraftError::Invalid)
        ));
        version.revision = Some(2);
        assert!(matches!(
            reference.validate(song, &version, &sections),
            Err(DraftError::Changed)
        ));
        version.choruses.push(Chorus {
            section_index: 0,
            text: sections[0].text.clone(),
        });
        reference.revision = 2;
        assert!(reference.validate(song, &version, &sections).is_ok());
        sections[0].text = "乙\n\nA".into();
        assert!(matches!(
            reference.validate(song, &version, &sections),
            Err(DraftError::Invalid)
        ));
    }

    #[test]
    fn only_exact_choruses_keep_their_original_positions_and_text() {
        assert!(choruses(None).is_empty());
        let lyrics = json!([
            {"kind":"chorus","text":"  A\n\n乙  "},
            {"kind":"pre_chorus","text":"skip"},
            {"kind":"chorus","text":"　 "},
            {"kind":"verse","text":"skip"},
            {"kind":"chorus","text":"🎶"},
            {"kind":"chorus","text":null},
            {"kind":"chorus","text":"x".repeat(4001)}
        ]);
        let found = choruses(Some(&lyrics));
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].section_index, 0);
        assert_eq!(found[0].text, "  A\n\n乙  ");
        assert_eq!(found[1].section_index, 4);
        assert_eq!(found[1].text, "🎶");
    }
}
