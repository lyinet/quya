//! Owner management and a separate, credential-free read endpoint.
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    middleware::map_response,
    response::Response,
    routing::{delete, get},
};
use quya_server::shares::{
    CreatedShare, ShareDuration, ShareLink, ShareScope, SharedLyrics, check_share, shared_lyrics,
};
use uuid::Uuid;

use super::Session;
use crate::{
    ApiError, AppState, ErrorResponse,
    input::{Id, Payload, body, id},
};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/shares/{scope}/{id}", get(list).post(create))
        .route("/shares/{id}", delete(revoke))
        .route("/shared", get(read).head(check))
        .layer(map_response(no_cache))
}

async fn no_cache(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    headers.insert("x-robots-tag", "noindex, nofollow".parse().unwrap());
    response
}

/// Create a read-only link. The opaque token is returned exactly once.
#[utoipa::path(post, path = "/shares/{scope}/{id}",
    params(("scope" = ShareScope, Path), ("id" = Uuid, Path)), request_body = ShareDuration,
    responses((status = 201, body = CreatedShare), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn create(
    Session(repo): Session,
    path: Id<(ShareScope, Uuid)>,
    input: Payload<ShareDuration>,
) -> Result<(StatusCode, Json<CreatedShare>), ApiError> {
    let (scope, id) = id(path)?;
    let duration = body(input).map_err(|_| {
        ApiError::bad_request(
            "Choose 1 second to 30 days. / 有效期为 1 秒至 30 天。 / 有效期為 1 秒至 30 天。",
        )
    })?;
    Ok((
        StatusCode::CREATED,
        Json(repo.create_share(scope, id, duration).await?),
    ))
}

/// List active links for an owned project or version without tokens or hashes.
#[utoipa::path(get, path = "/shares/{scope}/{id}",
    params(("scope" = ShareScope, Path), ("id" = Uuid, Path)),
    responses((status = 200, body = [ShareLink]), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn list(
    Session(repo): Session,
    path: Id<(ShareScope, Uuid)>,
) -> Result<Json<Vec<ShareLink>>, ApiError> {
    let (scope, id) = id(path)?;
    Ok(Json(repo.share_links(scope, id).await?))
}

/// Immediately remove one owned grant.
#[utoipa::path(delete, path = "/shares/{id}", params(("id" = Uuid, Path)),
    responses((status = 204), (status = 400, body = ErrorResponse),
        (status = 401, body = ErrorResponse), (status = 404, body = ErrorResponse)),
    security(("bearerAuth" = [])))]
pub(super) async fn revoke(Session(repo): Session, path: Id) -> Result<StatusCode, ApiError> {
    repo.revoke_share(id(path)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn token(headers: &HeaderMap) -> Result<&str, ApiError> {
    let mut values = headers.get_all("x-quya-share").iter();
    let one = values.next().and_then(|h| h.to_str().ok());
    one.filter(|_| values.next().is_none())
        .ok_or_else(ApiError::not_found)
}

/// Anonymous read. Invalid, expired and revoked links all return the same 404.
#[utoipa::path(get, path = "/shared", params(("X-Quya-Share" = String, Header)),
    responses((status = 200, body = SharedLyrics), (status = 404, body = ErrorResponse)))]
pub(super) async fn read(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<SharedLyrics>, ApiError> {
    Ok(Json(shared_lyrics(&state.db, token(&headers)?).await?))
}

/// Check whether an open read-only page may still display its contents.
#[utoipa::path(head, path = "/shared", params(("X-Quya-Share" = String, Header)),
    responses((status = 204), (status = 404)))]
pub(super) async fn check(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    check_share(&state.db, token(&headers)?).await?;
    Ok(StatusCode::NO_CONTENT)
}
