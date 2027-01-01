//! SQLx repositories. Missing and inaccessible resources both return RowNotFound.
use serde_json::Value;
use sqlx::{PgPool, Result};
use uuid::Uuid;

use crate::domain::{
    BlindResult, BlindScore, ChannelCapability, CreditAccount, CreditLedgerEntry, GenerationJob,
    Inspiration, JobEvent, Lyrics, MusicGene, NewVersion, Project, Song, SongVersion, VersionNode,
};

#[derive(Clone, Copy)]
pub struct Page {
    pub(crate) limit: i64,
    pub(crate) offset: i64,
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
        sqlx::query_as("SELECT * FROM projects WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn projects(&self, page: Page) -> Result<Vec<Project>> {
        sqlx::query_as(
            "SELECT * FROM projects WHERE user_id = $1
             ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3",
        )
        .bind(self.user_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.db)
        .await
    }

    pub async fn create_song(&self, project_id: Uuid, title: &str) -> Result<Song> {
        sqlx::query_as(
            "INSERT INTO songs (user_id, project_id, title)
             SELECT user_id, id, $3 FROM projects WHERE user_id = $1 AND id = $2
             RETURNING *",
        )
        .bind(self.user_id)
        .bind(project_id)
        .bind(title)
        .fetch_one(&self.db)
        .await
    }

    pub async fn song(&self, id: Uuid) -> Result<Song> {
        sqlx::query_as("SELECT * FROM songs WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    pub async fn songs(&self, project_id: Uuid, page: Page) -> Result<Vec<Song>> {
        self.project(project_id).await?;
        sqlx::query_as(
            "SELECT * FROM songs WHERE user_id = $1 AND project_id = $2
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
        sqlx::query("UPDATE songs SET updated_at = clock_timestamp() WHERE user_id = $1 AND id = $2 RETURNING id")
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
            "SELECT v.* FROM song_versions v JOIN songs s ON s.id = v.song_id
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
            "SELECT v.* FROM song_versions v JOIN songs s ON s.id = v.song_id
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
            "SELECT v.id, v.version_number, v.parent_version_id, v.created_at, v.favorite,
                    v.change_summary, v.tags, v.is_release, v.satisfaction AS rating,
                    COALESCE(b.blind_wins, 0) AS blind_wins,
                    COALESCE(b.blind_total, 0) AS blind_total,
                    EXISTS (SELECT 1 FROM lyrics l WHERE l.version_id = v.id
                            AND l.draft_id IS NOT NULL) AS is_draft,
                    j.status,
                    CASE WHEN j.id IS NOT NULL THEN
                        COALESCE(j.params->>'provider', 'mock') = 'mock' END AS mock
             FROM song_versions v JOIN songs s ON s.id = v.song_id
             LEFT JOIN blind_scores b ON b.user_id = s.user_id AND b.song_id = s.id
                AND b.version_id = v.id
             LEFT JOIN generation_jobs j ON j.id = v.generation_job_id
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
            "SELECT v.id FROM song_versions v JOIN songs s ON s.id = v.song_id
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
             SELECT s.user_id, $2, s.id, w.id, l.id FROM songs s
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
             JOIN songs s ON s.id = r.song_id AND s.user_id = r.user_id
             JOIN song_versions w ON w.song_id = s.id AND w.id = r.winner_id
             JOIN song_versions l ON l.song_id = s.id AND l.id = r.loser_id
             WHERE r.user_id = $1 ORDER BY r.played_at DESC, r.round_id DESC LIMIT 20",
        )
        .bind(self.user_id)
        .fetch_all(&self.db)
        .await
    }

    pub async fn clear_blind_results(&self) -> Result<()> {
        sqlx::query("DELETE FROM blind_results WHERE user_id = $1")
            .bind(self.user_id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    pub async fn set_version_favorite(&self, id: Uuid, favorite: bool) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE song_versions AS v SET favorite = $3 FROM songs s
             WHERE s.id = v.song_id AND s.user_id = $1 AND v.id = $2 RETURNING v.id",
        )
        .bind(self.user_id)
        .bind(id)
        .bind(favorite)
        .fetch_one(&self.db)
        .await?;
        Ok(())
    }

    pub async fn set_version_tags(&self, id: Uuid, tags: &[String]) -> Result<()> {
        sqlx::query_scalar::<_, Uuid>(
            "UPDATE song_versions AS v SET tags = $3 FROM songs s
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
            "SELECT s.id FROM songs s JOIN song_versions v ON v.song_id = s.id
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
            "UPDATE song_versions AS v SET satisfaction = $3 FROM songs s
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
             SELECT v.id, $3, $4 FROM song_versions v JOIN songs s ON s.id = v.song_id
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
             JOIN songs s ON s.id = v.song_id WHERE s.user_id = $1 AND v.id = $2",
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
                 (SELECT 1 FROM songs WHERE user_id = $1 AND id = $2)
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
        sqlx::query_as("SELECT * FROM music_genes WHERE user_id = $1 AND id = $2")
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
                 (SELECT 1 FROM songs WHERE user_id = $1 AND id = $2)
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
        sqlx::query_as("SELECT * FROM generation_jobs WHERE user_id = $1 AND id = $2")
            .bind(self.user_id)
            .bind(id)
            .fetch_one(&self.db)
            .await
    }

    /// Include the cursor row so readers can distinguish no change from deletion.
    pub async fn job_events(&self, id: Uuid, from: i64) -> Result<Vec<JobEvent>> {
        sqlx::query_as(
            "SELECT e.* FROM generation_job_events e
             JOIN generation_jobs j ON j.id = e.job_id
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
