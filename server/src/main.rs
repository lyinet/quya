mod admin;
mod catalog;
mod config;
mod input;
#[cfg(test)]
mod integration;

use std::{
    error::Error,
    io,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{SaltString, rand_core::OsRng},
};
use axum::{
    Json, Router,
    extract::{Json as ExtractJson, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use quya_server::{
    artifacts::LocalArtifacts,
    jobs::Worker,
    providers::{HealthSimulation, MockProvider, ProviderHealth, ProviderStatusResponse},
};
use serde::{Deserialize, Serialize};
use sqlx::{
    PgPool, Row,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;
use utoipa::{OpenApi, ToSchema};
use uuid::Uuid;

use config::{ChannelSettings, Config};

const ACCESS_TOKEN_SECONDS: u64 = 15 * 60;
const REFRESH_TOKEN_SECONDS: u64 = 30 * 24 * 60 * 60;

#[derive(Clone)]
struct AppState {
    db: PgPool,
    artifacts: LocalArtifacts,
    channels: ChannelSettings,
    jwt_secret: Arc<[u8]>,
}

impl AppState {
    fn new(db: PgPool, jwt_secret: impl Into<String>) -> Self {
        Self {
            db,
            channels: ChannelSettings::default(),
            artifacts: LocalArtifacts::default(),
            jwt_secret: Arc::from(jwt_secret.into().into_bytes()),
        }
    }

    #[cfg(test)]
    fn unconfigured() -> Self {
        Self::new(
            PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new()),
            "unconfigured-test-secret-with-at-least-32-chars",
        )
    }
}

#[derive(Debug, Serialize, ToSchema)]
struct Health {
    #[schema(example = "ok")]
    status: &'static str,
    service: &'static str,
    version: &'static str,
}

#[derive(Debug, Serialize, ToSchema)]
struct User {
    #[schema(value_type = String)]
    id: Uuid,
    email: String,
    display_name: String,
}

#[derive(Debug, Deserialize, ToSchema)]
struct RegisterRequest {
    email: String,
    password: String,
    #[serde(default, alias = "name", alias = "username")]
    display_name: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
struct LoginRequest {
    email: String,
    password: String,
}

#[derive(Debug, Deserialize, ToSchema)]
struct RefreshRequest {
    #[serde(alias = "token")]
    refresh_token: String,
}

#[derive(Debug, Serialize, ToSchema)]
struct AuthResponse {
    user: User,
    access_token: String,
    refresh_token: String,
    token_type: &'static str,
    expires_in: u64,
}

#[derive(Debug, Serialize, ToSchema)]
struct ErrorDetail {
    code: &'static str,
    message: &'static str,
}

#[derive(Debug, Serialize, ToSchema)]
struct ErrorResponse {
    error: ErrorDetail,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: &'static str,
}

impl ApiError {
    const fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
        }
    }

    const fn bad_request(message: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request", message)
    }

    const fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", "认证失败")
    }

    const fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", "请求的资源不存在")
    }

    const fn conflict() -> Self {
        Self::new(StatusCode::CONFLICT, "email_exists", "邮箱已注册")
    }

    const fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            "服务器内部错误",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorResponse {
                error: ErrorDetail {
                    code: self.code,
                    message: self.message,
                },
            }),
        )
            .into_response()
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct Claims {
    sub: String,
    exp: usize,
    iat: usize,
    token_type: String,
}

fn now_seconds() -> Result<u64, ApiError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| ApiError::internal())
}

fn issue_token(
    state: &AppState,
    user_id: Uuid,
    token_type: &str,
    lifetime: u64,
) -> Result<String, ApiError> {
    let now = now_seconds()?;
    let claims = Claims {
        sub: user_id.to_string(),
        iat: now as usize,
        exp: now.saturating_add(lifetime) as usize,
        token_type: token_type.to_owned(),
    };
    encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(&state.jwt_secret),
    )
    .map_err(|_| ApiError::internal())
}

fn issue_auth_response(state: &AppState, user: User) -> Result<AuthResponse, ApiError> {
    Ok(AuthResponse {
        access_token: issue_token(state, user.id, "access", ACCESS_TOKEN_SECONDS)?,
        refresh_token: issue_token(state, user.id, "refresh", REFRESH_TOKEN_SECONDS)?,
        user,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_SECONDS,
    })
}

