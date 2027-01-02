//! Authenticated routes for the user's workspace.
mod discussion;
mod drafts;
mod generations;
mod inspirations;
mod producers;
mod shares;
mod trash;

use std::time::Duration;

use axum::{
    Json, Router,
    extract::FromRequestParts,
    http::{HeaderMap, StatusCode, header, request::Parts},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post, put},
};
use futures_util::stream;
use quya_server::{
    credit_audit::{AuditBalances, AuditEntry, AuditProject, AuditTotals, CreditAudit},
    domain::{
        BlindResult, BlindScore, CreditAccount, CreditLedgerEntry, JobEvent, JobStatus, NewVersion,
        PreviewStage, Project, ProjectStats, ProjectTemplate, Song, SongVersion, TemplateDetail,
        TemplateSong, TemplateVersion, VersionNode,
    },
    drafts::{
        ComparedVersion, RestoreLyrics, ReviewAction, ReviewChange, ReviewCounts, SectionReview,
        SectionThread, VersionComparison,
    },
    generations::{
        CancelQueuedGenerations, ComparisonAction, ComparisonCommand, ComparisonPair,
        ComparisonReveal, DefaultProviderProfile, DrillTask, DuplicateProviderProfile, Generation,
        GenerationAction, GenerationAttachment, GenerationBatch, GenerationHistory, GenerationItem,
        GenerationOutcome, GenerationQueue, GenerationReceipt, ProviderComparison, ProviderDrill,
        ProviderProfile, ProviderProfileCopy, ProviderProfiles, ProviderScore, QueueCancellation,
        QueueMove, QueueRetry, QueuedPreview, RenameProviderProfile, ReorderGeneration,
        RetryFailedGenerations, RunDrill, SetQueuePause, SubmitGeneration,
    },
    project_budget::{ProjectBudget, ProjectBudgetError},
    project_comparison::{
        ProjectComparisonError, ProjectTake, ProjectTakeComparison, ProjectTakeHistory,
    },
    project_trash::{PurgeProject, RestoreProject, TrashedProject},
    providers::{DrillAction, DrillProbe, DrillRecord, ProbeStatus},
    repository::{TemplateError, Workspace},
    shares::{CreatedShare, ShareDuration, ShareLink, ShareScope, SharedLyrics, SharedVersion},
    version_batch::{BatchAction, BatchStatus, VersionBatch, VersionOutcome},
    version_discussion::{
        CommentAction, CommentAnchor, CommentThread, DiscussionChange, LyricLine, VersionComment,
        VersionDiscussion,
    },
};
use serde::Deserialize;
use utoipa::{
    Modify, OpenApi, ToSchema,
    openapi::security::{Http, HttpAuthScheme, SecurityScheme},
};

use self::inspirations::PatchSchema as InspirationPatchSchema;
use crate::input::{Id, ListQuery, Pagination, Payload, body, id, page};
use crate::{ApiError, AppState, ErrorResponse, authenticated_user};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .merge(drafts::routes())
        .merge(generations::routes())
        .merge(inspirations::routes())
        .merge(producers::routes())
        .merge(shares::routes())
        .route("/projects", get(projects).post(create_project))
        .route("/project-templates", get(project_templates))
        .route(
            "/project-templates/{template_id}",
            get(template_detail)
                .patch(rename_project_template)
                .delete(delete_project_template),
        )
        .route("/projects/trash", get(trash::list))
        .route("/projects/{project_id}", get(project).delete(trash::remove))
        .route("/projects/{project_id}/restore", post(trash::restore))
        .route(
            "/projects/{project_id}/purge",
            axum::routing::delete(trash::purge),
        )
        .route("/projects/{project_id}/stats", get(project_stats))
        .route(
            "/projects/{project_id}/budget",
            get(project_budget).put(set_project_budget),
        )
        .route(
            "/projects/{project_id}/take-comparison/takes",
            get(project_takes),
        )
        .route(
            "/projects/{project_id}/take-comparison/history",
            get(project_comparison_history),
        )
        .route(
            "/projects/{project_id}/take-comparison",
            post(start_project_comparison),
        )
        .route(
            "/projects/{project_id}/take-comparison/{round_id}",
            put(vote_project_comparison),
        )
        .route("/projects/{project_id}/export", get(export_project))
        .route("/projects/{project_id}/backup", get(backup_project))
        .route(
            "/projects/{project_id}/template",
            post(save_project_template),
        )
        .route("/projects/{project_id}/clone", post(clone_project))
        .route(
            "/project-templates/{template_id}/projects",
            post(create_project_from_template),
        )
        .route("/projects/{project_id}/songs", get(songs).post(create_song))
        .route("/songs/{song_id}", get(song))
        .route(
            "/songs/{song_id}/versions",
            get(versions).post(create_version),
        )
        .route("/songs/{song_id}/version-tree", get(version_tree))
        .route("/songs/{song_id}/versions/batch", post(batch_versions))
        .route("/songs/{song_id}/version-search", post(search_versions))
        .route(
            "/versions/{version_id}/discussion",
            get(discussion::get).post(discussion::change),
        )
        .route("/versions/{version_id}/tags", put(set_tags))
        .route("/versions/{version_id}/milestone", put(set_milestone))
        .route("/versions/{version_id}", get(version))
        .route("/versions/{version_id}/favorite", put(set_favorite))
        .route("/versions/{version_id}/release", put(set_release))
        .route("/versions/{version_id}/rating", put(set_rating))
        .route(
            "/blind-results",
            get(blind_results).delete(clear_blind_results),
        )
        .route("/blind-results/{round_id}", put(record_blind_result))
        .route("/credits/balance", get(credit_balance))
        .route("/credits/ledger", get(credit_ledger))
        .route("/credits/audit", get(credit_audit))
        .route("/jobs/{id}/events", get(job_events))
}

