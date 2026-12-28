//! Administrator-only relay configuration. Re-read the role on every request.
use axum::{
    Json, Router,
    extract::FromRequestParts,
    http::{StatusCode, request::Parts},
    routing::{get, post},
};
use quya_server::{
    channels::{ChannelError, CreateChannel, CreateModel, Route, UpdateChannel, UpdateModel},
    domain::{Channel, ChannelModel},
    repository::Channels,
};
use serde::Deserialize;
use utoipa::{OpenApi, ToSchema};
use uuid::Uuid;

use crate::{
    ApiError, AppState, ChannelSettings, ErrorResponse, bearer_token, decode_user_id,
    input::{Id, ListQuery, Pagination, Payload, body, id, page},
};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels", get(list_channels).post(create_channel))
        .route("/channels/route", post(select_route))
        .route(
            "/channels/{channel_id}",
            get(channel).patch(update_channel).delete(delete_channel),
        )
        .route("/channels/{channel_id}/health", post(check_health))
        .route(
            "/channels/{channel_id}/models",
            get(models).post(create_model),
        )
        .route(
            "/channels/{channel_id}/models/{model_id}",
            get(model).patch(update_model).delete(delete_model),
        )
}

struct Admin {
    repo: Channels,
    settings: ChannelSettings,
}

impl FromRequestParts<AppState> for Admin {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let user_id = decode_user_id(state, bearer_token(&parts.headers)?, "access")?;
        let is_admin: Option<bool> = sqlx::query_scalar("SELECT is_admin FROM users WHERE id=$1")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?;
        match is_admin {
            None => Err(ApiError::unauthorized()),
            Some(false) => Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "forbidden",
                "需要管理员权限",
            )),
            Some(true) => Ok(Self {
                repo: Channels(state.db.clone()),
                settings: state.channels.clone(),
            }),
        }
    }
}

impl From<ChannelError> for ApiError {
    fn from(error: ChannelError) -> Self {
        match error {
            ChannelError::Invalid(message) => Self::bad_request(message),
            ChannelError::Conflict => Self::new(
                StatusCode::CONFLICT,
                "channel_conflict",
                "渠道或模型名称重复，或渠道仍有任务引用",
            ),
            ChannelError::Stale => Self::new(
                StatusCode::CONFLICT,
                "stale_check",
                "渠道已变更，请重新检查",
            ),
            ChannelError::Crypto => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "channel_key_unavailable",
                "渠道密钥不可用",
            ),
            ChannelError::Database(error) => error.into(),
        }
    }
}

