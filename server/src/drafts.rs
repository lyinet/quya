//! A stable draft ID names one editable lyric version across request retries.
mod alignment;
mod chords;
mod comparison;
mod energy;
mod history;
mod melody;
mod reuse;
mod review;
pub use alignment::{AlignmentSettings, LyricAlignment};
pub use comparison::{ComparedVersion, ComparisonError, VersionComparison};
pub use energy::{EnergyPlan, SectionArrangement};
pub use history::{ChangeHead, DraftNode, DraftSnapshot};
pub use melody::MelodyNote;
pub(crate) use reuse::Genes;
pub use reuse::{DraftReuse, VersionReuse};
pub use review::{ReviewAction, ReviewChange, ReviewCounts, SectionReview, SectionThread};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, Row, types::Json};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    domain::{NewVersion, SongVersion},
    producers::Direction,
    repository::{Page, Workspace},
};

#[derive(Clone, Copy, Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SectionKind {
    Intro,
    Verse,
    PreChorus,
    Chorus,
    Bridge,
    Outro,
}

#[derive(Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct LyricSection {
    pub kind: SectionKind,
    #[schema(min_length = 1, max_length = 4000)]
    pub text: String,
    /// Ordered chord symbols, omitted for a section without accompaniment. 段落和弦进行。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schema(max_items = 64)]
    pub chords: Vec<String>,
    /// Energy curve preview. 能量曲线预览。能量曲線預覽。
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = EnergyPlan, required = false)]
    pub energy_plan: Option<EnergyPlan>,
    /// Applied generation settings. 已应用的生成参数。已套用的產生參數。
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = SectionArrangement, required = false)]
    pub arrangement: Option<SectionArrangement>,
}

impl LyricSection {
    pub(crate) fn valid(&self) -> bool {
        valid_text(&self.text, 4000)
            && chords::valid(&self.chords)
            && self.energy_plan.as_ref().is_none_or(EnergyPlan::valid)
            && self
                .arrangement
                .as_ref()
                .is_none_or(SectionArrangement::valid)
    }
}

/// Ordered section texts for A → B. 按原顺序返回两个版本的歌词正文。
#[derive(Serialize, ToSchema)]
pub struct LyricPair {
    a: Vec<String>,
    b: Vec<String>,
}

pub(crate) fn section_texts(sections: Option<Json<Vec<Value>>>) -> Vec<String> {
    sections
        .into_iter()
        .flat_map(|items| items.0)
        .filter_map(|section| section["text"].as_str().map(str::to_owned))
        .collect()
}

/// Saved lyrics and musical fields of the selected release only. 正式版的已存歌词与音乐字段。
#[derive(Serialize, ToSchema)]
pub struct ReleaseSheet {
    song_title: String,
    version_id: Uuid,
    version_number: i32,
    is_release: bool,
    sections: Vec<LyricSection>,
    genes: Genes,
    #[schema(required = true, minimum = 1, maximum = 5)]
    rating: Option<i16>,
    blind_wins: i64,
    blind_total: i64,
}

// Stored sections can carry annotations. Export the lyrics without exposing those
// fields or relaxing the strict LyricSection schema for draft writes.
fn release_section(section: Value) -> Option<LyricSection> {
    let text = section["text"].as_str()?;
    if !valid_text(text, 4000) {
        return None;
    }
    Some(LyricSection {
        kind: serde_json::from_value(section["kind"].clone()).ok()?,
        text: text.to_owned(),
        chords: Vec::new(),
        energy_plan: None,
        arrangement: None,
    })
}

