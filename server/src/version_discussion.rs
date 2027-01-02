//! One bounded discussion per version. Its revision is independent of lyric edits.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, Row, types::Json};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::repository::Workspace;

pub(crate) const MAX_MESSAGES: usize = 500;

#[derive(Debug, thiserror::Error)]
pub enum DiscussionError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("Invalid comment, thread or lyric line")]
    Invalid,
    #[error("Discussion or lyrics changed")]
    Changed,
    #[error("Discussion is full")]
    Full,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DiscussionChange {
    #[schema(minimum = 0)]
    revision: i32,
    change: CommentAction,
}

#[derive(Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CommentAction {
    Add {
        body: String,
        line: Option<LyricLine>,
    },
    Reply {
        thread_id: Uuid,
        body: String,
    },
    Edit {
        id: Uuid,
        body: String,
    },
    Delete {
        id: Uuid,
    },
    Resolve {
        thread_id: Uuid,
        resolved: bool,
    },
}

/// One-based section and physical line in the saved lyric revision.
#[derive(Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LyricLine {
    lyric_revision: i32,
    section: usize,
    line: usize,
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct CommentAnchor {
    position: LyricLine,
    quote: String,
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct VersionComment {
    pub(crate) id: Uuid,
    body: String,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    edited: bool,
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct CommentThread {
    comment: VersionComment,
    anchor: Option<CommentAnchor>,
    resolved: bool,
    replies: Vec<VersionComment>,
}

#[derive(Serialize, ToSchema)]
pub struct VersionDiscussion {
    version_id: Uuid,
    revision: i32,
    /// Zero for a version without a lyric snapshot.
    lyric_revision: i32,
    sections: Vec<String>,
    threads: Vec<CommentThread>,
}

fn text(body: &str) -> Result<String, DiscussionError> {
    let body = body.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if body.is_empty() || body.contains('\0') || body.chars().count() > 2000 {
        return Err(DiscussionError::Invalid);
    }
    Ok(body.to_owned())
}

impl VersionComment {
    pub(crate) fn new(body: &str, count: usize) -> Result<Self, DiscussionError> {
        if count >= MAX_MESSAGES {
            return Err(DiscussionError::Full);
        }
        Ok(Self {
            id: Uuid::new_v4(),
            body: text(body)?,
            created_at: OffsetDateTime::now_utc(),
            edited: false,
        })
    }
}

impl VersionDiscussion {
    fn message(&self, body: &str) -> Result<VersionComment, DiscussionError> {
        VersionComment::new(body, self.threads.iter().map(|t| 1 + t.replies.len()).sum())
    }

    fn anchor(&self, position: LyricLine) -> Result<CommentAnchor, DiscussionError> {
        if self.lyric_revision != position.lyric_revision {
            return Err(DiscussionError::Changed);
        }
        let quote = position
            .section
            .checked_sub(1)
            .and_then(|index| self.sections.get(index))
            .and_then(|section| section.lines().nth(position.line.checked_sub(1)?))
            .filter(|line| !line.trim().is_empty() && line.chars().count() <= 4000)
            .ok_or(DiscussionError::Invalid)?;
        Ok(CommentAnchor {
            position,
            quote: quote.to_owned(),
        })
    }

    fn thread(&mut self, id: Uuid) -> Result<&mut CommentThread, DiscussionError> {
        self.threads
            .iter_mut()
            .find(|t| t.comment.id == id)
            .ok_or(DiscussionError::Invalid)
    }

    fn unresolved_count(&self) -> i32 {
        self.threads.iter().filter(|t| !t.resolved).count() as i32
    }

    fn apply(&mut self, input: DiscussionChange) -> Result<(), DiscussionError> {
        if input.revision != self.revision {
            return Err(DiscussionError::Changed);
        }
        let next = self
            .revision
            .checked_add(1)
            .ok_or(DiscussionError::Changed)?;
        match input.change {
            CommentAction::Add { body, line } => {
                let anchor = line.map(|p| self.anchor(p)).transpose()?;
                self.threads.push(CommentThread {
                    comment: self.message(&body)?,
                    anchor,
                    resolved: false,
                    replies: vec![],
                });
            }
            CommentAction::Reply { thread_id, body } => {
                let reply = self.message(&body)?;
                self.thread(thread_id)?.replies.push(reply);
            }
            CommentAction::Edit { id, body } => {
                let message = self
                    .threads
                    .iter_mut()
                    .flat_map(|t| std::iter::once(&mut t.comment).chain(t.replies.iter_mut()))
                    .find(|m| m.id == id)
                    .ok_or(DiscussionError::Invalid)?;
                message.body = text(&body)?;
                message.edited = true;
            }
            CommentAction::Delete { id } => {
                if let Some(index) = self.threads.iter().position(|t| t.comment.id == id) {
                    self.threads.remove(index);
                } else {
                    let thread = self
                        .threads
                        .iter_mut()
                        .find(|t| t.replies.iter().any(|m| m.id == id))
                        .ok_or(DiscussionError::Invalid)?;
                    thread.replies.retain(|m| m.id != id);
                }
            }
            CommentAction::Resolve {
                thread_id,
                resolved,
            } => self.thread(thread_id)?.resolved = resolved,
        }
        self.revision = next;
        Ok(())
    }
}

async fn read(
    conn: &mut PgConnection,
    user: Uuid,
    version: Uuid,
) -> sqlx::Result<VersionDiscussion> {
    let row = sqlx::query(
        "SELECT d.revision, d.threads, l.revision AS lyric_revision, l.sections
         FROM song_versions v JOIN active_songs s ON s.id = v.song_id
         LEFT JOIN version_discussions d ON d.version_id = v.id
         LEFT JOIN lyrics l ON l.version_id = v.id
         WHERE s.user_id = $1 AND v.id = $2",
    )
    .bind(user)
    .bind(version)
    .fetch_one(conn)
    .await?;
    let sections: Option<Json<Vec<Value>>> = row.try_get("sections")?;
    let threads: Option<Json<Vec<CommentThread>>> = row.try_get("threads")?;
    Ok(VersionDiscussion {
        version_id: version,
        revision: row
            .try_get::<Option<i32>, _>("revision")?
            .unwrap_or_default(),
        lyric_revision: row
            .try_get::<Option<i32>, _>("lyric_revision")?
            .unwrap_or_default(),
        // Preserve section offsets while omitting any non-lyric metadata.
        sections: sections
            .into_iter()
            .flat_map(|v| v.0)
            .map(|s| s["text"].as_str().unwrap_or_default().to_owned())
            .collect(),
        threads: threads.map(|t| t.0).unwrap_or_default(),
    })
}

impl Workspace {
    pub async fn version_discussion(&self, version: Uuid) -> sqlx::Result<VersionDiscussion> {
        let mut conn = self.db.acquire().await?;
        read(&mut conn, self.user_id, version).await
    }

    pub async fn change_discussion(
        &self,
        version: Uuid,
        input: DiscussionChange,
    ) -> Result<VersionDiscussion, DiscussionError> {
        let mut tx = self.db.begin().await?;
        // Lock before reading so even two first posts cannot overwrite one another.
        // The project lock also serializes trash/purge with this write.
        sqlx::query(
            "SELECT v.id FROM projects p JOIN songs s ON s.project_id = p.id AND s.user_id = p.user_id
             JOIN song_versions v ON v.song_id = s.id
             WHERE p.user_id = $1 AND v.id = $2 AND p.deleted_at IS NULL
             FOR SHARE OF p FOR NO KEY UPDATE OF v",
        )
        .bind(self.user_id)
        .bind(version)
        .fetch_one(&mut *tx)
        .await?;
        let mut discussion = read(&mut tx, self.user_id, version).await?;
        discussion.apply(input)?;
        // Keep the revision even after removing the last thread, so a stale edit cannot replay.
        sqlx::query(
            "INSERT INTO version_discussions (version_id, revision, threads, unresolved_count)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (version_id) DO UPDATE SET revision = excluded.revision,
               threads = excluded.threads, unresolved_count = excluded.unresolved_count",
        )
        .bind(version)
        .bind(discussion.revision)
        .bind(Json(&discussion.threads))
        .bind(discussion.unresolved_count())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(discussion)
    }
}

#[cfg(test)]
mod tests;
