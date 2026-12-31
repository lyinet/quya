//! Authenticated lyric drafts / 登录后可用的歌词草稿。
use axum::{Json, Router, http::StatusCode, routing::get};
use quya_server::drafts::{Draft, DraftError, DraftSummary, SaveDraft};
use uuid::Uuid;

use super::Session;
use crate::input::{Id, ListQuery, Pagination, Payload, body, id, page};
use crate::{ApiError, AppState, ErrorResponse};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/drafts", get(list))
        .route("/drafts/{id}", get(detail).put(save))
}

impl From<DraftError> for ApiError {
    fn from(error: DraftError) -> Self {
        match error {
            DraftError::Database(err) => err.into(),
            DraftError::Invalid => Self::bad_request("Invalid draft / 草稿内容无效"),
            DraftError::Changed => Self::new(
                StatusCode::CONFLICT,
                "draft_changed",
                "Draft or direction changed / 草稿或创作方向已变更",
            ),
        }
    }
}

/// Most recently saved first. 最近保存的草稿在前。
#[utoipa::path(get, path = "/drafts", params(Pagination),
    responses((status = 200, body = [DraftSummary]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn list(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<DraftSummary>>, ApiError> {
    Ok(Json(repo.drafts(page(query)?).await?))
}

/// Reopen a version with its original direction. 按草稿 ID 恢复原方案与歌词。
#[utoipa::path(get, path = "/drafts/{id}", params(("id" = Uuid, Path)),
    responses((status = 200, body = Draft), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn detail(Session(repo): Session, path: Id) -> Result<Json<Draft>, ApiError> {
    Ok(Json(repo.draft(id(path)?).await?))
}

/// Reuse the same client UUID on retries. 首次传 start，重试和编辑均沿用同一草稿 ID。
#[utoipa::path(put, path = "/drafts/{id}", params(("id" = Uuid, Path)), request_body = SaveDraft,
    responses((status = 200, body = Draft), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn save(
    Session(repo): Session,
    path: Id,
    payload: Payload<SaveDraft>,
) -> Result<Json<Draft>, ApiError> {
    Ok(Json(repo.save_draft(id(path)?, body(payload)?).await?))
}
