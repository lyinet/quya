use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode as S},
};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

use super::{
    catalog::{request, request_with_method},
    drafts::{save, start},
    user, with_database,
};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

async fn read(app: &Router, method: &str, token: &str, status: S) -> Value {
    let req = Request::builder()
        .uri("/api/shared")
        .method(method)
        .header("x-quya-share", token)
        .body(Body::empty())
        .unwrap();
    let result = app.clone().oneshot(req).await.unwrap();
    assert_eq!(result.status(), status);
    assert_eq!(result.headers()["cache-control"], "private, no-store");
    if method == "HEAD" {
        return Value::Null;
    }
    serde_json::from_slice(&to_bytes(result.into_body(), 65536).await.unwrap()).unwrap()
}

#[tokio::test]
async fn share_management_requires_auth_and_anonymous_routes_are_read_only() {
    let app = app_with_state(AppState::unconfigured());
    let doc = json!(ApiDoc::openapi());
    let routes = &doc["paths"];
    for (path, method) in [
        ("/api/shares/{scope}/{id}", "post"),
        ("/api/shares/{scope}/{id}", "get"),
        ("/api/shares/{id}", "delete"),
    ] {
        assert_eq!(routes[path][method]["security"], json!([{"bearerAuth":[]}]));
        let url = path
            .replace("{scope}", "version")
            .replace("{id}", &Uuid::nil().to_string());
        request_with_method(
            &app,
            "",
            &method.to_uppercase(),
            &url,
            None,
            S::UNAUTHORIZED,
        )
        .await;
    }
    assert!(routes["/api/shared"]["get"].get("security").is_none());
    for method in ["POST", "PUT", "DELETE", "PATCH"] {
        request_with_method(&app, "", method, "/api/shared", None, S::METHOD_NOT_ALLOWED).await;
    }
    let missing = request(&app, "", "/api/shared", None, S::NOT_FOUND).await;
    assert_eq!(read(&app, "GET", "invalid", S::NOT_FOUND).await, missing);
    read(&app, "HEAD", "invalid", S::NOT_FOUND).await;
}

#[tokio::test]
async fn owner_links_roundtrip_and_stop_at_expiry_or_revocation() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let body = start(&app, &a).await;
        let draft = save(
            &app,
            &a,
            &format!("/api/drafts/{}", Uuid::new_v4()),
            &body,
            S::OK,
        )
        .await;
        for (scope, field) in [("project", "project_id"), ("version", "version_id")] {
            let url = format!("/api/shares/{scope}/{}", draft[field].as_str().unwrap());
            let create = || Some(json!({"expires_in_seconds":3600}));
            request(&app, &b, &url, create(), S::NOT_FOUND).await;
            request(&app, &b, &url, None, S::NOT_FOUND).await;
            let result = request(&app, &a, &url, create(), S::CREATED).await;
            let secret = result["token"].as_str().unwrap();
            let id: Uuid = result["link"]["id"].as_str().unwrap().parse().unwrap();
            let hash: Vec<u8> =
                sqlx::query_scalar("SELECT token_hash FROM share_links WHERE id=$1")
                    .bind(id)
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert!(
                hash == ring::digest::digest(&ring::digest::SHA256, secret.as_bytes()).as_ref()
            );
            let list = request(&app, &a, &url, None, S::OK).await;
            assert!(list == json!([result["link"]]) && !list.to_string().contains(secret));
            let revoke = format!("/api/shares/{id}");
            request_with_method(&app, &b, "DELETE", &revoke, None, S::NOT_FOUND).await;
            read(&app, "HEAD", secret, S::NO_CONTENT).await;
            let page = read(&app, "GET", secret, S::OK).await;
            assert_eq!(page["versions"][0]["sections"], body["sections"]);
            assert!(page["expires_in_ms"].as_i64().unwrap() > 0);
            assert!(!page.to_string().contains(&owner.to_string()));
            if scope == "version" {
                sqlx::query("UPDATE share_links SET expires_at=clock_timestamp() WHERE id=$1")
                    .bind(id)
                    .execute(&db)
                    .await
                    .unwrap();
            } else {
                request_with_method(&app, &a, "DELETE", &revoke, None, S::NO_CONTENT).await;
            }
            read(&app, "GET", secret, S::NOT_FOUND).await;
            read(&app, "HEAD", secret, S::NOT_FOUND).await;
            assert_eq!(request(&app, &a, &url, None, S::OK).await, json!([]));
        }
    })
    .await;
}
