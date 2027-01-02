use axum::{Json, http::StatusCode};
use quya_server::version_discussion::{DiscussionChange, DiscussionError, VersionDiscussion};

use super::Session;
use crate::input::{Id, Payload, body, id};
use crate::{ApiError, ErrorResponse};

impl From<DiscussionError> for ApiError {
    fn from(error: DiscussionError) -> Self {
        match error {
            DiscussionError::Database(error) => error.into(),
            DiscussionError::Invalid => Self::bad_request(
                "Invalid comment or lyric line. / 批注或歌词行无效。 / 批註或歌詞行無效。",
            ),
            DiscussionError::Changed => Self::new(
                StatusCode::CONFLICT,
                "discussion_changed",
                "Reload the discussion or lyrics. / 请重新加载讨论或歌词。 / 請重新載入討論或歌詞。",
            ),
            DiscussionError::Full => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "discussion_full",
                "500 messages per version. / 每个版本最多 500 条消息。 / 每個版本最多 500 則訊息。",
            ),
        }
    }
}

/// Read one owned version's private discussion and saved lyric lines.
#[utoipa::path(get, path = "/versions/{version_id}/discussion",
    params(("version_id" = Uuid, Path)),
    responses((status = 200, body = VersionDiscussion), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn get(
    Session(repo): Session,
    path: Id,
) -> Result<Json<VersionDiscussion>, ApiError> {
    Ok(Json(repo.version_discussion(id(path)?).await?))
}

/// Apply one change to the last read revision. Replies do not change resolution.
#[utoipa::path(post, path = "/versions/{version_id}/discussion",
    params(("version_id" = Uuid, Path)), request_body = DiscussionChange,
    responses((status = 200, body = VersionDiscussion), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse), (status = 422, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn change(
    Session(repo): Session,
    path: Id,
    payload: Payload<DiscussionChange>,
) -> Result<Json<VersionDiscussion>, ApiError> {
    Ok(Json(
        repo.change_discussion(id(path)?, body(payload)?).await?,
    ))
}
