//! Authenticated project, song, version and credit routes.
use std::{fmt, marker::PhantomData};

use axum::{
    Json, Router,
    extract::{
        FromRequestParts, Path, Query,
        rejection::{JsonRejection, PathRejection, QueryRejection},
    },
    http::{StatusCode, request::Parts},
    routing::get,
};
use quya_server::{
    domain::{CreditAccount, CreditLedgerEntry, NewVersion, Project, Song, SongVersion},
    repository::{Page, Workspace},
};
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, Visitor, value::MapAccessDeserializer},
};
use utoipa::{
    IntoParams, Modify, OpenApi, ToSchema,
    openapi::security::{Http, HttpAuthScheme, SecurityScheme},
};
use uuid::Uuid;

use crate::{ApiError, AppState, ErrorResponse, authenticated_user};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects", get(projects).post(create_project))
        .route("/projects/{project_id}", get(project))
        .route("/projects/{project_id}/songs", get(songs).post(create_song))
        .route("/songs/{song_id}", get(song))
        .route(
            "/songs/{song_id}/versions",
            get(versions).post(create_version),
        )
        .route("/versions/{version_id}", get(version))
        .route("/credits/balance", get(credit_balance))
        .route("/credits/ledger", get(credit_ledger))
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

type Id = Result<Path<Uuid>, PathRejection>;
// Derived structs also accept positional sequences. Require an object at the
// boundary and forward its entries directly so duplicate fields still fail.
struct JsonObject<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for JsonObject<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = JsonObject<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(JsonObject)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

type Payload<T> = Result<Json<JsonObject<T>>, JsonRejection>;
type ListQuery = Result<Query<Pagination>, QueryRejection>;

fn id(path: Id) -> Result<Uuid, ApiError> {
    path.map(|Path(value)| value)
        .map_err(|_| ApiError::bad_request("资源 ID 应为 UUID"))
}

fn body<T>(payload: Payload<T>) -> Result<T, ApiError> {
    payload
        .map(|Json(JsonObject(value))| value)
        .map_err(|_| ApiError::bad_request("请求体无效"))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
struct Pagination {
    #[param(minimum = 1, maximum = 100, default = 50)]
    limit: Option<u32>,
    #[param(minimum = 0, default = 0)]
    offset: Option<u32>,
}

fn page(query: ListQuery) -> Result<Page, ApiError> {
    let Query(options) = query.map_err(|_| ApiError::bad_request("分页参数无效"))?;
    Page::new(options.limit.unwrap_or(50), options.offset.unwrap_or(0))
        .ok_or_else(|| ApiError::bad_request("limit 应为 1 到 100"))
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
struct CreateSong {
    #[schema(min_length = 1, max_length = 120)]
    title: String,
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

#[utoipa::path(get, path = "/projects/{project_id}", params(("project_id" = Uuid, Path)),
    responses((status = 200, body = Project), (status = 400, body = ErrorResponse), (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
async fn project(Session(repo): Session, path: Id) -> Result<Json<Project>, ApiError> {
    Ok(Json(repo.project(id(path)?).await?))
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
    paths(projects, create_project, project, songs, create_song, song, versions, create_version, version,
        credit_balance, credit_ledger),
    components(schemas(CreateProject, CreateSong, NewVersion, Project, Song, SongVersion,
        CreditAccount, CreditLedgerEntry)),
    modifiers(&BearerAuth)
)]
pub(super) struct CatalogDoc;