fn decode_user_id(state: &AppState, token: &str, expected_type: &str) -> Result<Uuid, ApiError> {
    let validation = Validation::new(Algorithm::HS256);
    let data = decode::<Claims>(
        token,
        &DecodingKey::from_secret(&state.jwt_secret),
        &validation,
    )
    .map_err(|_| ApiError::unauthorized())?;
    if data.claims.token_type != expected_type {
        return Err(ApiError::unauthorized());
    }
    Uuid::parse_str(&data.claims.sub).map_err(|_| ApiError::unauthorized())
}

fn bearer_token(headers: &HeaderMap) -> Result<&str, ApiError> {
    let value = headers
        .get(AUTHORIZATION)
        .ok_or_else(ApiError::unauthorized)?;
    let value = value.to_str().map_err(|_| ApiError::unauthorized())?;
    value
        .strip_prefix("Bearer ")
        .filter(|token| !token.is_empty())
        .ok_or_else(ApiError::unauthorized)
}

fn validate_email(email: &str) -> Result<String, ApiError> {
    let normalized = email.trim().to_lowercase();
    let valid = normalized.len() <= 254
        && normalized.contains('@')
        && !normalized.starts_with('@')
        && !normalized.ends_with('@')
        && !normalized.contains(char::is_whitespace);
    if !valid {
        return Err(ApiError::bad_request("邮箱格式无效"));
    }
    Ok(normalized)
}

fn validate_password(password: &str) -> Result<(), ApiError> {
    if !(8..=128).contains(&password.chars().count()) {
        return Err(ApiError::bad_request("密码长度需为 8 到 128 个字符"));
    }
    Ok(())
}

fn hash_password(password: &str) -> Result<String, ApiError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| ApiError::internal())
}

async fn find_user(db: &PgPool, user_id: Uuid) -> Result<Option<User>, ApiError> {
    let row = sqlx::query("SELECT id, email, display_name FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(db)
        .await
        .map_err(|_| ApiError::internal())?;
    row.map(|row| {
        Ok(User {
            id: row.try_get("id").map_err(|_| ApiError::internal())?,
            email: row.try_get("email").map_err(|_| ApiError::internal())?,
            display_name: row
                .try_get("display_name")
                .map_err(|_| ApiError::internal())?,
        })
    })
    .transpose()
}

/// 检查 API 进程是否可用，不访问数据库或外部服务。
#[utoipa::path(
    get, path = "/api/health",
    responses((status = 200, description = "服务正常", body = Health))
)]
async fn health() -> Json<Health> {
    Json(Health {
        status: "ok",
        service: env!("CARGO_PKG_NAME"),
        version: env!("CARGO_PKG_VERSION"),
    })
}

/// Reports only static provider capability state. It never reads credentials,
/// channel configuration or the database.
#[utoipa::path(
    get, path = "/api/providers/status",
    responses((status = 200, description = "Provider status / 供应商状态 / 供應商狀態", body = ProviderStatusResponse))
)]
async fn provider_status() -> Json<ProviderStatusResponse> {
    Json(quya_server::providers::registered_status())
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
struct ProviderCheck {
    simulate: Option<HealthSimulation>,
}

/// Check the offline provider without generating content or reserving credits.
#[utoipa::path(
    get, path = "/api/providers/health",
    params(ProviderCheck),
    responses(
        (status = 200, description = "Connection and models / 连接与模型 / 連線與模型", body = ProviderHealth),
        (status = 400, description = "Invalid check / 检查参数无效 / 檢查參數無效", body = ErrorResponse)
    )
)]
async fn provider_health(
    query: Result<axum::extract::Query<ProviderCheck>, axum::extract::rejection::QueryRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let check = query.map_err(|_| ApiError::bad_request("检查参数无效"))?.0;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(MockProvider.check_health(check.simulate).await),
    ))
}