/// Choose a project by ID or give a new name. Choose a song inside it or supply a new title.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DraftStart {
    session_id: Uuid,
    direction: Direction,
    reuse: Option<DraftReuse>,
    project_id: Option<Uuid>,
    #[schema(min_length = 1, max_length = 120)]
    project_name: Option<String>,
    song_id: Option<Uuid>,
    #[schema(min_length = 1, max_length = 120)]
    song_title: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveDraft {
    /// Use zero with start for creation. On edit send the last returned revision and omit start.
    #[schema(minimum = 0)]
    revision: i32,
    start: Option<DraftStart>,
    #[schema(min_items = 1, max_items = 32)]
    sections: Vec<LyricSection>,
    /// Previous one-based positions after a structural edit. New sections have no origin.
    #[serde(default, deserialize_with = "present")]
    #[schema(max_items = 32, required = false)]
    section_origins: Option<Vec<Option<usize>>>,
    /// Ordered monophonic track. Omit to preserve, send [] to clear. 单声部旋律轨道。
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Vec<MelodyNote>, required = false, max_items = 512)]
    melody: Option<Vec<MelodyNote>>,
    /// Omit to retain the meter, send null to clear. Counts are computed on save. 小节对齐设置。
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<AlignmentSettings>, required = false)]
    alignment: Option<Option<AlignmentSettings>>,
}

// Distinguish an omitted field from explicit null, allowed only for nullable T.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

/// Restore lyrics into a new child version without changing either source version.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RestoreLyrics {
    pub parent_version_id: Uuid,
    #[serde(default)]
    #[schema(max_length = 2000)]
    pub change_summary: String,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct Draft {
    id: Uuid,
    revision: i32,
    head_revision: i32,
    project_id: Uuid,
    project_name: String,
    song_id: Uuid,
    song_title: String,
    version_id: Uuid,
    generation_id: Option<Uuid>,
    version_number: i32,
    session_id: Uuid,
    #[sqlx(json)]
    direction: Direction,
    #[sqlx(json(nullable))]
    reuse: Option<DraftReuse>,
    #[sqlx(json)]
    sections: Vec<LyricSection>,
    #[sqlx(json(nullable))]
    #[serde(skip_serializing_if = "Option::is_none")]
    review_counts: Option<ReviewCounts>,
    #[sqlx(json)]
    #[schema(max_items = 512)]
    melody: Vec<MelodyNote>,
    #[sqlx(json(nullable))]
    alignment: Option<LyricAlignment>,
}

#[derive(FromRow, Serialize, ToSchema)]
pub struct DraftSummary {
    id: Uuid,
    project_name: String,
    song_title: String,
    version_number: i32,
}

#[derive(Debug, thiserror::Error)]
pub enum DraftError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("Invalid draft")]
    Invalid,
    #[error("The draft, direction or source has changed")]
    Changed,
    #[error("The selected version has no saved lyrics")]
    NoLyrics,
}

fn valid_text(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && !text.contains('\0') && text.chars().count() <= max
}

impl DraftStart {
    fn valid(&self) -> bool {
        let valid_target = |id: Option<Uuid>, name: Option<&str>| match (id, name) {
            (Some(_), None) => true,
            (None, Some(name)) => valid_text(name.trim(), 120),
            _ => false,
        };
        valid_target(self.project_id, self.project_name.as_deref())
            && valid_target(self.song_id, self.song_title.as_deref())
            && (self.song_id.is_none() || self.project_id.is_some())
    }

    fn matches(&self, draft: &Draft) -> bool {
        self.session_id == draft.session_id
            && self.direction == draft.direction
            && self.reuse == draft.reuse
            && (self.project_id == Some(draft.project_id)
                || self.project_name.as_deref().map(str::trim) == Some(draft.project_name.as_str()))
            && (self.song_id == Some(draft.song_id)
                || self.song_title.as_deref().map(str::trim) == Some(draft.song_title.as_str()))
    }
}

impl SaveDraft {
    fn valid(&self) -> bool {
        self.revision >= 0
            && (self.revision == 0) == self.start.is_some()
            && self.start.as_ref().is_none_or(DraftStart::valid)
            && (1..=32).contains(&self.sections.len())
            && self.sections.iter().all(LyricSection::valid)
            && self.section_origins.as_ref().is_none_or(|origins| {
                self.revision > 0
                    && origins.len() == self.sections.len()
                    && origins.iter().enumerate().all(|(i, n)| {
                        n.is_none_or(|v| (1..=32).contains(&v) && !origins[..i].contains(&Some(v)))
                    })
            })
            && self.melody.as_deref().is_none_or(melody::valid)
            && self
                .alignment
                .flatten()
                .is_none_or(AlignmentSettings::valid)
    }
}

