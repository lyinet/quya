//! Project-scoped Take A/B comparisons. The existing blind_results table stays
//! song-scoped, while these rounds can compare any two playable versions in one
//! owned project.
use serde::Serialize;
use serde_json::Value;
use sqlx::{FromRow, PgConnection, Row, types::Json};
use thiserror::Error;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{drafts::section_texts, repository::Workspace};

#[derive(Debug, Error)]
pub enum ProjectComparisonError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("choose two different takes")]
    SameTake,
    #[error("takes must belong to the same project")]
    DifferentProject,
    #[error("take is unavailable or has no saved audio")]
    TakeUnavailable,
    #[error("winner must be one of the two takes")]
    InvalidWinner,
    #[error("take round already has a different winner")]
    Conflict,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProjectTake {
    pub id: Uuid,
    pub song_id: Uuid,
    pub song_title: String,
    pub version_number: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    pub audio_url: String,
    #[schema(value_type = Object)]
    pub params: Value,
    pub lyrics: Vec<String>,
    pub wins: i64,
    pub rounds: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProjectTakeComparison {
    pub round_id: Uuid,
    pub project_id: Uuid,
    pub a: ProjectTake,
    pub b: ProjectTake,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct ProjectTakeHistory {
    pub round_id: Uuid,
    pub a_id: Uuid,
    pub b_id: Uuid,
    pub a_song_title: String,
    pub b_song_title: String,
    pub a_version_number: i32,
    pub b_version_number: i32,
    pub winner_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub played_at: OffsetDateTime,
}

#[derive(Debug, FromRow)]
struct TakeRow {
    id: Uuid,
    song_id: Uuid,
    song_title: String,
    version_number: i32,
    created_at: OffsetDateTime,
    audio_url: String,
    params: Value,
    sections: Option<Json<Vec<Value>>>,
    wins: i64,
    rounds: i64,
}

fn take(row: TakeRow) -> ProjectTake {
    ProjectTake {
        id: row.id,
        song_id: row.song_id,
        song_title: row.song_title,
        version_number: row.version_number,
        created_at: row.created_at,
        audio_url: row.audio_url,
        params: row.params,
        lyrics: section_texts(row.sections),
        wins: row.wins,
        rounds: row.rounds,
    }
}

const TAKE_FIELDS: &str = "v.id, v.song_id, s.title AS song_title, v.version_number,
    v.created_at, v.audio_url, v.params, l.sections,
    COALESCE((SELECT count(*) FROM project_take_rounds r
              WHERE r.user_id=$1 AND r.project_id=s.project_id AND r.winner_id=v.id), 0) AS wins,
    COALESCE((SELECT count(*) FROM project_take_rounds r
              WHERE r.user_id=$1 AND r.project_id=s.project_id
                AND (r.a_version_id=v.id OR r.b_version_id=v.id) AND r.winner_id IS NOT NULL), 0) AS rounds
    FROM song_versions v
    JOIN active_songs s ON s.id=v.song_id AND s.user_id=$1
    LEFT JOIN lyrics l ON l.version_id=v.id
    WHERE s.project_id=$2 AND v.audio_url IS NOT NULL AND v.generation_job_id IS NOT NULL";

async fn pair_rows(
    conn: &mut PgConnection,
    user_id: Uuid,
    project_id: Uuid,
    a: Uuid,
    b: Uuid,
    lock: bool,
) -> Result<Vec<TakeRow>, ProjectComparisonError> {
    let query = format!(
        "SELECT * FROM ({TAKE_FIELDS}) AS takes WHERE id IN ($3, $4)
         ORDER BY CASE WHEN id=$3 THEN 0 ELSE 1 END{}",
        if lock { " FOR UPDATE" } else { "" }
    );
    Ok(sqlx::query_as(&query)
        .bind(user_id)
        .bind(project_id)
        .bind(a)
        .bind(b)
        .fetch_all(&mut *conn)
        .await?)
}

impl Workspace {
    pub async fn project_takes(
        &self,
        project_id: Uuid,
    ) -> Result<Vec<ProjectTake>, ProjectComparisonError> {
        let query = format!(
            "SELECT * FROM ({TAKE_FIELDS}) AS takes ORDER BY song_title, version_number, id LIMIT 200"
        );
        let rows: Vec<TakeRow> = sqlx::query_as(&query)
            .bind(self.user_id)
            .bind(project_id)
            .fetch_all(&self.db)
            .await?;
        if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL)",
        )
        .bind(self.user_id)
        .bind(project_id)
        .fetch_one(&self.db)
        .await?
        {
            Ok(rows.into_iter().map(take).collect())
        } else {
            Err(ProjectComparisonError::TakeUnavailable)
        }
    }

    pub async fn start_project_comparison(
        &self,
        project_id: Uuid,
        a: Uuid,
        b: Uuid,
    ) -> Result<ProjectTakeComparison, ProjectComparisonError> {
        if a == b {
            return Err(ProjectComparisonError::SameTake);
        }
        let mut tx = self.db.begin().await?;
        let rows = pair_rows(&mut tx, self.user_id, project_id, a, b, true).await?;
        if rows.len() != 2 {
            return Err(ProjectComparisonError::TakeUnavailable);
        }
        let round_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO project_take_rounds (user_id, project_id, round_id, a_version_id, b_version_id)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(self.user_id)
        .bind(project_id)
        .bind(round_id)
        .bind(a)
        .bind(b)
        .execute(&mut *tx)
        .await?;
        let [first, second] = rows.try_into().expect("pair query returned two rows");
        tx.commit().await?;
        Ok(ProjectTakeComparison {
            round_id,
            project_id,
            a: take(first),
            b: take(second),
        })
    }

    pub async fn vote_project_comparison(
        &self,
        project_id: Uuid,
        round_id: Uuid,
        winner: Uuid,
    ) -> Result<ProjectTakeHistory, ProjectComparisonError> {
        let mut tx = self.db.begin().await?;
        let row = sqlx::query(
            "SELECT a_version_id, b_version_id, winner_id FROM project_take_rounds
             WHERE user_id=$1 AND project_id=$2 AND round_id=$3 FOR UPDATE",
        )
        .bind(self.user_id)
        .bind(project_id)
        .bind(round_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ProjectComparisonError::TakeUnavailable)?;
        let a: Uuid = row.try_get("a_version_id")?;
        let b: Uuid = row.try_get("b_version_id")?;
        if winner != a && winner != b {
            return Err(ProjectComparisonError::InvalidWinner);
        }
        if let Some(previous) = row.try_get::<Option<Uuid>, _>("winner_id")? {
            if previous != winner {
                return Err(ProjectComparisonError::Conflict);
            }
        } else {
            sqlx::query(
                "UPDATE project_take_rounds SET winner_id=$4, loser_id=CASE WHEN a_version_id=$4 THEN b_version_id ELSE a_version_id END,
                    voted_at=clock_timestamp() WHERE user_id=$1 AND project_id=$2 AND round_id=$3",
            )
            .bind(self.user_id)
            .bind(project_id)
            .bind(round_id)
            .bind(winner)
            .execute(&mut *tx)
            .await?;
        }
        let history = sqlx::query_as(
            "SELECT r.round_id, r.a_version_id AS a_id, r.b_version_id AS b_id,
                    sa.title AS a_song_title, sb.title AS b_song_title,
                    va.version_number AS a_version_number, vb.version_number AS b_version_number,
                    r.winner_id, r.played_at
             FROM project_take_rounds r
             JOIN song_versions va ON va.id=r.a_version_id
             JOIN song_versions vb ON vb.id=r.b_version_id
             JOIN songs sa ON sa.id=va.song_id
             JOIN songs sb ON sb.id=vb.song_id
             WHERE r.user_id=$1 AND r.project_id=$2 AND r.round_id=$3",
        )
        .bind(self.user_id)
        .bind(project_id)
        .bind(round_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(history)
    }

    pub async fn project_comparison_history(
        &self,
        project_id: Uuid,
    ) -> Result<Vec<ProjectTakeHistory>, ProjectComparisonError> {
        Ok(sqlx::query_as(
            "SELECT r.round_id, r.a_version_id AS a_id, r.b_version_id AS b_id,
                    sa.title AS a_song_title, sb.title AS b_song_title,
                    va.version_number AS a_version_number, vb.version_number AS b_version_number,
                    r.winner_id, r.played_at
             FROM project_take_rounds r
             JOIN song_versions va ON va.id=r.a_version_id
             JOIN song_versions vb ON vb.id=r.b_version_id
             JOIN songs sa ON sa.id=va.song_id
             JOIN songs sb ON sb.id=vb.song_id
             WHERE r.user_id=$1 AND r.project_id=$2 AND r.winner_id IS NOT NULL
             ORDER BY r.played_at DESC, r.round_id DESC LIMIT 20",
        )
        .bind(self.user_id)
        .bind(project_id)
        .fetch_all(&self.db)
        .await?)
    }
}
