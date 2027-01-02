//! SQLx repositories. Missing and inaccessible resources both return RowNotFound.
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgConnection, PgPool, Result, Row};
use uuid::Uuid;

use crate::domain::{
    BlindResult, BlindScore, ChannelCapability, CreditAccount, CreditLedgerEntry, GenerationJob,
    Inspiration, JobEvent, Lyrics, MusicGene, NewVersion, Project, ProjectTemplate, Song,
    SongVersion, TemplateDetail, TemplateSong, TemplateVersion, VersionNode,
};

#[derive(Debug, thiserror::Error)]
pub enum TemplateError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("Template name already in use")]
    NameTaken,
}

#[derive(Clone, Copy)]
pub struct Page {
    pub(crate) limit: i64,
    pub(crate) offset: i64,
}

#[derive(Debug, Deserialize, Serialize)]
struct ProjectSnapshot {
    name: String,
    description: String,
    songs: Vec<SongSnapshot>,
}

#[derive(Debug, Deserialize, Serialize)]
struct SongSnapshot {
    title: String,
    versions: Vec<VersionSnapshot>,
}

#[derive(Debug, Deserialize, Serialize)]
struct VersionSnapshot {
    source_id: Uuid,
    parent_source_id: Option<Uuid>,
    version_number: i32,
    favorite: bool,
    #[serde(default)]
    milestone: bool,
    is_release: bool,
    tags: Vec<String>,
    change_summary: String,
    params: Value,
    genes: Value,
    model: Option<String>,
    satisfaction: Option<i16>,
    sections: Option<Value>,
    forbidden_words: Vec<String>,
}

impl ProjectSnapshot {
    fn preview(self) -> Vec<TemplateSong> {
        self.songs
            .into_iter()
            .map(|song| TemplateSong {
                title: song.title,
                versions: song
                    .versions
                    .into_iter()
                    .map(|version| TemplateVersion {
                        version_number: version.version_number,
                        sections: version
                            .sections
                            .as_ref()
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter_map(|section| {
                                serde_json::from_value(section["kind"].clone()).ok()
                            })
                            .collect(),
                    })
                    .collect(),
            })
            .collect()
    }
}

impl Page {
    pub fn new(limit: u32, offset: u32) -> Option<Self> {
        (1..=100).contains(&limit).then_some(Self {
            limit: limit.into(),
            offset: offset.into(),
        })
    }
}

/// Constructed with the authenticated user's ID, never an owner from a request body.
#[derive(Clone)]
pub struct Workspace {
    pub(crate) db: PgPool,
    pub(crate) user_id: Uuid,
}

impl Workspace {
    pub fn new(db: PgPool, user_id: Uuid) -> Self {
        Self { db, user_id }
    }

    pub async fn create_project(&self, name: &str, description: &str) -> Result<Project> {
        sqlx::query_as(
            "INSERT INTO projects (user_id, name, description) VALUES ($1, $2, $3) RETURNING *",
        )
        .bind(self.user_id)
        .bind(name)
        .bind(description)
        .fetch_one(&self.db)
        .await
    }

    pub async fn project(&self, id: Uuid) -> Result<Project> {
        sqlx::query_as(
            "SELECT * FROM projects_with_discussions WHERE deleted_at IS NULL AND user_id = $1 AND id = $2",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&self.db)
        .await
    }

