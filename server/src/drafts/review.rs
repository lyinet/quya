//! Draft review is private and independent of the lyric and generation payloads.
use super::{Draft, DraftError, LyricSection, SectionKind, Workspace};
use crate::version_discussion::{DiscussionError, VersionComment};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, types::Json};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewChange {
    revision: i32,
    version: i64,
    change: ReviewAction,
}

#[derive(Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReviewAction {
    Add { section: usize, body: String },
    Reply { thread_id: Uuid, body: String },
    Resolve { thread_id: Uuid, resolved: bool },
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct SectionThread {
    /// One-based current position. Null is a permanently detached thread.
    #[schema(required = true)]
    section: Option<usize>,
    original_section: usize,
    source_revision: i32,
    source_kind: SectionKind,
    quote: String,
    comment: VersionComment,
    resolved: bool,
    replies: Vec<VersionComment>,
}

#[derive(Serialize, Deserialize, ToSchema, PartialEq)]
pub struct ReviewCounts {
    sections: Vec<usize>,
    orphaned: usize,
}

#[derive(Serialize, ToSchema)]
pub struct SectionReview {
    draft_id: Uuid,
    revision: i32,
    version: i64,
    threads: Vec<SectionThread>,
}

impl SectionReview {
    async fn read(db: &mut PgConnection, draft: &Draft) -> sqlx::Result<Self> {
        let row: Option<(i64, Json<Vec<SectionThread>>)> =
            sqlx::query_as("SELECT version, threads FROM draft_section_reviews WHERE draft_id=$1")
                .bind(draft.id)
                .fetch_optional(db)
                .await?;
        let (version, Json(threads)) = row.unwrap_or((0, Json(vec![])));
        Ok(Self {
            draft_id: draft.id,
            revision: draft.revision,
            version,
            threads,
        })
    }

    fn counts(&self, size: usize) -> ReviewCounts {
        let mut counts = ReviewCounts {
            sections: vec![0; size],
            orphaned: 0,
        };
        for thread in &self.threads {
            match thread.section {
                Some(i) => counts.sections[i - 1] += 1,
                None => counts.orphaned += 1,
            }
        }
        counts
    }

    async fn save(&self, db: &mut PgConnection, size: usize) -> sqlx::Result<()> {
        sqlx::query(
            "INSERT INTO draft_section_reviews (draft_id, version, threads, counts) VALUES ($1,$2,$3,$4)
             ON CONFLICT (draft_id) DO UPDATE SET version=EXCLUDED.version,
             threads=EXCLUDED.threads, counts=EXCLUDED.counts",
        ).bind(self.draft_id).bind(self.version).bind(Json(&self.threads))
            .bind(Json(self.counts(size))).execute(db).await?;
        Ok(())
    }

    fn thread(&mut self, id: Uuid) -> Result<&mut SectionThread, DiscussionError> {
        self.threads
            .iter_mut()
            .find(|thread| thread.comment.id == id)
            .ok_or(DiscussionError::Invalid)
    }

    fn apply(
        &mut self,
        sections: &[LyricSection],
        command: ReviewChange,
    ) -> Result<(), DiscussionError> {
        if self.revision != command.revision || self.version != command.version {
            return Err(DiscussionError::Changed);
        }
        let count = self.threads.iter().map(|t| 1 + t.replies.len()).sum();
        match command.change {
            ReviewAction::Add { section, body } => {
                let source = section
                    .checked_sub(1)
                    .and_then(|i| sections.get(i))
                    .ok_or(DiscussionError::Invalid)?;
                self.threads.push(SectionThread {
                    section: Some(section),
                    original_section: section,
                    source_revision: self.revision,
                    source_kind: source.kind,
                    quote: source.text.clone(),
                    comment: VersionComment::new(&body, count)?,
                    resolved: false,
                    replies: vec![],
                });
            }
            ReviewAction::Reply { thread_id, body } => {
                let thread = self.thread(thread_id)?;
                if thread.resolved {
                    return Err(DiscussionError::Changed);
                }
                thread.replies.push(VersionComment::new(&body, count)?);
            }
            ReviewAction::Resolve {
                thread_id,
                resolved,
            } => {
                let thread = self.thread(thread_id)?;
                if thread.resolved == resolved {
                    return Err(DiscussionError::Changed);
                }
                thread.resolved = resolved;
            }
        }
        self.version += 1;
        Ok(())
    }

    fn relocate(&mut self, origins: &[Option<usize>]) {
        for thread in &mut self.threads {
            // Never reattach a deleted section, even if the same words reappear.
            if let Some(old) = thread.section {
                thread.section = origins.iter().position(|&n| n == Some(old)).map(|i| i + 1);
            }
        }
        self.version += 1;
    }
}

// Snapshot switches have no UI identity mapping. Preserve only unambiguous
// matches, including when arrangement or chords changed independently.
fn matching_origins(old: &[LyricSection], next: &[LyricSection]) -> Vec<Option<usize>> {
    next.iter()
        .map(|section| {
            let matches = |s: &&LyricSection| s.kind == section.kind && s.text == section.text;
            if next.iter().filter(matches).count() != 1 || old.iter().filter(matches).count() != 1 {
                return None;
            }
            old.iter().position(|s| matches(&s)).map(|i| i + 1)
        })
        .collect()
}

// Called inside the same locked draft transaction as PUT and history changes.
pub(super) async fn remap(
    db: &mut PgConnection,
    draft: &Draft,
    next: &[LyricSection],
    origins: Option<&[Option<usize>]>,
    switching: bool,
) -> Result<(), DraftError> {
    if origins.is_some_and(|values| values.iter().flatten().any(|&n| n > draft.sections.len())) {
        return Err(DraftError::Invalid);
    }
    let inferred;
    let origins = match origins {
        Some(values) => values,
        None if draft.sections == next || (!switching && draft.sections.len() == next.len()) => {
            return Ok(());
        }
        None => {
            inferred = matching_origins(&draft.sections, next);
            &inferred
        }
    };
    let mut review = SectionReview::read(db, draft).await?;
    if !review.threads.is_empty() {
        review.relocate(origins);
        review.save(db, next.len()).await?;
    }
    Ok(())
}

impl Workspace {
    pub async fn section_review(
        &self,
        id: Uuid,
        command: Option<ReviewChange>,
    ) -> Result<SectionReview, DiscussionError> {
        let mut tx = self.db.begin().await?;
        // The draft lock protects the first post as well as moves and deletions.
        let draft = self
            .lock_draft(&mut tx, id)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        let mut review = SectionReview::read(&mut tx, &draft).await?;
        if let Some(command) = command {
            review.apply(&draft.sections, command)?;
            review.save(&mut tx, draft.sections.len()).await?;
        }
        tx.commit().await?;
        Ok(review)
    }
}

#[cfg(test)]
mod tests;