const DETAIL: &str =
    "SELECT l.draft_id AS id, l.revision, l.head_revision, p.id AS project_id, p.name AS project_name,
            s.id AS song_id, s.title AS song_title, v.id AS version_id, v.version_number,
            (SELECT j.id FROM generation_jobs j WHERE j.source_draft_id = l.draft_id
             AND j.user_id = s.user_id AND j.source_revision = l.revision
             ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS generation_id,
            (v.params->>'session_id')::uuid AS session_id, v.params->'direction' AS direction,
            v.params->'reuse' AS reuse, l.sections, l.melody, l.alignment,
            (SELECT counts FROM draft_section_reviews WHERE draft_id = l.draft_id) AS review_counts
     FROM lyrics l JOIN song_versions v ON v.id = l.version_id
     JOIN active_songs s ON s.id = v.song_id JOIN projects p ON p.id = s.project_id
     WHERE s.user_id = $1 AND l.draft_id = $2";

impl Workspace {
    /// Copy one owned version's lyric snapshot into a new manual child of the supplied parent.
    /// The source and parent remain immutable, and no generation job or credit hold is created.
    pub async fn restore_lyrics(
        &self,
        source_id: Uuid,
        input: RestoreLyrics,
    ) -> Result<SongVersion, DraftError> {
        if input.change_summary.chars().count() > 2000 {
            return Err(DraftError::Invalid);
        }
        let mut tx = self.db.begin().await?;
        let source = sqlx::query(
            "SELECT v.song_id, v.version_number
             FROM song_versions v JOIN active_songs s ON s.id = v.song_id
             WHERE s.user_id = $1 AND v.id = $2",
        )
        .bind(self.user_id)
        .bind(source_id)
        .fetch_one(&mut *tx)
        .await?;
        let song_id: Uuid = source.try_get("song_id")?;
        let source_number: i32 = source.try_get("version_number")?;
        let lyrics =
            sqlx::query("SELECT sections, forbidden_words FROM lyrics WHERE version_id = $1")
                .bind(source_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or(DraftError::NoLyrics)?;
        let parent = sqlx::query(
            "SELECT v.params, v.genes FROM song_versions v
             JOIN active_songs s ON s.id = v.song_id
             WHERE s.user_id = $1 AND v.id = $2 AND v.song_id = $3",
        )
        .bind(self.user_id)
        .bind(input.parent_version_id)
        .bind(song_id)
        .fetch_one(&mut *tx)
        .await?;
        let summary = if input.change_summary.is_empty() {
            format!("Restored lyrics from V{source_number}")
        } else {
            input.change_summary
        };
        let version = self
            .insert_version(
                &mut tx,
                song_id,
                &NewVersion {
                    parent_version_id: Some(input.parent_version_id),
                    change_summary: summary,
                    params: parent.try_get("params")?,
                    genes: parent.try_get("genes")?,
                },
            )
            .await?;
        sqlx::query(
            "INSERT INTO lyrics (version_id, sections, forbidden_words)
             VALUES ($1, $2, $3)",
        )
        .bind(version.id)
        .bind(lyrics.try_get::<Value, _>("sections")?)
        .bind(lyrics.try_get::<Vec<String>, _>("forbidden_words")?)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(version)
    }

    pub async fn lyric_pair(&self, a: Uuid, b: Uuid) -> sqlx::Result<LyricPair> {
        // Both versions must belong to the same owned song. A manual version may lack lyrics.
        let row = sqlx::query(
            "SELECT la.sections AS a, lb.sections AS b
             FROM active_songs s
             JOIN song_versions va ON va.song_id = s.id
             JOIN song_versions vb ON vb.song_id = s.id
             LEFT JOIN lyrics la ON la.version_id = va.id
             LEFT JOIN lyrics lb ON lb.version_id = vb.id
             WHERE s.user_id = $1 AND va.id = $2 AND vb.id = $3",
        )
        .bind(self.user_id)
        .bind(a)
        .bind(b)
        .fetch_one(&self.db)
        .await?;
        Ok(LyricPair {
            a: section_texts(row.try_get("a")?),
            b: section_texts(row.try_get("b")?),
        })
    }

    pub async fn release_sheet(&self, song_id: Uuid) -> sqlx::Result<ReleaseSheet> {
        // One snapshot, even when the release is switched or its parent draft is edited.
        let row = sqlx::query(
            "SELECT s.title AS song_title, v.id AS version_id, v.version_number, v.is_release,
                    l.sections, v.genes, v.params, v.satisfaction AS rating,
                    COALESCE(b.blind_wins, 0) AS blind_wins,
                    COALESCE(b.blind_total, 0) AS blind_total
             FROM active_songs s JOIN song_versions v ON v.song_id = s.id AND v.is_release
             LEFT JOIN lyrics l ON l.version_id = v.id
             LEFT JOIN blind_scores b ON b.user_id = s.user_id AND b.song_id = s.id
                AND b.version_id = v.id
             WHERE s.user_id = $1 AND s.id = $2",
        )
        .bind(self.user_id)
        .bind(song_id)
        .fetch_one(&self.db)
        .await?;
        let sections: Option<Json<Vec<Value>>> = row.try_get("sections")?;
        Ok(ReleaseSheet {
            song_title: row.try_get("song_title")?,
            version_id: row.try_get("version_id")?,
            version_number: row.try_get("version_number")?,
            is_release: row.try_get("is_release")?,
            sections: sections
                .into_iter()
                .flat_map(|items| items.0)
                .filter_map(release_section)
                .collect(),
            genes: Genes::extract(&row.try_get("genes")?, &row.try_get("params")?),
            rating: row.try_get("rating")?,
            blind_wins: row.try_get("blind_wins")?,
            blind_total: row.try_get("blind_total")?,
        })
    }

    pub async fn drafts(&self, page: Page) -> sqlx::Result<Vec<DraftSummary>> {
        sqlx::query_as(
            "SELECT l.draft_id AS id, p.name AS project_name, s.title AS song_title, v.version_number
             FROM active_songs s JOIN projects p ON p.id = s.project_id
             JOIN song_versions v ON v.song_id = s.id JOIN lyrics l ON l.version_id = v.id
             WHERE s.user_id = $1 AND l.draft_id IS NOT NULL
             ORDER BY l.updated_at DESC, l.draft_id DESC LIMIT $2 OFFSET $3",
        )
        .bind(self.user_id).bind(page.limit).bind(page.offset)
        .fetch_all(&self.db).await
    }

    pub async fn draft(&self, id: Uuid) -> sqlx::Result<Draft> {
        sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    async fn lock_draft(&self, db: &mut PgConnection, id: Uuid) -> sqlx::Result<Option<Draft>> {
        // A first PUT has no lyric row to lock yet. Serialize by draft ID before
        // checking for a retry, including when the project and song are both new.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(id.to_string())
            .execute(&mut *db)
            .await?;
        sqlx::query_as(&format!("{DETAIL} FOR UPDATE OF l"))
            .bind(self.user_id)
            .bind(id)
            .fetch_optional(db)
            .await
    }

    pub async fn save_draft(&self, id: Uuid, input: SaveDraft) -> Result<Draft, DraftError> {
        if !input.valid() {
            return Err(DraftError::Invalid);
        }
        let mut tx = self.db.begin().await?;
        let current = self.lock_draft(&mut tx, id).await?;
        let parent = current.as_ref().map(|draft| draft.head_revision);
        let alignment = input
            .alignment
            .unwrap_or_else(|| {
                current
                    .as_ref()
                    .and_then(|d| d.alignment.as_ref().map(|a| a.settings))
            })
            .map(|settings| settings.align(&input.sections));
        if let Some(draft) = current {
            let same_start = input.start.as_ref().is_none_or(|s| s.matches(&draft));
            if !same_start || input.revision > draft.revision {
                return Err(DraftError::Changed);
            }
            let melody = input.melody.as_ref().unwrap_or(&draft.melody);
            // Reordering identical choruses or replacing one with a copy can
            // change review ownership even if the serialized lyrics are equal.
            let structural = input
                .section_origins
                .as_ref()
                .is_some_and(|origins| origins.iter().enumerate().any(|(i, n)| *n != Some(i + 1)));
            if draft.sections == input.sections
                && draft.melody == *melody
                && draft.alignment == alignment
                && (!structural || input.revision < draft.revision)
            {
                tx.commit().await?;
                return Ok(draft);
            }
            if input.revision != draft.revision {
                return Err(DraftError::Changed);
            }
            review::remap(
                &mut tx,
                &draft,
                &input.sections,
                input.section_origins.as_deref(),
                false,
            )
            .await?;
            sqlx::query(
                "UPDATE lyrics SET sections = $2, melody = $3, alignment = $4, revision = revision + 1,
                         head_revision = revision + 1, updated_at = clock_timestamp() WHERE version_id = $1",
            )
            .bind(draft.version_id)
            .bind(Json(&input.sections))
            .bind(Json(melody))
            .bind(alignment.map(Json))
            .execute(&mut *tx)
            .await?;
        } else {
            let start = input.start.as_ref().ok_or(sqlx::Error::RowNotFound)?;
            let version = self.start_draft(&mut tx, start, &input.sections).await?;
            // A UUID already used by another owner behaves like an inaccessible
            // resource. The transaction also rolls back any new project and song.
            sqlx::query(
                "INSERT INTO lyrics (version_id, draft_id, sections, melody, alignment, updated_at)
                         VALUES ($1,$2,$3,$4,$5,clock_timestamp())
                         ON CONFLICT (draft_id) DO NOTHING RETURNING id",
            )
            .bind(version)
            .bind(id)
            .bind(Json(&input.sections))
            .bind(Json(input.melody.as_deref().unwrap_or_default()))
            .bind(alignment.map(Json))
            .fetch_one(&mut *tx)
            .await?;
        }
        history::record(&mut tx, id, parent, false, None).await?;
        let result = sqlx::query_as(DETAIL)
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    async fn start_draft(
        &self,
        conn: &mut PgConnection,
        start: &DraftStart,
        sections: &[LyricSection],
    ) -> Result<Uuid, DraftError> {
        let mut params = json!({"session_id":start.session_id, "direction":start.direction});
        let parent_version_id = if let Some(reuse) = &start.reuse {
            let (direction, song, parent) = reuse
                .resolve(conn, self.user_id, start.session_id, sections)
                .await?;
            if direction != start.direction {
                return Err(DraftError::Changed);
            }
            params["reuse"] = json!(reuse);
            (start.song_id == Some(song)).then_some(parent)
        } else {
            // Hold the session until the immutable six-field snapshot is attached.
            let cards = sqlx::query_scalar::<_, Option<Json<Vec<Direction>>>>(
                "SELECT directions FROM producer_sessions WHERE user_id = $1 AND id = $2 FOR SHARE",
            )
            .bind(self.user_id)
            .bind(start.session_id)
            .fetch_one(&mut *conn)
            .await?;
            if !cards
                .into_iter()
                .flat_map(|cards| cards.0)
                .any(|card| card == start.direction)
            {
                return Err(DraftError::Changed);
            }
            None
        };
        let project = match start.project_id {
            Some(id) => id,
            None => {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO projects (user_id, name) VALUES ($1, $2) RETURNING id",
                )
                .bind(self.user_id)
                .bind(start.project_name.as_deref().map(str::trim))
                .fetch_one(&mut *conn)
                .await?
            }
        };
        let song = match start.song_id {
            Some(id) => {
                sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM active_songs WHERE user_id = $1 AND project_id = $2 AND id = $3",
                )
                .bind(self.user_id)
                .bind(project)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?
            }
            None => {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO songs (user_id, project_id, title)
                 SELECT user_id, id, $3 FROM projects WHERE deleted_at IS NULL AND user_id = $1 AND id = $2 RETURNING id",
                )
                .bind(self.user_id)
                .bind(project)
                .bind(start.song_title.as_deref().map(str::trim))
                .fetch_one(&mut *conn)
                .await?
            }
        };
        let version = self
            .insert_version(
                conn,
                song,
                &NewVersion {
                    parent_version_id,
                    change_summary: start.direction.title.clone(),
                    genes: json!(Genes::extract(&serde_json::Value::Null, &params)),
                    params,
                },
            )
            .await?;
        Ok(version.id)
    }
}
