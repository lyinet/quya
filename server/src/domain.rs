//! Persistent data types and the fields exposed by the authenticated API.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct Project {
    pub id: Uuid,
    // Newly created projects have no discussion rows.
    #[sqlx(default)]
    pub unresolved_count: i64,
    pub user_id: Uuid,
    pub name: String,
    pub description: String,
    pub budget_credits: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct ProjectStats {
    pub project_id: Uuid,
    pub song_count: i64,
    pub version_count: i64,
    pub job_count: i64,
    pub queued: i64,
    pub running: i64,
    pub succeeded: i64,
    pub failed: i64,
    pub cancelled: i64,
    pub credits_spent: i64,
    pub credits_returned: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub last_activity_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct ProjectTemplate {
    pub id: Uuid,
    pub user_id: Uuid,
    pub name: String,
    pub description: String,
    pub song_count: i32,
    pub version_count: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Serialize, ToSchema)]
pub struct TemplateDetail {
    pub template: ProjectTemplate,
    pub songs: Vec<TemplateSong>,
}

#[derive(Serialize, ToSchema)]
pub struct TemplateSong {
    pub title: String,
    pub versions: Vec<TemplateVersion>,
}

#[derive(Serialize, ToSchema)]
pub struct TemplateVersion {
    pub version_number: i32,
    pub sections: Vec<crate::drafts::SectionKind>,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct Song {
    pub id: Uuid,
    pub user_id: Uuid,
    pub project_id: Uuid,
    pub title: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct SongVersion {
    pub id: Uuid,
    #[sqlx(default)]
    pub unresolved_count: i32,
    pub song_id: Uuid,
    pub version_number: i32,
    pub parent_version_id: Option<Uuid>,
    pub generation_job_id: Option<Uuid>,
    pub favorite: bool,
    pub milestone: bool,
    pub is_release: bool,
    pub tags: Vec<String>,
    pub change_summary: String,
    #[schema(value_type = Object)]
    pub params: Value,
    #[schema(value_type = Object)]
    pub genes: Value,
    pub model: Option<String>,
    pub audio_url: Option<String>,
    pub cost_credits: i64,
    #[schema(minimum = 1, maximum = 5)]
    pub satisfaction: Option<i16>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

/// Tree metadata only. A manual version has no generation status or provider mode.
#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct VersionNode {
    pub id: Uuid,
    pub unresolved_count: i32,
    pub change_summary: String,
    pub tags: Vec<String>,
    pub version_number: i32,
    pub parent_version_id: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    pub has_lyrics: bool,
    pub favorite: bool,
    pub milestone: bool,
    pub is_release: bool,
    #[schema(required = true, minimum = 1, maximum = 5)]
    pub rating: Option<i16>,
    pub blind_wins: i64,
    pub blind_total: i64,
    pub is_draft: bool,
    pub status: Option<JobStatus>,
    pub mock: Option<bool>,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct BlindResult {
    pub round_id: Uuid,
    pub song_id: Uuid,
    pub song_title: String,
    pub winner_id: Uuid,
    pub winner_number: i32,
    pub loser_id: Uuid,
    pub loser_number: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub played_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct BlindScore {
    pub version_id: Uuid,
    pub blind_wins: i64,
    pub blind_total: i64,
}

fn empty_object() -> Value {
    serde_json::json!({})
}

/// Manual versions cannot set job results, cost or the server-assigned number.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewVersion {
    pub parent_version_id: Option<Uuid>,
    #[serde(default)]
    #[schema(max_length = 2000)]
    pub change_summary: String,
    #[serde(default = "empty_object")]
    #[schema(value_type = Object)]
    pub params: Value,
    #[serde(default = "empty_object")]
    #[schema(value_type = Object)]
    pub genes: Value,
}

#[derive(Debug, FromRow)]
pub struct Lyrics {
    pub id: Uuid,
    pub version_id: Uuid,
    pub sections: Value,
    pub forbidden_words: Vec<String>,
    pub created_at: OffsetDateTime,
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow)]
pub struct MusicGene {
    pub id: Uuid,
    pub user_id: Uuid,
    pub song_id: Option<Uuid>,
    pub name: String,
    pub genes: Value,
    pub actual_genes: Option<Value>,
    pub created_at: OffsetDateTime,
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct Inspiration {
    pub id: Uuid,
    pub user_id: Uuid,
    pub kind: String,
    pub content: String,
    pub tags: Vec<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct CreditAccount {
    pub user_id: Uuid,
    /// Available to spend, excluding frozen credits.
    pub balance: i64,
    pub frozen: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, PartialEq, Serialize, ToSchema)]
pub struct CreditLedgerEntry {
    pub id: Uuid,
    pub user_id: Uuid,
    /// top_up, freeze, settle or refund.
    pub kind: String,
    pub balance_delta: i64,
    pub frozen_delta: i64,
    /// Original freeze entry, present for settlements and refunds.
    pub freeze_id: Option<Uuid>,
    #[serde(skip)]
    pub admin_id: Option<Uuid>,
    #[serde(skip)]
    pub idempotency_key: String,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl JobStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, FromRow)]
pub struct GenerationJob {
    pub id: Uuid,
    pub user_id: Uuid,
    pub song_id: Option<Uuid>,
    pub channel_id: Option<Uuid>,
    pub kind: String,
    pub status: JobStatus,
    pub params: Value,
    pub result: Option<Value>,
    pub error_code: Option<String>,
    pub attempts: i32,
    pub cost_credits: i64,
    pub created_at: OffsetDateTime,
    pub updated_at: OffsetDateTime,
}

/// Only these public milestones may cross the provider boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[serde(rename_all = "lowercase")]
pub enum PreviewStage {
    Preparing,
    Rendering,
    Saving,
}

/// Progress only. Never stream job inputs, provider response bodies or media.
#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct JobEvent {
    pub job_id: Uuid,
    pub sequence: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<PreviewStage>,
    #[sqlx(json(nullable))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<crate::providers::PreviewRecovery>,
    pub status: JobStatus,
    pub attempts: i32,
    pub cost_credits: i64,
    pub error_code: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct Channel {
    pub id: Uuid,
    pub name: String,
    pub base_url: String,
    pub enabled: bool,
    pub priority: i32,
    pub weight: i32,
    pub api_key_masked: Option<String>,
    pub health_status: String,
    #[serde(with = "time::serde::rfc3339::option")]
    pub checked_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow, Serialize, ToSchema)]
pub struct ChannelModel {
    pub id: Uuid,
    pub channel_id: Uuid,
    pub model: String,
    pub capabilities: Vec<String>,
    pub enabled: bool,
    pub priority: i32,
    pub weight: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, FromRow)]
pub struct ChannelCapability {
    pub id: Uuid,
    pub channel_id: Uuid,
    pub model: String,
    pub capability: String,
    pub params: Value,
}
