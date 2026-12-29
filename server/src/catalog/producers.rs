//! Authenticated conversations with 半句.
use axum::{
    Json, Router,
    http::StatusCode,
    routing::{get, post},
};
use quya_server::{
    producers::{ProducerError, ProducerSession, ProducerSummary},
    providers::MockProvider,
};
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

use super::Session;
use crate::input::{Id, ListQuery, Pagination, Payload, body, id, page};
use crate::{ApiError, AppState, ErrorResponse};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/producers", get(list))
        .route("/producers/chat", post(chat))
        .route("/producers/{id}", get(detail))
        .route("/producers/{id}/directions", post(directions))
}

impl From<ProducerError> for ApiError {
    fn from(error: ProducerError) -> Self {
        match error {
            ProducerError::Database(err) => err.into(),
            ProducerError::InvalidMessage => {
                Self::bad_request("请填写 1 到 2000 个字符，不能含空字符")
            }
            ProducerError::Full => Self::bad_request("已聊满 32 轮，请开始新对话"),
            ProducerError::Changed => Self::new(
                StatusCode::CONFLICT,
                "conversation_changed",
                "对话已更新，请刷新后重试",
            ),
            ProducerError::Unavailable => Self::new(
                StatusCode::BAD_GATEWAY,
                "producer_unavailable",
                "半句暂时无法回应，请稍后重试",
            ),
            ProducerError::InvalidOutput => Self::new(
                StatusCode::BAD_GATEWAY,
                "invalid_producer_output",
                "半句返回的内容不完整，请重试",
            ),
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ProducerChat {
    /// 首次发送时省略，续聊时传回上一次响应中的 session_id。
    session_id: Option<Uuid>,
    #[schema(min_length = 1, max_length = 2000)]
    message: String,
}

/// 最近更新的对话在前。
#[utoipa::path(get, path = "/producers", params(Pagination),
    responses((status = 200, body = [ProducerSummary]), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn list(
    Session(repo): Session,
    query: ListQuery,
) -> Result<Json<Vec<ProducerSummary>>, ApiError> {
    Ok(Json(repo.producer_sessions(page(query)?).await?))
}

/// 恢复已保存的消息与当前方案。
#[utoipa::path(get, path = "/producers/{id}", params(("id" = Uuid, Path)),
    responses((status = 200, body = ProducerSession), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn detail(
    Session(repo): Session,
    path: Id,
) -> Result<Json<ProducerSession>, ApiError> {
    Ok(Json(repo.producer_session(id(path)?).await?))
}

/// 发起或继续对话，每次成功发送都会清空旧方案。
#[utoipa::path(post, path = "/producers/chat", request_body = ProducerChat,
    responses((status = 200, body = ProducerSession), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse), (status = 502, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn chat(
    Session(repo): Session,
    payload: Payload<ProducerChat>,
) -> Result<Json<ProducerSession>, ApiError> {
    let input = body(payload)?;
    Ok(Json(
        repo.producer_chat(&MockProvider, input.session_id, &input.message)
            .await?,
    ))
}

/// 基于完整对话生成三套方案。无需请求体。
#[utoipa::path(post, path = "/producers/{id}/directions", params(("id" = Uuid, Path)),
    responses((status = 200, body = ProducerSession), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse),
        (status = 409, body = ErrorResponse), (status = 502, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn directions(
    Session(repo): Session,
    path: Id,
) -> Result<Json<ProducerSession>, ApiError> {
    Ok(Json(
        repo.producer_directions(&MockProvider, id(path)?).await?,
    ))
}