async fn register(
    State(state): State<AppState>,
    payload: Result<ExtractJson<RegisterRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<AuthResponse>), ApiError> {
    let payload = payload.map_err(|_| ApiError::bad_request("请求体无效"))?.0;
    let email = validate_email(&payload.email)?;
    validate_password(&payload.password)?;
    let password_hash = hash_password(&payload.password)?;
    let display_name = payload
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| email.split('@').next().unwrap_or("曲芽用户").to_owned());
    if display_name.chars().count() > 80 {
        return Err(ApiError::bad_request("昵称不能超过 80 个字符"));
    }
    let user_id = Uuid::new_v4();
    let row = sqlx::query(
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, $3, $4) RETURNING id, email, display_name",
    )
    .bind(user_id)
    .bind(email)
    .bind(password_hash)
    .bind(display_name)
    .fetch_one(&state.db)
    .await
    .map_err(|error| {
        if error.as_database_error().and_then(|error| error.code()).as_deref() == Some("23505") {
            ApiError::conflict()
        } else {
            ApiError::internal()
        }
    })?;
    let user = User {
        id: row.try_get("id").map_err(|_| ApiError::internal())?,
        email: row.try_get("email").map_err(|_| ApiError::internal())?,
        display_name: row
            .try_get("display_name")
            .map_err(|_| ApiError::internal())?,
    };
    Ok((
        StatusCode::CREATED,
        Json(issue_auth_response(&state, user)?),
    ))
}

async fn login(
    State(state): State<AppState>,
    payload: Result<ExtractJson<LoginRequest>, JsonRejection>,
) -> Result<Json<AuthResponse>, ApiError> {
    let payload = payload.map_err(|_| ApiError::bad_request("请求体无效"))?.0;
    let email = validate_email(&payload.email)?;
    let row =
        sqlx::query("SELECT id, email, display_name, password_hash FROM users WHERE email = $1")
            .bind(email)
            .fetch_optional(&state.db)
            .await
            .map_err(|_| ApiError::internal())?
            .ok_or_else(ApiError::unauthorized)?;
    let password_hash: String = row
        .try_get("password_hash")
        .map_err(|_| ApiError::internal())?;
    let parsed_hash = PasswordHash::new(&password_hash).map_err(|_| ApiError::internal())?;
    if Argon2::default()
        .verify_password(payload.password.as_bytes(), &parsed_hash)
        .is_err()
    {
        return Err(ApiError::unauthorized());
    }
    let user = User {
        id: row.try_get("id").map_err(|_| ApiError::internal())?,
        email: row.try_get("email").map_err(|_| ApiError::internal())?,
        display_name: row
            .try_get("display_name")
            .map_err(|_| ApiError::internal())?,
    };
    Ok(Json(issue_auth_response(&state, user)?))
}

async fn authenticated_user(state: &AppState, headers: &HeaderMap) -> Result<User, ApiError> {
    let user_id = decode_user_id(state, bearer_token(headers)?, "access")?;
    find_user(&state.db, user_id)
        .await?
        .ok_or_else(ApiError::unauthorized)
}

async fn me(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<User>, ApiError> {
    Ok(Json(authenticated_user(&state, &headers).await?))
}

async fn refresh(
    State(state): State<AppState>,
    payload: Result<ExtractJson<RefreshRequest>, JsonRejection>,
) -> Result<Json<AuthResponse>, ApiError> {
    let payload = payload.map_err(|_| ApiError::bad_request("请求体无效"))?.0;
    let user_id = decode_user_id(&state, &payload.refresh_token, "refresh")?;
    let user = find_user(&state.db, user_id)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    Ok(Json(issue_auth_response(&state, user)?))
}

async fn not_found() -> ApiError {
    ApiError::not_found()
}

async fn method_not_allowed() -> ApiError {
    ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
        "请求方法不被支持",
    )
}

#[derive(OpenApi)]
#[openapi(
    paths(health, provider_status, provider_health),
    nest((path = "/api", api = catalog::CatalogDoc), (path = "/api/admin", api = admin::AdminDoc)),
    components(schemas(
        Health,
        ProviderStatusResponse,
        quya_server::providers::ProviderStatus,
        ProviderHealth,
        HealthSimulation,
        quya_server::providers::ProviderConnection,
        quya_server::providers::ProviderModel,
        quya_server::providers::ModelCapability,
        User,
        RegisterRequest,
        LoginRequest,
        RefreshRequest,
        AuthResponse,
        ErrorResponse
    ))
)]
struct ApiDoc;

fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/providers/status", get(provider_status))
        .route("/api/providers/health", get(provider_health))
        .route("/api/openapi.json", get(async || Json(ApiDoc::openapi())))
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/me", get(me))
        .route("/api/auth/refresh", post(refresh))
        .nest("/api", catalog::routes())
        .nest("/api/admin", admin::routes())
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
        .layer(TraceLayer::new_for_http().make_span_with(|request: &axum::extract::Request| {
            tracing::info_span!("http", method = %request.method(), path = request.uri().path())
        }))
}