#[utoipa::path(get, path="/channels", params(Pagination),
    responses((status=200, body=[Channel]), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn list_channels(admin: Admin, query: ListQuery) -> Result<Json<Vec<Channel>>, ApiError> {
    Ok(Json(admin.repo.list(page(query)?).await?))
}

#[utoipa::path(post, path="/channels", request_body=CreateChannel,
    responses((status=201, body=Channel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=409, body=ErrorResponse), (status=503, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn create_channel(
    admin: Admin,
    payload: Payload<CreateChannel>,
) -> Result<(StatusCode, Json<Channel>), ApiError> {
    let channel = admin
        .repo
        .create_channel(body(payload)?, admin.settings.cipher.as_deref())
        .await?;
    Ok((StatusCode::CREATED, Json(channel)))
}

#[utoipa::path(get, path="/channels/{channel_id}", params(("channel_id" = Uuid, Path)),
    responses((status=200, body=Channel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn channel(admin: Admin, path: Id) -> Result<Json<Channel>, ApiError> {
    Ok(Json(admin.repo.get(id(path)?).await?))
}

#[utoipa::path(patch, path="/channels/{channel_id}", params(("channel_id" = Uuid, Path)), request_body=UpdateChannel,
    responses((status=200, body=Channel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse), (status=409, body=ErrorResponse), (status=503, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn update_channel(
    admin: Admin,
    path: Id,
    payload: Payload<UpdateChannel>,
) -> Result<Json<Channel>, ApiError> {
    Ok(Json(
        admin
            .repo
            .update_channel(id(path)?, body(payload)?, admin.settings.cipher.as_deref())
            .await?,
    ))
}

#[utoipa::path(delete, path="/channels/{channel_id}", params(("channel_id" = Uuid, Path)),
    responses((status=204), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse), (status=409, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn delete_channel(admin: Admin, path: Id) -> Result<StatusCode, ApiError> {
    admin.repo.delete_channel(id(path)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Probe the upstream model list and persist the result without returning the upstream body.
#[utoipa::path(post, path="/channels/{channel_id}/health", params(("channel_id" = Uuid, Path)),
    responses((status=200, body=Channel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse), (status=409, body=ErrorResponse), (status=503, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn check_health(admin: Admin, path: Id) -> Result<Json<Channel>, ApiError> {
    Ok(Json(
        admin
            .repo
            .check_health(
                id(path)?,
                admin.settings.cipher.as_deref(),
                admin.settings.allow_loopback,
            )
            .await?,
    ))
}

#[utoipa::path(get, path="/channels/{channel_id}/models", params(("channel_id" = Uuid, Path), Pagination),
    responses((status=200, body=[ChannelModel]), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn models(
    admin: Admin,
    path: Id,
    query: ListQuery,
) -> Result<Json<Vec<ChannelModel>>, ApiError> {
    Ok(Json(admin.repo.models(id(path)?, page(query)?).await?))
}

#[utoipa::path(post, path="/channels/{channel_id}/models", params(("channel_id" = Uuid, Path)), request_body=CreateModel,
    responses((status=201, body=ChannelModel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse), (status=409, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn create_model(
    admin: Admin,
    path: Id,
    payload: Payload<CreateModel>,
) -> Result<(StatusCode, Json<ChannelModel>), ApiError> {
    let result = admin.repo.create_model(id(path)?, body(payload)?).await?;
    Ok((StatusCode::CREATED, Json(result)))
}

type ModelPath = Id<(Uuid, Uuid)>;

#[utoipa::path(get, path="/channels/{channel_id}/models/{model_id}", params(("channel_id" = Uuid, Path), ("model_id" = Uuid, Path)),
    responses((status=200, body=ChannelModel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn model(admin: Admin, path: ModelPath) -> Result<Json<ChannelModel>, ApiError> {
    let (channel, model) = id(path)?;
    Ok(Json(admin.repo.model(channel, model).await?))
}

#[utoipa::path(patch, path="/channels/{channel_id}/models/{model_id}", params(("channel_id" = Uuid, Path), ("model_id" = Uuid, Path)), request_body=UpdateModel,
    responses((status=200, body=ChannelModel), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse), (status=409, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn update_model(
    admin: Admin,
    path: ModelPath,
    payload: Payload<UpdateModel>,
) -> Result<Json<ChannelModel>, ApiError> {
    let (channel, model) = id(path)?;
    Ok(Json(
        admin
            .repo
            .update_model(channel, model, body(payload)?)
            .await?,
    ))
}

#[utoipa::path(delete, path="/channels/{channel_id}/models/{model_id}", params(("channel_id" = Uuid, Path), ("model_id" = Uuid, Path)),
    responses((status=204), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn delete_model(admin: Admin, path: ModelPath) -> Result<StatusCode, ApiError> {
    let (channel, model) = id(path)?;
    admin.repo.delete_model(channel, model).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct RouteRequest {
    capabilities: Vec<String>,
}

/// Select one enabled model matching all requested capabilities, without creating a job.
#[utoipa::path(post, path="/channels/route", request_body=RouteRequest,
    responses((status=200, body=Route), (status=400, body=ErrorResponse), (status=401, body=ErrorResponse), (status=403, body=ErrorResponse), (status=404, body=ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn select_route(
    admin: Admin,
    payload: Payload<RouteRequest>,
) -> Result<Json<Route>, ApiError> {
    admin
        .repo
        .select_route(&body(payload)?.capabilities)
        .await?
        .map(Json)
        .ok_or_else(ApiError::not_found)
}

#[derive(OpenApi)]
#[openapi(
    paths(
        list_channels,
        create_channel,
        channel,
        update_channel,
        delete_channel,
        check_health,
        models,
        create_model,
        model,
        update_model,
        delete_model,
        select_route
    ),
    components(schemas(
        Channel,
        ChannelModel,
        CreateChannel,
        UpdateChannel,
        CreateModel,
        UpdateModel,
        Route,
        RouteRequest
    ))
)]
pub(super) struct AdminDoc;