struct Session(Workspace);

impl FromRequestParts<AppState> for Session {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let user = authenticated_user(state, &parts.headers).await?;
        Ok(Self(Workspace::new(state.db.clone(), user.id)))
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        if matches!(error, sqlx::Error::RowNotFound) {
            return Self::not_found();
        }
        // PostgreSQL text and JSONB cannot store a zero byte, including nested JSON strings.
        match error
            .as_database_error()
            .and_then(|db| db.code())
            .as_deref()
        {
            Some("22021" | "22P05") => Self::bad_request("内容含有无效字符"),
            _ => Self::internal(),
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct CreateProject {
    #[schema(min_length = 1, max_length = 120)]
    name: String,
    #[serde(default)]
    #[schema(max_length = 2000)]
    description: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetProjectBudget {
    #[schema(minimum = 0)]
    budget_credits: i64,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct StartProjectComparison {
    a_id: uuid::Uuid,
    b_id: uuid::Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct VoteProjectComparison {
    winner_id: uuid::Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct CreateSong {
    #[schema(min_length = 1, max_length = 120)]
    title: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct CopyProject {
    #[schema(min_length = 1, max_length = 120)]
    name: String,
    #[serde(default)]
    #[schema(max_length = 2000)]
    description: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SaveProjectTemplate {
    #[schema(min_length = 1, max_length = 120)]
    name: String,
}

impl From<TemplateError> for ApiError {
    fn from(error: TemplateError) -> Self {
        match error {
            TemplateError::NameTaken => Self::new(
                StatusCode::CONFLICT,
                "template_name_taken",
                "This template name is already in use. / 模板名称已被使用。 / 範本名稱已被使用。",
            ),
            TemplateError::Database(sqlx::Error::RowNotFound) => Self::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "Project or template unavailable. / 项目或模板不可用。 / 專案或範本無法使用。",
            ),
            TemplateError::Database(_) => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "Template request failed. / 模板请求失败。 / 範本請求失敗。",
            ),
        }
    }
}

impl From<ProjectBudgetError> for ApiError {
    fn from(error: ProjectBudgetError) -> Self {
        match error {
            ProjectBudgetError::Database(error) => error.into(),
            ProjectBudgetError::InvalidBudget => Self::bad_request(
                "Budget must be a non-negative whole number. / 预算必须是非负整数。 / 預算必須是非負整數。",
            ),
            ProjectBudgetError::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "Project unavailable. / 项目不可用。 / 專案無法使用。",
            ),
            ProjectBudgetError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "project_budget_conflict",
                "Budget is below current usage or reservations. / 预算低于当前用量或预留。 / 預算低於目前用量或預留。",
            ),
            ProjectBudgetError::Exceeded { .. } => Self::new(
                StatusCode::PAYMENT_REQUIRED,
                "project_budget_exceeded",
                "This project budget would be exceeded. / 此项目预算将超出。 / 此專案預算將超出。",
            ),
        }
    }
}

impl From<ProjectComparisonError> for ApiError {
    fn from(error: ProjectComparisonError) -> Self {
        match error {
            ProjectComparisonError::Database(error) => error.into(),
            ProjectComparisonError::SameTake => Self::bad_request(
                "Choose two different takes. / 请选择两个不同试听版本。 / 請選擇兩個不同試聽版本。",
            ),
            ProjectComparisonError::DifferentProject => Self::new(
                StatusCode::CONFLICT,
                "different_project",
                "Both takes must belong to this project. / 两个试听版本必须属于此项目。 / 兩個試聽版本必須屬於此專案。",
            ),
            ProjectComparisonError::TakeUnavailable => Self::new(
                StatusCode::NOT_FOUND,
                "take_unavailable",
                "This take is unavailable or has no saved audio. / 此试听版本不可用或没有已保存音频。 / 此試聽版本無法使用或沒有已儲存音訊。",
            ),
            ProjectComparisonError::InvalidWinner => Self::bad_request(
                "Choose one of the two takes as the winner. / 请从两个试听版本中选择胜者。 / 請從兩個試聽版本中選擇勝者。",
            ),
            ProjectComparisonError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "take_round_conflict",
                "This take round already has a different winner. / 此试听轮次已有不同的胜者。 / 此試聽輪次已有不同的勝者。",
            ),
        }
    }
}

fn template_id(path: Id) -> Result<uuid::Uuid, ApiError> {
    id(path).map_err(|_| {
        ApiError::bad_request("Invalid template ID. / 模板编号无效。 / 範本編號無效。")
    })
}

fn template_name(payload: Payload<SaveProjectTemplate>) -> Result<String, ApiError> {
    let invalid = || {
        ApiError::bad_request(
            "Use 1–120 characters on one line for the template name. / 模板名称应为 1 至 120 个字符，限单行。 / 範本名稱應為 1 至 120 個字元，限單行。",
        )
    };
    let input = body(payload).map_err(|_| invalid())?;
    let value = input.name.trim();
    if !(1..=120).contains(&value.chars().count()) || value.contains(char::is_control) {
        return Err(invalid());
    }
    Ok(value.to_owned())
}

fn tag(raw: &str) -> Result<&str, ApiError> {
    // Match JavaScript trim(): include the BOM and reject NEL as a control character.
    let value = raw.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
    if !(1..=32).contains(&value.chars().count())
        || value.contains([',', '，'])
        || value.contains(char::is_control)
    {
        return Err(ApiError::bad_request(
            "每个标签应为 1 到 32 个字符，不能含逗号或控制字符",
        ));
    }
    Ok(value)
}

fn normalize_tags(raw: &[String], too_many: &'static str) -> Result<Vec<String>, ApiError> {
    if raw.len() > 12 {
        return Err(ApiError::bad_request(too_many));
    }
    let mut tags = Vec::new();
    for item in raw {
        let value = tag(item)?;
        if !tags.iter().any(|t| t == value) {
            tags.push(value.to_owned());
        }
    }
    Ok(tags)
}

fn name(value: &str) -> Result<&str, ApiError> {
    let value = value.trim();
    if !(1..=120).contains(&value.chars().count()) {
        return Err(ApiError::bad_request("名称应为 1 到 120 个字符"));
    }
    Ok(value)
}

#[utoipa::path(post, path = "/projects", request_body = CreateProject,
    responses((status = 201, body = Project), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn create_project(
    Session(repo): Session,
    payload: Payload<CreateProject>,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let input = body(payload)?;
    if input.description.chars().count() > 2000 {
        return Err(ApiError::bad_request("项目描述不能超过 2000 个字符"));
    }
    let project = repo
        .create_project(name(&input.name)?, &input.description)
        .await?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[utoipa::path(get, path = "/projects", params(Pagination),
    responses((status = 200, body = [Project]), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn projects(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<Project>>, ApiError> {
    Ok(Json(repo.projects(page(query)?).await?))
}

#[utoipa::path(get, path = "/project-templates", params(Pagination),
    responses((status = 200, body = [ProjectTemplate]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn project_templates(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<ProjectTemplate>>, ApiError> {
    Ok(Json(repo.project_templates(page(query)?).await?))
}

#[utoipa::path(post, path = "/projects/{project_id}/template",
    params(("project_id" = Uuid, Path)), request_body = SaveProjectTemplate,
    responses((status = 201, body = ProjectTemplate), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn save_project_template(
    Session(repo): Session,
    path: Id,
    payload: Payload<SaveProjectTemplate>,
) -> Result<(StatusCode, Json<ProjectTemplate>), ApiError> {
    let template = repo
        .save_project_template(id(path)?, &template_name(payload)?)
        .await?;
    Ok((StatusCode::CREATED, Json(template)))
}

#[utoipa::path(get, path = "/project-templates/{template_id}",
    params(("template_id" = Uuid, Path)),
    responses((status = 200, body = TemplateDetail), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn template_detail(
    Session(repo): Session,
    path: Id,
) -> Result<Json<TemplateDetail>, ApiError> {
    Ok(Json(
        repo.template_detail(template_id(path)?)
            .await
            .map_err(TemplateError::from)?,
    ))
}

#[utoipa::path(patch, path = "/project-templates/{template_id}",
    params(("template_id" = Uuid, Path)), request_body = SaveProjectTemplate,
    responses((status = 200, body = ProjectTemplate), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn rename_project_template(
    Session(repo): Session,
    path: Id,
    payload: Payload<SaveProjectTemplate>,
) -> Result<Json<ProjectTemplate>, ApiError> {
    Ok(Json(
        repo.rename_project_template(template_id(path)?, &template_name(payload)?)
            .await?,
    ))
}

#[utoipa::path(delete, path = "/project-templates/{template_id}",
    params(("template_id" = Uuid, Path)),
    responses((status = 204), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn delete_project_template(Session(repo): Session, path: Id) -> Result<StatusCode, ApiError> {
    repo.delete_project_template(template_id(path)?)
        .await
        .map_err(TemplateError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/projects/{project_id}/clone",
    params(("project_id" = Uuid, Path)), request_body = CopyProject,
    responses((status = 201, body = Project), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn clone_project(
    Session(repo): Session,
    path: Id,
    payload: Payload<CopyProject>,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let input = body(payload)?;
    if input.description.chars().count() > 2000 {
        return Err(ApiError::bad_request("项目描述不能超过 2000 个字符"));
    }
    let project = repo
        .clone_project(id(path)?, name(&input.name)?, &input.description)
        .await?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[utoipa::path(post, path = "/project-templates/{template_id}/projects",
    params(("template_id" = Uuid, Path)), request_body = CopyProject,
    responses((status = 201, body = Project), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn create_project_from_template(
    Session(repo): Session,
    path: Id,
    payload: Payload<CopyProject>,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let input = body(payload)?;
    if input.description.chars().count() > 2000 {
        return Err(ApiError::bad_request("项目描述不能超过 2000 个字符"));
    }
    let project = repo
        .create_project_from_template(id(path)?, name(&input.name)?, &input.description)
        .await?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[utoipa::path(get, path = "/projects/{project_id}", params(("project_id" = Uuid, Path)),
    responses((status = 200, body = Project), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn project(Session(repo): Session, path: Id) -> Result<Json<Project>, ApiError> {
    Ok(Json(repo.project(id(path)?).await?))
}

/// Download the active project's JSON files and SHA-256 manifest in a POSIX tar archive.
#[utoipa::path(get, path = "/projects/{project_id}/export", params(("project_id" = Uuid, Path)),
    responses((status = 200, body = Vec<u8>, content_type = "application/x-tar"),
        (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 500, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn export_project(Session(repo): Session, path: Id) -> Result<Response, ApiError> {
    let project_id = id(path)?;
    let archive = repo.export_project(project_id).await?;
    project_tar("project", project_id, archive)
}

/// Read-only backup with draft branches, attachment links and an integrity manifest.
#[utoipa::path(get, path = "/projects/{project_id}/backup", params(("project_id" = Uuid, Path)),
    responses((status = 200, body = Vec<u8>, content_type = "application/x-tar"),
        (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 500, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn backup_project(Session(repo): Session, path: Id) -> Result<Response, ApiError> {
    let project_id = id(path)?;
    project_tar("backup", project_id, repo.backup_project(project_id).await?)
}

fn project_tar(kind: &str, project_id: uuid::Uuid, archive: Vec<u8>) -> Result<Response, ApiError> {
    let name = format!("attachment; filename=\"quya-{kind}-{project_id}.tar\"");
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-tar"),
            (header::CONTENT_DISPOSITION, name.as_str()),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        archive,
    )
        .into_response())
}

/// Project counts and settled credits in a single account-scoped snapshot.
#[utoipa::path(get, path = "/projects/{project_id}/stats", params(("project_id" = Uuid, Path)),
    responses((status = 200, body = ProjectStats), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn project_stats(Session(repo): Session, path: Id) -> Result<Json<ProjectStats>, ApiError> {
    let project_id = id(path).map_err(|_| {
        ApiError::bad_request("Invalid project ID. / 项目编号无效。 / 專案編號無效。")
    })?;
    let stats = repo
        .project_stats(project_id)
        .await
        .map_err(|error| match error {
            sqlx::Error::RowNotFound => ApiError::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "Project unavailable. / 项目不可用。 / 專案無法使用。",
            ),
            _ => ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "Could not load project statistics. / 无法读取项目统计。 / 無法載入專案統計。",
            ),
        })?;
    Ok(Json(stats))
}

#[utoipa::path(get, path = "/projects/{project_id}/budget",
    params(("project_id" = Uuid, Path)),
    responses((status = 200, body = ProjectBudget), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn project_budget(Session(repo): Session, path: Id) -> Result<Json<ProjectBudget>, ApiError> {
    Ok(Json(repo.project_budget(id(path)?).await?))
}

#[utoipa::path(put, path = "/projects/{project_id}/budget", request_body = SetProjectBudget,
    params(("project_id" = Uuid, Path)),
    responses((status = 200, body = ProjectBudget), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn set_project_budget(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetProjectBudget>,
) -> Result<Json<ProjectBudget>, ApiError> {
    let input = body(payload)?;
    Ok(Json(
        repo.set_project_budget(id(path)?, input.budget_credits)
            .await?,
    ))
}

#[utoipa::path(get, path = "/projects/{project_id}/take-comparison/takes",
    params(("project_id" = Uuid, Path)),
    responses((status = 200, body = [ProjectTake]), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn project_takes(
    Session(repo): Session,
    path: Id,
) -> Result<Json<Vec<ProjectTake>>, ApiError> {
    Ok(Json(repo.project_takes(id(path)?).await?))
}

#[utoipa::path(post, path = "/projects/{project_id}/take-comparison",
    params(("project_id" = Uuid, Path)), request_body = StartProjectComparison,
    responses((status = 201, body = ProjectTakeComparison), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn start_project_comparison(
    Session(repo): Session,
    path: Id,
    payload: Payload<StartProjectComparison>,
) -> Result<(StatusCode, Json<ProjectTakeComparison>), ApiError> {
    let project_id = id(path)?;
    let input = body(payload)?;
    Ok((
        StatusCode::CREATED,
        Json(
            repo.start_project_comparison(project_id, input.a_id, input.b_id)
                .await?,
        ),
    ))
}

#[utoipa::path(put, path = "/projects/{project_id}/take-comparison/{round_id}",
    params(("project_id" = Uuid, Path), ("round_id" = Uuid, Path)),
    request_body = VoteProjectComparison,
    responses((status = 200, body = ProjectTakeHistory), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn vote_project_comparison(
    Session(repo): Session,
    path: Id<(uuid::Uuid, uuid::Uuid)>,
    payload: Payload<VoteProjectComparison>,
) -> Result<Json<ProjectTakeHistory>, ApiError> {
    let (project_id, round_id) = id(path)?;
    let input = body(payload)?;
    Ok(Json(
        repo.vote_project_comparison(project_id, round_id, input.winner_id)
            .await?,
    ))
}

#[utoipa::path(get, path = "/projects/{project_id}/take-comparison/history",
    params(("project_id" = Uuid, Path)),
    responses((status = 200, body = [ProjectTakeHistory]), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn project_comparison_history(
    Session(repo): Session,
    path: Id,
) -> Result<Json<Vec<ProjectTakeHistory>>, ApiError> {
    Ok(Json(repo.project_comparison_history(id(path)?).await?))
}

#[utoipa::path(post, path = "/projects/{project_id}/songs",
    params(("project_id" = Uuid, Path)), request_body = CreateSong,
    responses((status = 201, body = Song), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn create_song(
    Session(repo): Session,
    path: Id,
    payload: Payload<CreateSong>,
) -> Result<(StatusCode, Json<Song>), ApiError> {
    let input = body(payload)?;
    let song = repo.create_song(id(path)?, name(&input.title)?).await?;
    Ok((StatusCode::CREATED, Json(song)))
}

#[utoipa::path(get, path = "/projects/{project_id}/songs",
    params(("project_id" = Uuid, Path), Pagination),
    responses((status = 200, body = [Song]), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn songs(
    Session(repo): Session,
    path: Id,
    query: ListQuery,
) -> Result<Json<Vec<Song>>, ApiError> {
    Ok(Json(repo.songs(id(path)?, page(query)?).await?))
}

#[utoipa::path(get, path = "/songs/{song_id}", params(("song_id" = Uuid, Path)),
    responses((status = 200, body = Song), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn song(Session(repo): Session, path: Id) -> Result<Json<Song>, ApiError> {
    Ok(Json(repo.song(id(path)?).await?))
}

#[utoipa::path(post, path = "/songs/{song_id}/versions",
    params(("song_id" = Uuid, Path)), request_body = NewVersion,
    responses((status = 201, body = SongVersion), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn create_version(
    Session(repo): Session,
    path: Id,
    payload: Payload<NewVersion>,
) -> Result<(StatusCode, Json<SongVersion>), ApiError> {
    let input = body(payload)?;
    if !input.params.is_object() || !input.genes.is_object() {
        return Err(ApiError::bad_request("params 和 genes 应为 JSON 对象"));
    }
    if input.change_summary.chars().count() > 2000 {
        return Err(ApiError::bad_request("修改说明不能超过 2000 个字符"));
    }
    let version = repo.create_version(id(path)?, &input).await?;
    Ok((StatusCode::CREATED, Json(version)))
}

#[utoipa::path(get, path = "/songs/{song_id}/versions",
    params(("song_id" = Uuid, Path), Pagination),
    responses((status = 200, body = [SongVersion]), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn versions(
    Session(repo): Session,
    path: Id,
    query: ListQuery,
) -> Result<Json<Vec<SongVersion>>, ApiError> {
    Ok(Json(repo.versions(id(path)?, page(query)?).await?))
}

#[utoipa::path(get, path = "/versions/{version_id}", params(("version_id" = Uuid, Path)),
    responses((status = 200, body = SongVersion), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn version(Session(repo): Session, path: Id) -> Result<Json<SongVersion>, ApiError> {
    Ok(Json(repo.version(id(path)?).await?))
}

/// Tree nodes in version order. 按版本号升序返回树节点。
#[utoipa::path(get, path = "/songs/{song_id}/version-tree",
    params(("song_id" = Uuid, Path), Pagination),
    responses((status = 200, body = [VersionNode]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn version_tree(
    Session(repo): Session,
    path: Id,
    query: ListQuery,
) -> Result<Json<Vec<VersionNode>>, ApiError> {
    Ok(Json(repo.version_tree(id(path)?, page(query)?).await?))
}

/// Preview or edit up to 100 distinct versions in request order.
#[utoipa::path(post, path = "/songs/{song_id}/versions/batch",
    params(("song_id" = Uuid, Path)), request_body = VersionBatch,
    responses((status = 200, body = [VersionOutcome]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn batch_versions(
    Session(repo): Session,
    path: Id,
    payload: Payload<VersionBatch>,
) -> Result<Json<Vec<VersionOutcome>>, ApiError> {
    let invalid = || {
        ApiError::bad_request(
            "Choose an action and 1–100 distinct versions for one song. / 请选择操作及同一首歌的 1 至 100 个不同版本。 / 請選擇操作及同一首歌的 1 至 100 個不同版本。",
        )
    };
    let song_id = id(path).map_err(|_| invalid())?;
    let input = body(payload).map_err(|_| invalid())?;
    if !input.valid() {
        return Err(invalid());
    }
    let outcomes = repo.batch_versions(song_id, input).await.map_err(|error| match error {
        sqlx::Error::RowNotFound => ApiError::new(
            StatusCode::NOT_FOUND, "not_found",
            "Song unavailable. / 歌曲不可用。 / 歌曲無法使用。",
        ),
        _ => ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR, "internal_error",
            "Reload the version tree to check results. / 请重新加载版本树核对结果。 / 請重新載入版本樹核對結果。",
        ),
    })?;
    Ok(Json(outcomes))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct VersionSearch {
    #[schema(min_length = 1, max_length = 200)]
    query: String,
}

/// Read matching version IDs. Keep lyric fragments out of URLs. 只读检索，歌词片段不进入网址。
#[utoipa::path(post, path = "/songs/{song_id}/version-search",
    params(("song_id" = Uuid, Path)), request_body = VersionSearch,
    responses((status = 200, body = [Uuid]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn search_versions(
    Session(repo): Session,
    path: Id,
    payload: Payload<VersionSearch>,
) -> Result<Json<Vec<uuid::Uuid>>, ApiError> {
    let input = body(payload)?;
    let query = input.query.trim();
    if !(1..=200).contains(&query.chars().count()) || query.contains('\0') {
        return Err(ApiError::bad_request(
            "搜索词应为 1 到 200 个字符，不能含空字符",
        ));
    }
    Ok(Json(repo.search_versions(id(path)?, query).await?))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetVersionTags {
    /// Send the entire list. 传入完整标签列表，空数组清空。
    #[schema(max_items = 12)]
    tags: Vec<String>,
}

/// Replace tags on an owned version. 幂等替换本账号版本的标签。
#[utoipa::path(put, path = "/versions/{version_id}/tags",
    params(("version_id" = Uuid, Path)), request_body = SetVersionTags,
    responses((status = 204, description = "Saved / 已保存"), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn set_tags(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetVersionTags>,
) -> Result<StatusCode, ApiError> {
    let labels = normalize_tags(&body(payload)?.tags, "每个版本最多 12 个标签")?;
    repo.set_version_tags(id(path)?, &labels).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetMilestone {
    milestone: bool,
}

/// Pin or unpin one owned version. 标记或取消本账号的版本里程碑。
#[utoipa::path(put, path = "/versions/{version_id}/milestone",
    params(("version_id" = Uuid, Path)), request_body = SetMilestone,
    responses((status = 204, description = "Saved / 已保存"), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn set_milestone(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetMilestone>,
) -> Result<StatusCode, ApiError> {
    repo.set_version_milestone(id(path)?, body(payload)?.milestone)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetFavorite {
    favorite: bool,
}

/// Set the desired state, including on retries. 幂等设置版本收藏状态。
#[utoipa::path(put, path = "/versions/{version_id}/favorite",
    params(("version_id" = Uuid, Path)), request_body = SetFavorite,
    responses((status = 204, description = "Saved / 已保存"), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn set_favorite(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetFavorite>,
) -> Result<StatusCode, ApiError> {
    repo.set_version_favorite(id(path)?, body(payload)?.favorite)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetRelease {
    release: bool,
}

/// Select this song's release or clear only this version. 设为同曲唯一正式版，或仅取消此版本。
#[utoipa::path(put, path = "/versions/{version_id}/release",
    params(("version_id" = Uuid, Path)), request_body = SetRelease,
    responses((status = 204, description = "Saved / 已保存"), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn set_release(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetRelease>,
) -> Result<StatusCode, ApiError> {
    repo.set_version_release(id(path)?, body(payload)?.release)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetRating {
    // An explicit null clears the rating. A missing field must fail.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true, minimum = 1, maximum = 5)]
    rating: Option<i16>,
}

/// Set 1–5 stars or clear with null. 设置 1–5 星评分，传 null 清除。
#[utoipa::path(put, path = "/versions/{version_id}/rating",
    params(("version_id" = Uuid, Path)), request_body = SetRating,
    responses((status = 204, description = "Saved / 已保存"), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn set_rating(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetRating>,
) -> Result<StatusCode, ApiError> {
    let rating = body(payload)?.rating;
    if rating.is_some_and(|value| !(1..=5).contains(&value)) {
        return Err(ApiError::bad_request("评分应为 1 到 5 的整数或 null"));
    }
    repo.set_version_rating(id(path)?, rating).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetBlindResult {
    winner_id: uuid::Uuid,
    loser_id: uuid::Uuid,
}

/// Record one reveal and return both totals. 每轮只记录一次，返回双方累计战绩。
#[utoipa::path(put, path = "/blind-results/{round_id}",
    params(("round_id" = Uuid, Path)), request_body = SetBlindResult,
    responses((status = 200, body = [BlindScore]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn record_blind_result(
    Session(repo): Session,
    path: Id,
    payload: Payload<SetBlindResult>,
) -> Result<Json<Vec<BlindScore>>, ApiError> {
    let input = body(payload)?;
    if input.winner_id == input.loser_id {
        return Err(ApiError::bad_request("请选择两个不同的版本"));
    }
    Ok(Json(
        repo.record_blind_result(id(path)?, input.winner_id, input.loser_id)
            .await?,
    ))
}

/// Latest 20 rounds across this account. 本账号最近 20 场盲听。
#[utoipa::path(get, path = "/blind-results",
    responses((status = 200, body = [BlindResult]), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn blind_results(Session(repo): Session) -> Result<Json<Vec<BlindResult>>, ApiError> {
    Ok(Json(repo.recent_blind_results().await?))
}

/// Clear the signed-in listener's history. 清空当前账号的盲听战绩。
#[utoipa::path(delete, path = "/blind-results",
    responses((status = 204, description = "Cleared / 已清空"), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn clear_blind_results(Session(repo): Session) -> Result<StatusCode, ApiError> {
    repo.clear_blind_results().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Available and frozen credits for the signed-in user.
#[utoipa::path(get, path = "/credits/balance",
    responses((status = 200, body = CreditAccount), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn credit_balance(Session(repo): Session) -> Result<Json<CreditAccount>, ApiError> {
    Ok(Json(repo.credit_account().await?))
}

/// The signed-in user's credit movements, newest first.
#[utoipa::path(get, path = "/credits/ledger", params(Pagination),
    responses((status = 200, body = [CreditLedgerEntry]), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn credit_ledger(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<CreditLedgerEntry>>, ApiError> {
    Ok(Json(repo.credit_ledger(page(query)?).await?))
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
struct AuditQuery {
    project_id: Option<uuid::Uuid>,
    job_id: Option<uuid::Uuid>,
    #[param(minimum = 1, maximum = 100, default = 50)]
    limit: Option<u32>,
    #[param(minimum = 0, default = 0)]
    offset: Option<u32>,
}

/// Reconcile both account buckets and page through the caller's matching postings.
/// Amounts are exact decimal strings. Filters never narrow account balances.
#[utoipa::path(get, path = "/credits/audit", params(AuditQuery),
    responses((status = 200, body = CreditAudit), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse)), security(("bearerAuth" = [])))]
async fn credit_audit(
    Session(repo): Session,
    query: ListQuery<AuditQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let axum::extract::Query(filter) = query.map_err(|_| {
        ApiError::bad_request("Invalid ledger filters / 积分筛选条件无效 / 積分篩選條件無效")
    })?;
    let page = crate::input::pagination(filter.limit, filter.offset)?;
    let report = repo
        .credit_audit(filter.project_id, filter.job_id, page)
        .await?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(report)))
}

/// Owned job progress, in sequence order. Running previews can emit preparing,
/// rendering and saving events within one attempt. Resume with Last-Event-ID.
#[utoipa::path(get, path = "/jobs/{id}/events",
    params(("id" = Uuid, Path), ("Last-Event-ID" = Option<i64>, Header, description = "上次收到的事件序号")),
    responses(
        (status = 200, description = "任务状态流，终态后关闭", body = JobEvent, content_type = "text/event-stream"),
        (status = 204, description = "终态事件已送达"),
        (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn job_events(
    Session(repo): Session,
    path: Id,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let job_id = id(path)?;
    let cursor = match headers.get("last-event-id") {
        None => 0,
        Some(value) => value
            .to_str()
            .ok()
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&n| n >= 0)
            .ok_or_else(|| ApiError::bad_request("事件序号无效"))?,
    };
    let history = repo.job_events(job_id, 0).await?;
    let latest = history.last().ok_or_else(ApiError::not_found)?;
    if cursor > latest.sequence {
        return Err(ApiError::bad_request("事件序号超出范围"));
    }
    if cursor == latest.sequence && latest.status.is_terminal() {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }

    // Pull on demand. A disconnected or slow reader never pins a DB connection
    // or leaves a polling task behind.
    let initial = (repo, history.into_iter(), cursor, false);
    let events = stream::unfold(
        initial,
        move |(repo, mut pending, cursor, done)| async move {
            if done {
                return None;
            }
            loop {
                if let Some(update) = pending.find(|event| event.sequence > cursor) {
                    let next = (repo, pending, update.sequence, update.status.is_terminal());
                    let event = Event::default()
                        .event("job")
                        .id(update.sequence.to_string())
                        .json_data(update);
                    return Some((event, next));
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
                match repo.job_events(job_id, cursor).await {
                    Ok(updates) if updates.is_empty() => return None,
                    Ok(updates) => pending = updates.into_iter(),
                    Err(_) => {
                        tracing::warn!(%job_id, "读取任务进度失败，关闭事件流");
                        return None;
                    }
                }
            }
        },
    );
    Ok((
        [("x-accel-buffering", "no")],
        Sse::new(events).keep_alive(KeepAlive::default()),
    )
        .into_response())
}

struct BearerAuth;

impl Modify for BearerAuth {
    fn modify(&self, doc: &mut utoipa::openapi::OpenApi) {
        doc.components
            .get_or_insert_with(Default::default)
            .add_security_scheme(
                "bearerAuth",
                SecurityScheme::Http(Http::new(HttpAuthScheme::Bearer)),
            );
    }
}

#[derive(OpenApi)]
#[openapi(
    paths(projects, create_project, trash::list, trash::remove, trash::restore, trash::purge,
        project_templates, save_project_template, clone_project,
        create_project_from_template, template_detail, rename_project_template, delete_project_template,
        project, project_stats, project_budget, set_project_budget, project_takes, start_project_comparison,
        vote_project_comparison, project_comparison_history, export_project, backup_project, songs, create_song, song, versions, create_version, version,
        discussion::get, discussion::change,
        shares::create, shares::list, shares::revoke, shares::read, shares::check,
        version_tree, batch_versions, search_versions, set_tags, set_milestone, set_favorite, set_release, set_rating,
        blind_results, record_blind_result, clear_blind_results,
        drafts::list, drafts::analyze, drafts::detail, drafts::save, drafts::history, drafts::snapshot, drafts::change_head,
        drafts::review, drafts::change_review,
        drafts::reuse, drafts::release_sheet, drafts::lyric_pair, drafts::compare_versions, drafts::restore_lyrics,
        generations::comparison, generations::change_comparison,
        generations::drill, generations::run_drill,
        generations::profiles, generations::set_default_profile, generations::profile_copies,
        generations::duplicate_profile, generations::rename_profile,
        generations::delete_profile,
        generations::submit, generations::queue, generations::set_pause, generations::cancel_all, generations::retry_failed, generations::cancel,
        generations::reorder, generations::replay, generations::history, generations::batch,
        generations::detail, generations::audio, generations::attachment,
        credit_balance, credit_ledger, credit_audit, job_events, inspirations::list, inspirations::create,
        inspirations::detail, inspirations::update, inspirations::delete, inspirations::analyze,
        producers::list, producers::detail, producers::chat, producers::directions),
    components(schemas(CreateProject, SetProjectBudget, StartProjectComparison, VoteProjectComparison, CreateSong, CopyProject, SaveProjectTemplate, NewVersion, Project, ProjectBudget, ProjectTake, ProjectTakeComparison, ProjectTakeHistory, ProjectTemplate, Song, SongVersion, RestoreLyrics,
        ProjectStats, TrashedProject, RestoreProject, PurgeProject, TemplateDetail, TemplateSong, TemplateVersion,
        VersionDiscussion, DiscussionChange, CommentAction, CommentThread, VersionComment, CommentAnchor, LyricLine,
        ReviewAction, ReviewChange, ReviewCounts, SectionReview, SectionThread,
        ShareScope, ShareDuration, ShareLink, CreatedShare, SharedLyrics, SharedVersion,
        VersionBatch, BatchAction, VersionOutcome, BatchStatus,
        ComparisonAction, ComparisonCommand, ComparisonPair, ComparisonReveal, ProviderComparison, ProviderScore,
        DrillAction, DrillProbe, DrillRecord, ProbeStatus, ProviderDrill, DrillTask, RunDrill,
        GenerationAction, GenerationBatch, GenerationReceipt, GenerationItem, GenerationOutcome,
        VersionNode, VersionComparison, ComparedVersion, VersionSearch, SetVersionTags, SetMilestone, SetFavorite, SetRelease, SetRating, SetBlindResult, BlindResult, BlindScore,
        CreditAudit, AuditBalances, AuditEntry, AuditProject, AuditTotals,
        CreditAccount, CreditLedgerEntry, JobEvent, JobStatus, PreviewStage, Generation, GenerationHistory, GenerationAttachment, ReorderGeneration, QueueMove, SubmitGeneration, ProviderProfile, DuplicateProviderProfile, ProviderProfileCopy, RenameProviderProfile,
        ProviderProfiles, DefaultProviderProfile, GenerationQueue, QueuedPreview, SetQueuePause, CancelQueuedGenerations, QueueCancellation, RetryFailedGenerations, QueueRetry)),
    modifiers(&BearerAuth, &InspirationPatchSchema)
)]
pub(super) struct CatalogDoc;
