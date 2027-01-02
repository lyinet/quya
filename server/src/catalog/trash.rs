use axum::{Json, http::StatusCode};
use quya_server::project_trash::{
    ProjectChange, PurgeProject, RestoreProject, TrashError, TrashedProject,
};

use super::Session;
use crate::input::{Id, ListQuery, Pagination, Payload, body, id, page};
use crate::{ApiError, ErrorResponse};

impl From<TrashError> for ApiError {
    fn from(error: TrashError) -> Self {
        match error {
            TrashError::Database(error) => error.into(),
            TrashError::Changed => Self::new(
                StatusCode::CONFLICT,
                "project_changed",
                "Refresh the project list. / 请刷新项目列表。 / 請重新整理專案清單。",
            ),
            TrashError::Running => Self::new(
                StatusCode::CONFLICT,
                "project_running",
                "Wait for running jobs or cancel them first. / 请等待运行中的任务完成或先取消任务。 / 請等待執行中的任務完成或先取消任務。",
            ),
        }
    }
}

#[utoipa::path(get, path = "/projects/trash", params(Pagination),
    responses((status = 200, body = [TrashedProject]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn list(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<TrashedProject>>, ApiError> {
    Ok(Json(repo.project_trash(page(query)?).await?))
}

/// Suspend pending work without discarding reservations or song data.
#[utoipa::path(delete, path = "/projects/{project_id}", params(("project_id" = Uuid, Path)),
    responses((status = 204), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse),
        (status = 404, body = ErrorResponse), (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn remove(Session(repo): Session, path: Id) -> Result<StatusCode, ApiError> {
    repo.change_project(id(path)?, ProjectChange::Trash).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/projects/{project_id}/restore", params(("project_id" = Uuid, Path)),
    request_body = RestoreProject, responses((status = 204), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn restore(
    Session(repo): Session,
    path: Id,
    payload: Payload<RestoreProject>,
) -> Result<StatusCode, ApiError> {
    repo.change_project(id(path)?, ProjectChange::Restore(body(payload)?.deleted_at))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Irreversible. Requires explicit confirmation and the exact deletion timestamp.
#[utoipa::path(delete, path = "/projects/{project_id}/purge", params(("project_id" = Uuid, Path)),
    request_body = PurgeProject, responses((status = 204), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse)), security(("bearerAuth" = [])))]
pub(super) async fn purge(
    Session(repo): Session,
    path: Id,
    payload: Payload<PurgeProject>,
) -> Result<StatusCode, ApiError> {
    let input = body(payload)?;
    if !input.confirm {
        return Err(ApiError::bad_request(
            "Confirm permanent deletion. / 请确认彻底删除。 / 請確認永久刪除。",
        ));
    }
    repo.change_project(id(path)?, ProjectChange::Purge(input.deleted_at))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