fn app_with_state(state: AppState) -> Router {
    router().with_state(state)
}

#[cfg(test)]
fn app() -> Router {
    app_with_state(AppState::unconfigured())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let config = Config::load()?;
    let Config {
        bind_addr,
        database_url,
        jwt_secret,
        channels,
        log_filter,
    } = config;
    tracing_subscriber::fmt().with_env_filter(log_filter).init();
    run(bind_addr, database_url, jwt_secret, channels).await?;
    Ok(())
}

async fn run(
    bind_addr: std::net::SocketAddr,
    database_url: String,
    jwt_secret: String,
    channels: ChannelSettings,
) -> io::Result<()> {
    let connect_options = database_url
        .parse::<PgConnectOptions>()
        .map_err(|_| io::Error::other("数据库连接配置无效"))?;
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect_with(connect_options)
        .await
        .map_err(|_| io::Error::other("数据库连接失败"))?;
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .map_err(|_| io::Error::other("数据库迁移失败"))?;
    let listener = TcpListener::bind(bind_addr).await?;
    tracing::info!(address = %listener.local_addr()?, "曲芽音乐 API 已启动");
    let state = AppState {
        channels,
        ..AppState::new(pool, jwt_secret)
    };
    let worker = Worker::with_store(state.db.clone(), MockProvider, state.artifacts.clone())
        .with_simulated_progress();
    let server = axum::serve(listener, app_with_state(state)).with_graceful_shutdown(async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::error!(%error, "无法监听退出信号");
        }
    });
    tokio::select! {
        result = server => result,
        _ = worker.run() => Err(io::Error::other("任务队列意外停止")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::{
            Request,
            header::{AUTHORIZATION, CONTENT_TYPE},
        },
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    async fn get_json(path: &str) -> Value {
        let request = Request::builder().uri(path).body(Body::empty()).unwrap();
        let response = app().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        let body = to_bytes(response.into_body(), 256 * 1024).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn lyric_analysis_requires_a_session_before_reading_the_snapshot() {
        let request = Request::post("/api/drafts/analyze")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"sections":["quartz"]}"#))
            .unwrap();
        let response = app().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn health_returns_ok_and_version() {
        let response = get_json("/api/health").await;
        assert_eq!(
            response,
            json!({
                "status": "ok",
                "service": "quya-server",
                "version": env!("CARGO_PKG_VERSION")
            })
        );
    }

    #[tokio::test]
    async fn openapi_describes_health_response() {
        let doc = get_json("/api/openapi.json").await;
        let ok = &doc["paths"]["/api/health"]["get"]["responses"]["200"];
        assert_eq!(
            ok["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/Health"
        );
        let health = &doc["components"]["schemas"]["Health"];
        let required = health["required"].as_array().unwrap();
        for field in ["status", "service", "version"] {
            assert!(required.contains(&json!(field)), "{field} must be required");
            assert_eq!(health["properties"][field]["type"], "string");
        }
    }

    #[tokio::test]
    async fn provider_health_reports_a_fresh_offline_catalog_without_a_session() {
        let path = "/api/providers/health";
        let request = Request::builder().uri(path).body(Body::empty()).unwrap();
        let response = app().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        let report: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(report["latency_ms"].is_u64());
        time::OffsetDateTime::parse(
            report["checked_at"].as_str().unwrap(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        assert_eq!(
            report,
            json!({
                "provider": "mock", "status": "connected", "retryable": false,
                "checked_at": report["checked_at"], "latency_ms": report["latency_ms"],
                "models": [
                    {"id": "mock-music", "capability": "music"},
                    {"id": "mock-text", "capability": "text"},
                    {"id": "mock-image", "capability": "image"}
                ]
            })
        );
        let doc = get_json("/api/openapi.json").await;
        assert_eq!(
            doc["paths"][path]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
                ["$ref"],
            "#/components/schemas/ProviderHealth"
        );
    }

    #[tokio::test]
    async fn provider_health_simulations_are_isolated_and_retry_uses_the_normal_check() {
        let path = "/api/providers/health";
        for (scenario, status, retryable) in [
            ("failure", "failed", true),
            ("timeout", "timeout", true),
            ("empty", "connected", false),
        ] {
            let report = get_json(&format!("{path}?simulate={scenario}")).await;
            assert_eq!(report["status"], status);
            assert_eq!(report["retryable"], retryable);
            assert_eq!(report["models"], json!([]));
            let fresh = get_json(path).await;
            assert_eq!(fresh["status"], "connected");
            assert_eq!(fresh["models"].as_array().unwrap().len(), 3);
        }
        for query in [
            "simulate=unknown",
            "simulate=empty&simulate=timeout",
            "other=1",
        ] {
            let request = Request::builder()
                .uri(format!("{path}?{query}"))
                .body(Body::empty())
                .unwrap();
            assert_eq!(
                app().oneshot(request).await.unwrap().status(),
                StatusCode::BAD_REQUEST
            );
        }
    }

    #[tokio::test]
    async fn provider_status_lists_only_safe_registered_provider_states() {
        let response = get_json("/api/providers/status").await;
        assert_eq!(
            response,
            json!({
                "revision": 1,
                "providers": [
                    {"id": "mock", "status": "available", "enabled": true},
                    {"id": "live", "status": "unconfigured", "enabled": false}
                ]
            })
        );
    }

    #[tokio::test]
    async fn provider_status_is_read_only_and_openapi_describes_it() {
        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            let request = Request::builder()
                .method(method)
                .uri("/api/providers/status")
                .body(Body::empty())
                .unwrap();
            let response = app().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
        }

        let doc = get_json("/api/openapi.json").await;
        let path = &doc["paths"]["/api/providers/status"];
        assert_eq!(path.as_object().unwrap().len(), 1);
        let ok = &path["get"]["responses"]["200"];
        assert_eq!(
            ok["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/ProviderStatusResponse"
        );
        let schemas = &doc["components"]["schemas"];
        let fields = &schemas["ProviderStatusResponse"]["properties"];
        assert_eq!(
            fields["providers"]["items"]["$ref"],
            "#/components/schemas/ProviderStatus"
        );
        assert_eq!(
            schemas["ProviderStatus"]["properties"]["enabled"]["type"],
            "boolean"
        );
    }

    #[tokio::test]
    async fn method_not_allowed_uses_the_unified_error_response() {
        let request = Request::builder()
            .method("POST")
            .uri("/api/auth/me")
            .body(Body::empty())
            .unwrap();
        let response = app().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        let body = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({
                "error": {
                    "code": "method_not_allowed",
                    "message": "请求方法不被支持"
                }
            })
        );
    }

    #[tokio::test]
    async fn auth_flow_register_login_me_and_refresh() {
        integration::with_database(auth_flow).await;
    }

    async fn auth_flow(pool: PgPool) {
        let password = Uuid::new_v4().to_string();
        let email = format!("s2-{}@example.test", Uuid::new_v4());
        let state = AppState::new(pool, Uuid::new_v4().to_string());
        let service = app_with_state(state);
        let register = Request::builder()
            .method("POST")
            .uri("/api/auth/register")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::to_vec(
                    &json!({"email": email, "password": password, "display_name": "测试用户"}),
                )
                .unwrap(),
            ))
            .unwrap();
        let response = service.clone().oneshot(register).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let registered: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        let user_id = registered["user"]["id"].as_str().unwrap().to_owned();
        let access_token = registered["access_token"].as_str().unwrap().to_owned();
        let refresh_token = registered["refresh_token"].as_str().unwrap().to_owned();

        let login = Request::builder()
            .method("POST")
            .uri("/api/auth/login")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({"email": email, "password": password})).unwrap(),
            ))
            .unwrap();
        let response = service.clone().oneshot(login).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let logged_in: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(logged_in["user"]["id"], user_id);

        let me = Request::builder()
            .uri("/api/auth/me")
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .body(Body::empty())
            .unwrap();
        let response = service.clone().oneshot(me).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let current: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(current["id"], user_id);

        let refresh = Request::builder()
            .method("POST")
            .uri("/api/auth/refresh")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({"refresh_token": refresh_token})).unwrap(),
            ))
            .unwrap();
        let response = service.oneshot(refresh).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let refreshed: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_ne!(refreshed["access_token"], Value::Null);
        assert_ne!(refreshed["refresh_token"], Value::Null);
    }
}
