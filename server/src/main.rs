mod config;

use std::error::Error;

use axum::{Json, Router, extract::Request, routing::get};
use config::Config;
use serde::Serialize;
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;
use utoipa::{OpenApi, ToSchema};

#[derive(Serialize, ToSchema)]
struct Health {
    #[schema(example = "ok")]
    status: &'static str,
    service: &'static str,
    version: &'static str,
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

#[derive(OpenApi)]
#[openapi(paths(health), components(schemas(Health)))]
struct ApiDoc;

fn app() -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/openapi.json", get(async || Json(ApiDoc::openapi())))
        .layer(TraceLayer::new_for_http().make_span_with(|request: &Request| {
            tracing::info_span!("http", method = %request.method(), path = request.uri().path())
        }))
}

fn main() -> Result<(), Box<dyn Error>> {
    let config = Config::load()?;
    tracing_subscriber::fmt()
        .with_env_filter(config.log_filter)
        .init();
    run(config.bind_addr)?;
    Ok(())
}

#[tokio::main]
async fn run(addr: std::net::SocketAddr) -> std::io::Result<()> {
    let listener = TcpListener::bind(addr).await?;
    tracing::info!(address = %listener.local_addr()?, "曲芽音乐 API 已启动");
    axum::serve(listener, app())
        .with_graceful_shutdown(async {
            if let Err(error) = tokio::signal::ctrl_c().await {
                tracing::error!(%error, "无法监听退出信号");
            }
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::{StatusCode, header::CONTENT_TYPE},
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    async fn get_json(path: &str) -> Value {
        let request = Request::builder().uri(path).body(Body::empty()).unwrap();
        let response = app().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        let body = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
        serde_json::from_slice(&body).unwrap()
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
}
