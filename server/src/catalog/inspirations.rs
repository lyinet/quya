//! Private inspiration inbox. Media entries hold a note, transcript or link.
use axum::{
    Json, Router,
    extract::Query,
    http::StatusCode,
    routing::{get, post},
};
use quya_server::{
    domain::Inspiration,
    providers::{InspirationAnalysis, InspirationAnalyzer, MockProvider},
};
use serde::{Deserialize, Deserializer};
use utoipa::{
    IntoParams, Modify, ToSchema,
    openapi::{OpenApi, RefOr, Schema},
};

use super::Session;
use crate::input::{Id, ListQuery, Payload, body, id, pagination};
use crate::{ApiError, AppState, ErrorResponse};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/inspirations", get(list).post(create))
        .route(
            "/inspirations/{id}",
            get(detail).patch(update).delete(delete),
        )
        .route("/inspirations/{id}/analyze", post(analyze))
}

// Accept a string identifier only. Serde's default enum format also accepts {"text": null}.
#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "snake_case", field_identifier)]
enum InspirationKind {
    Text,
    Voice,
    Photo,
    Story,
    Humming,
    Ambient,
    Video,
    Dream,
    Diary,
}

impl InspirationKind {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Voice => "voice",
            Self::Photo => "photo",
            Self::Story => "story",
            Self::Humming => "humming",
            Self::Ambient => "ambient",
            Self::Video => "video",
            Self::Dream => "dream",
            Self::Diary => "diary",
        }
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct NewInspiration {
    kind: InspirationKind,
    #[schema(min_length = 1, max_length = 10000)]
    content: String,
    /// 每个标签 1 到 32 个字符，不能含逗号或控制字符。按首次出现顺序去重。
    #[serde(default)]
    #[schema(max_items = 12)]
    tags: Vec<String>,
}

// A missing PATCH field means "keep". Explicit null must not silently do the same.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateInspiration {
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    kind: Option<InspirationKind>,
    #[serde(default, deserialize_with = "present")]
    #[schema(min_length = 1, max_length = 10000, nullable = false)]
    content: Option<String>,
    /// 每个标签 1 到 32 个字符，不能含逗号或控制字符。空数组清空所有标签。
    #[serde(default, deserialize_with = "present")]
    #[schema(max_items = 12, nullable = false)]
    tags: Option<Vec<String>>,
}

// utoipa-gen 5.5.0 emits maxProperties for #[schema(min_properties = 1)].
pub(super) struct PatchSchema;

impl Modify for PatchSchema {
    fn modify(&self, doc: &mut OpenApi) {
        if let Some(RefOr::T(Schema::Object(schema))) = doc
            .components
            .as_mut()
            .and_then(|c| c.schemas.get_mut("UpdateInspiration"))
        {
            schema.min_properties = Some(1);
        }
    }
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
pub(super) struct InspirationQuery {
    /// 正文或标签包含的文字，按字面匹配
    #[param(max_length = 200)]
    q: Option<String>,
    kind: Option<InspirationKind>,
    /// 完整标签，区分大小写
    #[param(max_length = 32)]
    tag: Option<String>,
    #[param(minimum = 1, maximum = 100, default = 50)]
    limit: Option<u32>,
    #[param(minimum = 0, default = 0)]
    offset: Option<u32>,
}

fn content(raw: &str) -> Result<&str, ApiError> {
    let value = raw.trim();
    if !(1..=10_000).contains(&value.chars().count()) || value.contains('\0') {
        return Err(ApiError::bad_request(
            "灵感内容应为 1 到 10000 个字符，不能含空字符",
        ));
    }
    Ok(value)
}

fn tag(raw: &str) -> Result<&str, ApiError> {
    let value = raw.trim();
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

fn tags(raw: &[String]) -> Result<Vec<String>, ApiError> {
    if raw.len() > 12 {
        return Err(ApiError::bad_request("每条灵感最多 12 个标签"));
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

#[utoipa::path(post, path = "/inspirations", request_body = NewInspiration,
    responses((status = 201, body = Inspiration), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn create(
    Session(repo): Session,
    payload: Payload<NewInspiration>,
) -> Result<(StatusCode, Json<Inspiration>), ApiError> {
    let input = body(payload)?;
    let idea = repo
        .create_inspiration(
            input.kind.as_str(),
            content(&input.content)?,
            &tags(&input.tags)?,
        )
        .await?;
    Ok((StatusCode::CREATED, Json(idea)))
}

#[utoipa::path(get, path = "/inspirations", params(InspirationQuery),
    responses((status = 200, body = [Inspiration]), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn list(
    Session(repo): Session,
    query: ListQuery<InspirationQuery>,
) -> Result<Json<Vec<Inspiration>>, ApiError> {
    let Query(filter) = query.map_err(|_| ApiError::bad_request("灵感查询参数无效"))?;
    let q = filter.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    if q.is_some_and(|q| q.chars().count() > 200 || q.contains('\0')) {
        return Err(ApiError::bad_request("搜索词最多 200 个字符，不能含空字符"));
    }
    let items = repo
        .inspirations(
            filter.kind.as_ref().map(InspirationKind::as_str),
            filter.tag.as_deref().map(tag).transpose()?,
            q,
            pagination(filter.limit, filter.offset)?,
        )
        .await?;
    Ok(Json(items))
}

#[utoipa::path(get, path = "/inspirations/{id}", params(("id" = Uuid, Path)),
    responses((status = 200, body = Inspiration), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn detail(
    Session(repo): Session,
    path: Id,
) -> Result<Json<Inspiration>, ApiError> {
    Ok(Json(repo.inspiration(id(path)?).await?))
}

/// 仅修改传入的字段，传入空数组可清空标签。
#[utoipa::path(patch, path = "/inspirations/{id}", params(("id" = Uuid, Path)), request_body = UpdateInspiration,
    responses((status = 200, body = Inspiration), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn update(
    Session(repo): Session,
    path: Id,
    payload: Payload<UpdateInspiration>,
) -> Result<Json<Inspiration>, ApiError> {
    let input = body(payload)?;
    if input.kind.is_none() && input.content.is_none() && input.tags.is_none() {
        return Err(ApiError::bad_request("请至少修改一项内容"));
    }
    let idea = repo
        .update_inspiration(
            id(path)?,
            input.kind.as_ref().map(InspirationKind::as_str),
            input.content.as_deref().map(content).transpose()?,
            input.tags.as_deref().map(tags).transpose()?.as_deref(),
        )
        .await?;
    Ok(Json(idea))
}

#[utoipa::path(delete, path = "/inspirations/{id}", params(("id" = Uuid, Path)),
    responses((status = 204, description = "已删除"), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn delete(Session(repo): Session, path: Id) -> Result<StatusCode, ApiError> {
    repo.delete_inspiration(id(path)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// 模拟分类与情绪识别，不修改原始记录。
#[utoipa::path(post, path = "/inspirations/{id}/analyze", params(("id" = Uuid, Path)),
    responses((status = 200, body = InspirationAnalysis), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn analyze(
    Session(repo): Session,
    path: Id,
) -> Result<Json<InspirationAnalysis>, ApiError> {
    let idea = repo.inspiration(id(path)?).await?;
    let analysis = MockProvider
        .analyze(&idea)
        .await
        .map_err(|_| ApiError::internal())?;
    Ok(Json(analysis))
}