    pub async fn project_stats(&self, project_id: Uuid) -> Result<crate::domain::ProjectStats> {
        sqlx::query_as(include_str!("project_stats.sql"))
            .bind(self.user_id)
            .bind(project_id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn projects(&self, page: Page) -> Result<Vec<Project>> {
        sqlx::query_as(
            "SELECT * FROM projects_with_discussions WHERE deleted_at IS NULL AND user_id = $1
             ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3",
        )
        .bind(self.user_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn project_templates(&self, page: Page) -> Result<Vec<ProjectTemplate>> {
        sqlx::query_as(
            "SELECT id, user_id, name, description, song_count, version_count, created_at, updated_at
             FROM project_templates WHERE user_id = $1
             ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3",
        )
        .bind(self.user_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn template_detail(&self, id: Uuid) -> Result<TemplateDetail> {
        let row = sqlx::query("SELECT * FROM project_templates WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        let snapshot: ProjectSnapshot = serde_json::from_value(row.try_get("snapshot")?)
            .map_err(|e| sqlx::Error::Decode(e.into()))?;
        Ok(TemplateDetail {
            template: ProjectTemplate::from_row(&row)?,
            songs: snapshot.preview(),
        })
    }

    // Serialize both name writers per owner. S68 already allowed duplicate names,
    // so existing snapshots must remain readable and individually renameable.
    async fn check_template_name(
        &self,
        conn: &mut PgConnection,
        name: &str,
        editing: Option<Uuid>,
    ) -> Result<(), TemplateError> {
        sqlx::query("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE")
            .bind(self.user_id)
            .fetch_one(&mut *conn)
            .await?;
        if let Some(id) = editing {
            sqlx::query(
                "SELECT id FROM project_templates WHERE user_id = $1 AND id = $2 FOR UPDATE",
            )
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
        }
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM project_templates
             WHERE user_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3)",
        )
        .bind(self.user_id)
        .bind(name)
        .bind(editing)
        .fetch_one(conn)
        .await?;
        if taken {
            return Err(TemplateError::NameTaken);
        }
        Ok(())
    }

    pub async fn rename_project_template(
        &self,
        id: Uuid,
        name: &str,
    ) -> Result<ProjectTemplate, TemplateError> {
        let mut tx = self.db.begin().await?;
        self.check_template_name(&mut tx, name, Some(id)).await?;
        let template = sqlx::query_as(
            "UPDATE project_templates SET name = $3, updated_at = now()
             WHERE user_id = $1 AND id = $2 RETURNING *",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(name)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(template)
    }

    pub async fn delete_project_template(&self, id: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM project_templates WHERE user_id = $1 AND id = $2 RETURNING id")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        Ok(())
    }

    pub async fn save_project_template(
        &self,
        project_id: Uuid,
        name: &str,
    ) -> Result<ProjectTemplate, TemplateError> {
        let mut tx = self.db.begin().await?;
        let snapshot = self.snapshot_project(&mut tx, project_id).await?;
        self.check_template_name(&mut tx, name, None).await?;
        let song_count = i32::try_from(snapshot.songs.len()).unwrap_or(i32::MAX);
        let version_count = i32::try_from(
            snapshot
                .songs
                .iter()
                .map(|song| song.versions.len())
                .sum::<usize>(),
        )
        .unwrap_or(i32::MAX);
        let snapshot_json =
            serde_json::to_value(&snapshot).expect("project snapshot is serializable");
        let template = sqlx::query_as(
            "INSERT INTO project_templates
                (user_id, name, description, snapshot, song_count, version_count)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        )
        .bind(self.user_id)
        .bind(name)
        .bind(&snapshot.description)
        .bind(snapshot_json)
        .bind(song_count)
        .bind(version_count)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(template)
    }

    pub async fn clone_project(
        &self,
        project_id: Uuid,
        name: &str,
        description: &str,
    ) -> Result<Project> {
        let mut tx = self.db.begin().await?;
        let snapshot = self.snapshot_project(&mut tx, project_id).await?;
        let project = self
            .insert_project_snapshot(&mut tx, &snapshot, name, description)
            .await?;
        tx.commit().await?;
        Ok(project)
    }

    pub async fn create_project_from_template(
        &self,
        template_id: Uuid,
        name: &str,
        description: &str,
    ) -> Result<Project> {
        let mut tx = self.db.begin().await?;
        let snapshot: Value = sqlx::query_scalar(
            "SELECT snapshot FROM project_templates WHERE user_id = $1 AND id = $2",
        )
        .bind(self.user_id)
        .bind(template_id)
        .fetch_one(&mut *tx)
        .await?;
        let snapshot = serde_json::from_value::<ProjectSnapshot>(snapshot)
            .map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
        let project = self
            .insert_project_snapshot(&mut tx, &snapshot, name, description)
            .await?;
        tx.commit().await?;
        Ok(project)
    }

    async fn snapshot_project(
        &self,
        conn: &mut PgConnection,
        project_id: Uuid,
    ) -> Result<ProjectSnapshot> {
        let project =
            sqlx::query("SELECT name, description FROM projects WHERE deleted_at IS NULL AND user_id = $1 AND id = $2")
                .bind(self.user_id)
                .bind(project_id)
                .fetch_one(&mut *conn)
                .await?;
        let songs = sqlx::query(
            "SELECT id, title FROM active_songs
             WHERE user_id = $1 AND project_id = $2 ORDER BY created_at, id",
        )
        .bind(self.user_id)
        .bind(project_id)
        .fetch_all(&mut *conn)
        .await?;
        let mut song_snapshots = Vec::with_capacity(songs.len());
        for song in songs {
            let song_id: Uuid = song.try_get("id")?;
            let versions = sqlx::query(
                "SELECT v.id AS source_id, v.parent_version_id AS parent_source_id,
                        v.version_number, v.favorite, v.is_release, v.tags, v.milestone,
                        v.change_summary, v.params, v.genes, v.model, v.satisfaction,
                        l.sections, l.forbidden_words
                 FROM song_versions v
                 LEFT JOIN lyrics l ON l.version_id = v.id
                 WHERE v.song_id = $1 ORDER BY v.version_number, v.id",
            )
            .bind(song_id)
            .fetch_all(&mut *conn)
            .await?;
            let mut version_snapshots = Vec::with_capacity(versions.len());
            for version in versions {
                version_snapshots.push(VersionSnapshot {
                    source_id: version.try_get("source_id")?,
                    parent_source_id: version.try_get("parent_source_id")?,
                    version_number: version.try_get("version_number")?,
                    favorite: version.try_get("favorite")?,
                    milestone: version.try_get("milestone")?,
                    is_release: version.try_get("is_release")?,
                    tags: version.try_get("tags")?,
                    change_summary: version.try_get("change_summary")?,
                    params: version.try_get("params")?,
                    genes: version.try_get("genes")?,
                    model: version.try_get("model")?,
                    satisfaction: version.try_get("satisfaction")?,
                    sections: version.try_get("sections")?,
                    forbidden_words: version
                        .try_get::<Option<Vec<String>>, _>("forbidden_words")?
                        .unwrap_or_default(),
                });
            }
            song_snapshots.push(SongSnapshot {
                title: song.try_get("title")?,
                versions: version_snapshots,
            });
        }
        Ok(ProjectSnapshot {
            name: project.try_get("name")?,
            description: project.try_get("description")?,
            songs: song_snapshots,
        })
    }

    async fn insert_project_snapshot(
        &self,
        conn: &mut PgConnection,
        snapshot: &ProjectSnapshot,
        name: &str,
        description: &str,
    ) -> Result<Project> {
        let project: Project = sqlx::query_as(
            "INSERT INTO projects (user_id, name, description)
             VALUES ($1, $2, $3) RETURNING *",
        )
        .bind(self.user_id)
        .bind(name)
        .bind(description)
        .fetch_one(&mut *conn)
        .await?;

        for song_snapshot in &snapshot.songs {
            let song_id: Uuid = sqlx::query_scalar(
                "INSERT INTO songs (user_id, project_id, title)
                 VALUES ($1, $2, $3) RETURNING id",
            )
            .bind(self.user_id)
            .bind(project.id)
            .bind(&song_snapshot.title)
            .fetch_one(&mut *conn)
            .await?;
            let mut versions = HashMap::with_capacity(song_snapshot.versions.len());
            for version in &song_snapshot.versions {
                let id: Uuid = sqlx::query_scalar(
                    "INSERT INTO song_versions
                        (song_id, version_number, change_summary, params, genes, model,
                         satisfaction, favorite, is_release, tags, milestone)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
                )
                .bind(song_id)
                .bind(version.version_number)
                .bind(&version.change_summary)
                .bind(&version.params)
                .bind(&version.genes)
                .bind(&version.model)
                .bind(version.satisfaction)
                .bind(version.favorite)
                .bind(version.is_release)
                .bind(&version.tags)
                .bind(version.milestone)
                .fetch_one(&mut *conn)
                .await?;
                versions.insert(version.source_id, id);
            }
            for version in &song_snapshot.versions {
                if let Some(parent) = version.parent_source_id {
                    let parent = versions.get(&parent).ok_or_else(|| {
                        sqlx::Error::Decode("project template parent is missing".into())
                    })?;
                    sqlx::query("UPDATE song_versions SET parent_version_id = $1 WHERE id = $2")
                        .bind(parent)
                        .bind(versions[&version.source_id])
                        .execute(&mut *conn)
                        .await?;
                }
                if let Some(sections) = &version.sections {
                    sqlx::query(
                        "INSERT INTO lyrics (version_id, sections, forbidden_words)
                         VALUES ($1, $2, $3)",
                    )
                    .bind(versions[&version.source_id])
                    .bind(sections)
                    .bind(&version.forbidden_words)
                    .execute(&mut *conn)
                    .await?;
                }
            }
        }
        Ok(project)
    }

    pub async fn create_song(&self, project_id: Uuid, title: &str) -> Result<Song> {
        sqlx::query_as(
            "INSERT INTO songs (user_id, project_id, title)
             SELECT user_id, id, $3 FROM projects WHERE deleted_at IS NULL AND user_id = $1 AND id = $2
             RETURNING *",
        )
        .bind(self.user_id)
        .bind(project_id)
        .bind(title)
        .fetch_one(&self.db)
        .await
    }

    pub async fn song(&self, id: Uuid) -> Result<Song> {
        sqlx::query_as("SELECT * FROM active_songs WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn songs(&self, project_id: Uuid, page: Page) -> Result<Vec<Song>> {
        self.project(project_id).await?;
        sqlx::query_as(
            "SELECT * FROM active_songs WHERE user_id = $1 AND project_id = $2
             ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4",
        )
        .bind(self.user_id)
        .bind(project_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn create_version(&self, song_id: Uuid, input: &NewVersion) -> Result<SongVersion> {
        let mut tx = self.db.begin().await?;
        let version = self.insert_version(&mut tx, song_id, input).await?;
        tx.commit().await?;
        Ok(version)
    }

    pub(crate) async fn insert_version(
        &self,
        conn: &mut sqlx::PgConnection,
        song_id: Uuid,
        input: &NewVersion,
    ) -> Result<SongVersion> {
        // Lock the song before reading MAX in a separate statement. Under READ COMMITTED
        // a waiting writer will then see the previous writer's committed version number.
        sqlx::query("UPDATE active_songs SET updated_at = clock_timestamp() WHERE user_id = $1 AND id = $2 RETURNING id")
            .bind(self.user_id)
            .bind(song_id)
            .fetch_one(&mut *conn)
            .await?;
        sqlx::query_as(
            "INSERT INTO song_versions
                (song_id, version_number, parent_version_id, change_summary, params, genes, created_at)
             SELECT $1, (SELECT COALESCE(MAX(version_number), 0) + 1 FROM song_versions WHERE song_id = $1),
                    $2, $3, $4, $5, clock_timestamp()
             WHERE $2::uuid IS NULL OR EXISTS
                (SELECT 1 FROM song_versions WHERE song_id = $1 AND id = $2)
             RETURNING *",
        )
        .bind(song_id)
        .bind(input.parent_version_id)
        .bind(&input.change_summary)
        .bind(&input.params)
        .bind(&input.genes)
        .fetch_one(&mut *conn)
        .await
    }

    pub async fn version(&self, id: Uuid) -> Result<SongVersion> {
        sqlx::query_as(
            "SELECT v.*, COALESCE(d.unresolved_count, 0) AS unresolved_count
             FROM song_versions v JOIN active_songs s ON s.id = v.song_id
             LEFT JOIN version_discussions d ON d.version_id = v.id
             WHERE s.user_id = $1 AND v.id = $2",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&self.db)
        .await
    }

    pub async fn versions(&self, song_id: Uuid, page: Page) -> Result<Vec<SongVersion>> {
        self.song(song_id).await?;
        sqlx::query_as(
            "SELECT v.*, COALESCE(d.unresolved_count, 0) AS unresolved_count
             FROM song_versions v JOIN active_songs s ON s.id = v.song_id
             LEFT JOIN version_discussions d ON d.version_id = v.id
             WHERE s.user_id = $1 AND s.id = $2
             ORDER BY v.version_number LIMIT $3 OFFSET $4",
        )
        .bind(self.user_id)
        .bind(song_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn version_tree(&self, song_id: Uuid, page: Page) -> Result<Vec<VersionNode>> {
        self.song(song_id).await?;
        // Only a linked job can establish generation mode. Manual params are user input.
        sqlx::query_as(
            "SELECT v.id, v.version_number, v.parent_version_id, v.created_at,
                    COALESCE(d.unresolved_count, 0) AS unresolved_count,
                    EXISTS (SELECT 1 FROM lyrics l WHERE l.version_id = v.id) AS has_lyrics,
                    v.favorite, v.milestone,
                    v.change_summary, v.tags, v.is_release, v.satisfaction AS rating,
                    COALESCE(b.blind_wins, 0) AS blind_wins,
                    COALESCE(b.blind_total, 0) AS blind_total,
                    EXISTS (SELECT 1 FROM lyrics l WHERE l.version_id = v.id
                            AND l.draft_id IS NOT NULL) AS is_draft,
                    j.status,
                    CASE WHEN j.id IS NOT NULL THEN
                        COALESCE(j.params->>'provider', 'mock') = 'mock' END AS mock
             FROM song_versions v JOIN active_songs s ON s.id = v.song_id
             LEFT JOIN version_discussions d ON d.version_id = v.id
             LEFT JOIN blind_scores b ON b.user_id = s.user_id AND b.song_id = s.id
                AND b.version_id = v.id
             LEFT JOIN active_generation_jobs j ON j.id = v.generation_job_id
                AND j.song_id = s.id AND j.user_id = s.user_id
             WHERE s.user_id = $1 AND s.id = $2
             ORDER BY v.version_number LIMIT $3 OFFSET $4",
        )
        .bind(self.user_id)
        .bind(song_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    // Keep lyrics out of the tree. Search only saved section text, never annotations or params.
    pub async fn search_versions(&self, song_id: Uuid, query: &str) -> Result<Vec<Uuid>> {
        self.song(song_id).await?;
        sqlx::query_scalar(
            "SELECT v.id FROM song_versions v JOIN active_songs s ON s.id = v.song_id
             LEFT JOIN lyrics l ON l.version_id = v.id
             WHERE s.user_id = $1 AND s.id = $2 AND (
                 strpos(lower('V' || v.version_number::text), lower($3)) > 0
                 OR strpos(lower(v.change_summary), lower($3)) > 0
                 OR EXISTS (
                     SELECT FROM jsonb_array_elements(l.sections) AS lyric(section)
                     WHERE jsonb_typeof(lyric.section->'text') = 'string'
                       AND strpos(lower(lyric.section->>'text'), lower($3)) > 0
                 )
             ) ORDER BY v.version_number",
        )
        .bind(self.user_id)
        .bind(song_id)
        .bind(query)
        .fetch_all(&self.db)
        .await
    }

    pub async fn record_blind_result(
        &self,
        round_id: Uuid,
        winner: Uuid,
        loser: Uuid,
    ) -> Result<Vec<BlindScore>> {
        let mut tx = self.db.begin().await?;
        sqlx::query(
            "INSERT INTO blind_results (user_id, round_id, song_id, winner_id, loser_id)
             SELECT s.user_id, $2, s.id, w.id, l.id FROM active_songs s
             JOIN song_versions w ON w.song_id = s.id AND w.id = $3
             JOIN song_versions l ON l.song_id = s.id AND l.id = $4
             WHERE s.user_id = $1 AND w.id <> l.id
               AND w.audio_url IS NOT NULL AND w.generation_job_id IS NOT NULL
               AND l.audio_url IS NOT NULL AND l.generation_job_id IS NOT NULL
             ON CONFLICT (user_id, round_id) DO NOTHING",
        )
        .bind(self.user_id)
        .bind(round_id)
        .bind(winner)
        .bind(loser)
        .execute(&mut *tx)
        .await?;

        // A retry must match the original pair and outcome. Return authoritative
        // counts even if the client missed the first response and reloaded.
        let scores = sqlx::query_as::<_, BlindScore>(
            "SELECT b.version_id, b.blind_wins, b.blind_total
             FROM blind_results r JOIN blind_scores b
               ON b.user_id = r.user_id AND b.song_id = r.song_id
             WHERE r.user_id = $1 AND r.round_id = $2 AND r.winner_id = $3 AND r.loser_id = $4
               AND b.version_id IN ($3, $4)",
        )
        .bind(self.user_id)
        .bind(round_id)
        .bind(winner)
        .bind(loser)
        .fetch_all(&mut *tx)
        .await?;
        if scores.len() != 2 {
            return Err(sqlx::Error::RowNotFound);
        }
        tx.commit().await?;
        Ok(scores)
    }

    pub async fn recent_blind_results(&self) -> Result<Vec<BlindResult>> {
        sqlx::query_as(
            "SELECT r.round_id, r.song_id, s.title AS song_title, r.winner_id, r.loser_id,
                    w.version_number AS winner_number, l.version_number AS loser_number, r.played_at
             FROM blind_results r
             JOIN active_songs s ON s.id = r.song_id AND s.user_id = r.user_id
             JOIN song_versions w ON w.song_id = s.id AND w.id = r.winner_id
             JOIN song_versions l ON l.song_id = s.id AND l.id = r.loser_id
             WHERE r.user_id = $1 ORDER BY r.played_at DESC, r.round_id DESC LIMIT 20",
        )
        .bind(self.user_id)
        .fetch_all(&self.db)
        .await
    }

    pub async fn clear_blind_results(&self) -> Result<()> {
        sqlx::query("DELETE FROM blind_results WHERE user_id = $1 AND song_id IN (SELECT id FROM active_songs WHERE user_id = $1)")
            .bind(self.user_id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    pub async fn set_version_favorite(&self, id: Uuid, favorite: bool) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE song_versions AS v SET favorite = $3 FROM active_songs s
             WHERE s.id = v.song_id AND s.user_id = $1 AND v.id = $2 RETURNING v.id",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(favorite)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }

    pub async fn set_version_milestone(&self, id: Uuid, milestone: bool) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE song_versions SET milestone = $3 WHERE id = $2 AND EXISTS
                (SELECT 1 FROM active_songs s WHERE s.id = song_versions.song_id AND s.user_id = $1)
             RETURNING id",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(milestone)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }

    pub async fn set_version_tags(&self, id: Uuid, tags: &[String]) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE song_versions AS v SET tags = $3 FROM active_songs s
             WHERE s.id = v.song_id AND s.user_id = $1 AND v.id = $2 RETURNING v.id",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(tags)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }

    pub async fn set_version_release(&self, id: Uuid, release: bool) -> Result<()> {
        let mut tx = self.db.begin().await?;
        // Serialize choices on the owned song. Read the old release in a separate
        // statement so a waiting writer sees the previous commit under READ COMMITTED.
        let song_id = sqlx::query_scalar::<_, Uuid>(
            "SELECT s.id FROM active_songs s JOIN song_versions v ON v.song_id = s.id
             WHERE s.user_id = $1 AND v.id = $2
             FOR NO KEY UPDATE OF s FOR KEY SHARE OF v",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if release {
            sqlx::query(
                "UPDATE song_versions SET is_release = FALSE
                 WHERE song_id = $1 AND id <> $2 AND is_release",
            )
            .bind(song_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        // Clearing an old choice must never unset a newer release.
        sqlx::query(
            "UPDATE song_versions SET is_release = $3
             WHERE song_id = $1 AND id = $2 AND is_release <> $3",
        )
        .bind(song_id)
        .bind(id)
        .bind(release)
        .execute(&mut *tx)
        .await?;
        tx.commit().await
    }

    pub async fn set_version_rating(&self, id: Uuid, rating: Option<i16>) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE song_versions AS v SET satisfaction = $3 FROM active_songs s
             WHERE s.id = v.song_id AND s.user_id = $1 AND v.id = $2 RETURNING v.id",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(rating)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }

    pub async fn create_lyrics(
        &self,
        version_id: Uuid,
        sections: &Value,
        forbidden_words: &[String],
    ) -> Result<Lyrics> {
        sqlx::query_as(
            "INSERT INTO lyrics (version_id, sections, forbidden_words)
             SELECT v.id, $3, $4 FROM song_versions v JOIN active_songs s ON s.id = v.song_id
             WHERE s.user_id = $1 AND v.id = $2 RETURNING *",
        )
        .bind(self.user_id)
        .bind(version_id)
        .bind(sections)
        .bind(forbidden_words)
        .fetch_one(&self.db)
        .await
    }

    pub async fn lyrics(&self, version_id: Uuid) -> Result<Lyrics> {
        sqlx::query_as(
            "SELECT l.* FROM lyrics l JOIN song_versions v ON l.version_id = v.id
             JOIN active_songs s ON s.id = v.song_id WHERE s.user_id = $1 AND v.id = $2",
        )
        .bind(self.user_id)
        .bind(version_id)
        .fetch_one(&self.db)
        .await
    }

    pub async fn create_music_gene(
        &self,
        song_id: Option<Uuid>,
        name: &str,
        genes: &Value,
    ) -> Result<MusicGene> {
        sqlx::query_as(
            "INSERT INTO music_genes (user_id, song_id, name, genes)
             SELECT $1, $2, $3, $4 WHERE $2::uuid IS NULL OR EXISTS
                 (SELECT 1 FROM active_songs WHERE user_id = $1 AND id = $2)
             RETURNING *",
        )
        .bind(self.user_id)
        .bind(song_id)
        .bind(name)
        .bind(genes)
        .fetch_one(&self.db)
        .await
    }

    pub async fn music_gene(&self, id: Uuid) -> Result<MusicGene> {
        sqlx::query_as("SELECT * FROM music_genes WHERE user_id = $1 AND id = $2 AND (song_id IS NULL OR song_id IN (SELECT id FROM active_songs WHERE user_id = $1))")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn create_inspiration(
        &self,
        kind: &str,
        content: &str,
        tags: &[String],
    ) -> Result<Inspiration> {
        sqlx::query_as(
            "INSERT INTO inspirations (user_id, kind, content, tags) VALUES ($1, $2, $3, $4)
             RETURNING *",
        )
        .bind(self.user_id)
        .bind(kind)
        .bind(content)
        .bind(tags)
        .fetch_one(&self.db)
        .await
    }

    pub async fn inspiration(&self, id: Uuid) -> Result<Inspiration> {
        sqlx::query_as("SELECT * FROM inspirations WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn inspirations(
        &self,
        kind: Option<&str>,
        tag: Option<&str>,
        query: Option<&str>,
        page: Page,
    ) -> Result<Vec<Inspiration>> {
        // Search each tag separately. Punctuation such as % and _ is literal.
        sqlx::query_as(
            "SELECT * FROM inspirations
             WHERE user_id = $1
               AND ($2::text IS NULL OR kind = $2)
               AND ($3::text IS NULL OR $3 = ANY(tags))
               AND ($4::text IS NULL OR strpos(lower(content), lower($4)) > 0
                   OR EXISTS (SELECT FROM unnest(tags) AS t(tag)
                              WHERE strpos(lower(tag), lower($4)) > 0))
             ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6",
        )
        .bind(self.user_id)
        .bind(kind)
        .bind(tag)
        .bind(query)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn update_inspiration(
        &self,
        id: Uuid,
        kind: Option<&str>,
        content: Option<&str>,
        tags: Option<&[String]>,
    ) -> Result<Inspiration> {
        sqlx::query_as(
            "UPDATE inspirations
             SET kind = COALESCE($3, kind), content = COALESCE($4, content),
                 tags = COALESCE($5, tags), updated_at = clock_timestamp()
             WHERE user_id = $1 AND id = $2 RETURNING *",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(kind)
        .bind(content)
        .bind(tags)
        .fetch_one(&self.db)
        .await
    }

    pub async fn delete_inspiration(&self, id: Uuid) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "DELETE FROM inspirations WHERE user_id = $1 AND id = $2 RETURNING id",
        )
        .bind(self.user_id)
        .bind(id)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }

    pub async fn credit_account(&self) -> Result<CreditAccount> {
        sqlx::query("INSERT INTO credit_accounts (user_id) VALUES ($1) ON CONFLICT DO NOTHING")
            .bind(self.user_id)
            .execute(&self.db)
            .await?;
        sqlx::query_as("SELECT * FROM credit_accounts WHERE user_id = $1")
            .bind(self.user_id)
            .fetch_one(&self.db)
            .await
    }

    // Mutations live in the credit service and commit the account and entry together.
    pub async fn credit_ledger(&self, page: Page) -> Result<Vec<CreditLedgerEntry>> {
        sqlx::query_as(
            "SELECT * FROM credit_ledger WHERE user_id = $1
             ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3",
        )
        .bind(self.user_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn create_job(
        &self,
        song_id: Option<Uuid>,
        kind: &str,
        params: &Value,
    ) -> Result<GenerationJob> {
        let mut tx = self.db.begin().await?;
        let priority = crate::generations::next_queue_priority(&mut tx).await?;
        let job = sqlx::query_as(
            "INSERT INTO generation_jobs (user_id, song_id, kind, params, queue_priority)
             SELECT $1, $2, $3, $4, $5 WHERE $2::uuid IS NULL OR EXISTS
                 (SELECT 1 FROM active_songs WHERE user_id = $1 AND id = $2)
             RETURNING *",
        )
        .bind(self.user_id)
        .bind(song_id)
        .bind(kind)
        .bind(params)
        .bind(priority)
        .fetch_one(&mut *tx)
        .await?;
        crate::generations::bump_queue_version(&mut tx).await?;
        tx.commit().await?;
        Ok(job)
    }

    pub async fn job(&self, id: Uuid) -> Result<GenerationJob> {
        sqlx::query_as("SELECT * FROM active_generation_jobs WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    /// Include the cursor row so readers can distinguish no change from deletion.
    pub async fn job_events(&self, id: Uuid, from: i64) -> Result<Vec<JobEvent>> {
        sqlx::query_as(
            "SELECT e.* FROM generation_job_events e
             JOIN active_generation_jobs j ON j.id = e.job_id
             WHERE j.user_id = $1 AND j.id = $2 AND e.sequence >= $3
             ORDER BY e.sequence",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(from)
        .fetch_all(&self.db)
        .await
    }
}

/// Global channel configuration is separate from user workspaces.
pub struct Channels(pub PgPool);

impl Channels {
    pub async fn add_capability(
        &self,
        channel_id: Uuid,
        model: &str,
        capability: &str,
        params: &Value,
    ) -> Result<ChannelCapability> {
        sqlx::query_as(
            "WITH ensure_model AS (
                INSERT INTO channel_models (channel_id, model) VALUES ($1, $2)
                ON CONFLICT (channel_id, model) DO NOTHING
             )
             INSERT INTO channel_capabilities (channel_id, model, capability, params)
             VALUES ($1, $2, $3, $4) RETURNING *",
        )
        .bind(channel_id)
        .bind(model)
        .bind(capability)
        .bind(params)
        .fetch_one(&self.0)
        .await
    }

    pub async fn capabilities(&self, channel_id: Uuid) -> Result<Vec<ChannelCapability>> {
        sqlx::query_as(
            "SELECT * FROM channel_capabilities WHERE channel_id = $1 ORDER BY model, capability",
        )
        .bind(channel_id)
        .fetch_all(&self.0)
        .await
    }
}

#[test]
fn template_preview_only_exposes_ordered_structure() {
    use serde_json::json;
    let mut version = json!({
        "source_id":Uuid::new_v4(), "version_number":1, "favorite":false, "is_release":false,
        "tags":[], "change_summary":"", "params":{}, "genes":{}, "forbidden_words":["hidden"],
        "sections":[{"kind":"verse","text":"synthetic","annotation":"note"},
                    {"kind":"chorus","text":"hook"},{"kind":"verse","text":"repeat"}]
    });
    let first = version.clone();
    version["milestone"] = json!(true);
    version["version_number"] = json!(3);
    version["sections"] = Value::Null;
    let snapshot: ProjectSnapshot = serde_json::from_value(json!({
        "name":"Demo", "description":"", "songs":[
            {"title":"Song", "versions":[first, version]}, {"title":"Empty","versions":[]}
        ]
    }))
    .unwrap();
    assert!(!snapshot.songs[0].versions[0].milestone);
    assert!(snapshot.songs[0].versions[1].milestone);
    assert_eq!(
        json!(snapshot.preview()),
        json!([
            {"title":"Song","versions":[{"version_number":1,"sections":["verse","chorus","verse"]},
                                        {"version_number":3,"sections":[]}]},
            {"title":"Empty","versions":[]}
        ])
    );
}
