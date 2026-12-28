use std::sync::Arc;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{
        HeaderMap, Request,
        header::{AUTHORIZATION, CONTENT_TYPE},
    },
    routing::get,
};
use quya_server::{
    channels::ChannelCipher,
    repository::{Channels, Page},
};
use serde_json::{Value, json};
use sqlx::{PgPool, migrate::Migrate};
use tokio::net::TcpListener;
use tower::ServiceExt;
use uuid::Uuid;

use super::{user, with_database, with_schema};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

const ROOT: &str = "/api/admin/channels";
const SELECT: &str = "/api/admin/channels/route";

fn cipher() -> Arc<ChannelCipher> {
    Arc::new(ChannelCipher::from_hex(&hex::encode(rand::random::<[u8; 32]>())).unwrap())
}

struct Client {
    app: Router,
    token: String,
}

impl Client {
    fn new(state: &AppState, id: Uuid) -> Self {
        Self {
            app: app_with_state(state.clone()),
            token: issue_token(state, id, "access", 300).unwrap(),
        }
    }

    async fn admin(db: &PgPool) -> Self {
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.channels.cipher = Some(cipher());
        Self::new(&state, admin_id(db).await)
    }

    async fn call(&self, method: &str, path: &str, data: Value, status: u16) -> Value {
        let mut req = Request::builder().uri(path).method(method);
        if !self.token.is_empty() {
            req = req.header(AUTHORIZATION, format!("Bearer {}", self.token));
        }
        let body = if data.is_null() {
            Body::empty()
        } else {
            req = req.header(CONTENT_TYPE, "application/json");
            Body::from(data.to_string())
        };
        let response = self
            .app
            .clone()
            .oneshot(req.body(body).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), status, "{method} {path}");
        let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
        if status == 204 {
            assert!(bytes.is_empty());
            return Value::Null;
        }
        let raw = std::str::from_utf8(&bytes).unwrap();
        assert!(!raw.contains("api_key_ciphertext") && !raw.contains("\"api_key\""));
        if let Some(value) = data["api_key"].as_str().filter(|v| !v.is_empty()) {
            assert!(!raw.contains(value));
        }
        let result: Value = serde_json::from_slice(&bytes).unwrap();
        if status >= 400 {
            assert!(result["error"]["code"].is_string());
            assert!(result["error"]["message"].is_string());
        }
        result
    }

    async fn get(&self, path: &str) -> Value {
        self.call("GET", path, Value::Null, 200).await
    }

    async fn create(&self, name: &str, priority: i32) -> String {
        let input = json!({
            "name": name,
            "base_url": "https://example.test",
            "enabled": true,
            "priority": priority
        });
        let result = self.call("POST", ROOT, input, 201).await;
        assert!(result["api_key_masked"].is_null());
        format!("{ROOT}/{}", result["id"].as_str().unwrap())
    }

    async fn model(&self, channel: &str, name: &str, caps: &[&str]) -> String {
        let path = format!("{channel}/models");
        let result = self
            .call(
                "POST",
                &path,
                json!({"model":name,"capabilities":caps}),
                201,
            )
            .await;
        assert_eq!(result["enabled"], true);
        format!("{path}/{}", result["id"].as_str().unwrap())
    }
}

async fn admin_id(db: &PgPool) -> Uuid {
    let id = user(db).await;
    sqlx::query("UPDATE users SET is_admin=true WHERE id=$1")
        .bind(id)
        .execute(db)
        .await
        .unwrap();
    id
}

#[test]
fn openapi_admin_endpoints_require_bearer_and_separate_write_only_credentials() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let mut count = 0;
    for (path, item) in doc["paths"].as_object().unwrap() {
        if path.starts_with(ROOT) {
            for operation in item.as_object().unwrap().values() {
                assert_eq!(operation["security"], json!([{"bearerAuth":[]}]));
                for status in ["401", "403"] {
                    assert!(operation["responses"][status].is_object());
                }
                count += 1;
            }
        }
    }
    assert_eq!(count, 12);
    let schemas = &doc["components"]["schemas"];
    for schema in ["CreateChannel", "UpdateChannel"] {
        assert_eq!(schemas[schema]["properties"]["api_key"]["writeOnly"], true);
    }
    assert!(schemas["Channel"]["properties"]["api_key_masked"].is_object());
    assert!(schemas["Channel"]["properties"].get("api_key").is_none());
    assert!(!doc.to_string().contains("api_key_ciphertext"));
}

#[tokio::test]
async fn admin_guards_every_operation_and_revocation_takes_effect_immediately() {
    with_database(|db| async move {
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let id = admin_id(&db).await;
        let mut client = Client::new(&state, id);
        let unprivileged = Client::new(&state, user(&db).await);
        let channel = format!("{ROOT}/{}", Uuid::new_v4());
        let models = format!("{channel}/models");
        let model = format!("{models}/{}", Uuid::new_v4());
        for (path, methods) in [
            (ROOT, "GET POST"),
            (SELECT, "POST"),
            (&channel, "GET PATCH DELETE"),
            (&format!("{channel}/health"), "POST"),
            (&models, "GET POST"),
            (&model, "GET PATCH DELETE"),
        ] {
            for method in methods.split_whitespace() {
                unprivileged.call(method, path, json!({}), 403).await;
            }
        }
        assert_eq!(client.get(ROOT).await, json!([]));
        sqlx::query("UPDATE users SET is_admin=false WHERE id=$1")
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
        client.call("GET", ROOT, Value::Null, 403).await;
        client.token = issue_token(&state, id, "refresh", 300).unwrap();
        client.call("GET", ROOT, Value::Null, 401).await;
        client.token.clear();
        client.call("GET", ROOT, Value::Null, 401).await;
    })
    .await;
}

#[tokio::test]
async fn channel_crud_encrypts_masks_rotates_and_clears_without_leaking_on_errors() {
    with_database(|db| async move {
        let id = admin_id(&db).await;
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let missing = Client::new(&state, id);
        let value = Uuid::new_v4().to_string();
        let input =
            json!({"name":"  渠道  ","base_url":"https://example.test/v1/","api_key":value});
        missing.call("POST", ROOT, input.clone(), 503).await;
        assert_eq!(missing.get(ROOT).await, json!([]));
        state.channels.cipher = Some(cipher());
        let api = Client::new(&state, id);
        let created = api.call("POST", ROOT, input.clone(), 201).await;
        let channel = Uuid::parse_str(created["id"].as_str().unwrap()).unwrap();
        let path = format!("{ROOT}/{channel}");
        assert_eq!(created["name"], "渠道");
        assert_eq!(created["enabled"], false);
        assert_eq!(created["priority"], 0);
        assert_eq!(created["weight"], 1);
        assert_eq!(created["health_status"], "unknown");
        assert!(created["checked_at"].is_null());
        assert_eq!(created["base_url"], "https://example.test/v1");
        assert_eq!(created["api_key_masked"], "********");
        assert_eq!(api.get(&path).await, created);
        assert_eq!(missing.get(ROOT).await, json!([created]));
        let ciphertext = || {
            sqlx::query_scalar::<_, Vec<u8>>("SELECT api_key_ciphertext FROM channels WHERE id=$1")
                .bind(channel)
                .fetch_one(&db)
        };
        let first = ciphertext().await.unwrap();
        assert!(!first.windows(value.len()).any(|w| w == value.as_bytes()));
        api.call("POST", ROOT, input, 409).await;
        api.call("GET", &format!("{ROOT}?limit=0"), Value::Null, 400)
            .await;
        api.call("GET", &format!("{ROOT}/invalid"), Value::Null, 400)
            .await;
        for invalid in [
            json!({"weight":0}),
            json!({"name":" "}),
            json!({"api_key":"********"}),
            json!({"clear_api_key":true,"api_key":value}),
            json!({"health_status":"healthy"}),
            json!({"base_url":"https://other.test"}),
            json!({"base_url":"https://example.test?q"}),
            json!([]),
        ] {
            api.call("PATCH", &path, invalid, 400).await;
        }
        let updated = api
            .call(
                "PATCH",
                &path,
                json!({"enabled":true,"priority":20,"weight":7,"name":"新渠道"}),
                200,
            )
            .await;
        assert_eq!(updated["enabled"], true);
        assert_eq!(updated["weight"], 7);
        assert_eq!(updated["priority"], 20);
        assert_eq!(api.get(&path).await, updated);
        assert!(first == ciphertext().await.unwrap());
        let next = Uuid::new_v4().to_string();
        api.call(
            "PATCH",
            &path,
            json!({"api_key":next,"base_url":"https://other.test"}),
            200,
        )
        .await;
        assert!(first != ciphertext().await.unwrap());
        let health = format!("{path}/health");
        missing.call("POST", &health, Value::Null, 503).await;
        state.channels.cipher = Some(cipher());
        Client::new(&state, id)
            .call("POST", &health, Value::Null, 503)
            .await;
        let cleared = api
            .call("PATCH", &path, json!({"clear_api_key":true}), 200)
            .await;
        assert!(cleared["api_key_masked"].is_null());
        assert!(
            sqlx::query_scalar::<_, bool>(
                "SELECT api_key_ciphertext IS NULL FROM channels WHERE id=$1"
            )
            .bind(channel)
            .fetch_one(&db)
            .await
            .unwrap()
        );
        api.call("DELETE", &path, Value::Null, 204).await;
        api.call("GET", &path, Value::Null, 404).await;
        api.call("DELETE", &path, Value::Null, 404).await;
        assert_eq!(api.get(ROOT).await, json!([]));
    })
    .await;
}

#[tokio::test]
async fn model_crud_scopes_ids_validates_atomically_and_routes_all_tags_on_one_model() {
    with_database(|db| async move {
        let api = Client::admin(&db).await;
        let a = api.create("A", 10).await;
        let b = api.create("B", 3).await;
        let am = format!("{a}/models");
        let bm = format!("{b}/models");
        for caps in [
            json!([]),
            json!(["music", "music"]),
            json!(["image", "unknown"]),
            json!(["persona"]),
        ] {
            api.call(
                "POST",
                &am,
                json!({"model":"test","capabilities":caps}),
                400,
            )
            .await;
        }
        assert_eq!(api.get(&am).await, json!([]));
        let first = api.model(&a, "one", &["music", "continue"]).await;
        api.model(&a, "two", &["music", "persona"]).await;
        api.call(
            "POST",
            &am,
            json!({"model":"two","capabilities":["text"]}),
            409,
        )
        .await;
        let other = api
            .model(&b, "fallback", &["music", "continue", "persona"])
            .await;
        let foreign = first.replace(&am, &bm);
        for method in ["GET", "PATCH", "DELETE"] {
            api.call(method, &foreign, json!({"enabled":false}), 404)
                .await;
        }
        let need = json!({"capabilities":["music","continue","persona"]});
        let fallback = api.call("POST", SELECT, need.clone(), 200).await;
        assert_eq!(fallback["model"], "fallback");
        assert!(fallback.get("base_url").is_none());
        let before = api.get(&first).await;
        api.call(
            "PATCH",
            &first,
            json!({"model":"lost","capabilities":[]}),
            400,
        )
        .await;
        assert_eq!(api.get(&first).await, before);
        let change = json!({
            "model": "renamed", "weight": 3, "priority": 7,
            "capabilities": ["persona", "music", "continue"]
        });
        let updated = api.call("PATCH", &first, change, 200).await;
        assert_eq!(updated["id"], before["id"]);
        assert_eq!(
            updated["capabilities"],
            json!(["continue", "music", "persona"])
        );
        assert_eq!(api.get(&format!("{am}?limit=1")).await, json!([updated]));
        assert_eq!(api.get(&first).await, updated);
        let winner = api.call("POST", SELECT, need.clone(), 200).await;
        assert_eq!(winner["model"], "renamed");
        assert_eq!(winner["model_priority"], 7);
        assert_eq!(winner["model_weight"], 3);
        api.call("PATCH", &first, json!({"enabled":false}), 200)
            .await;
        assert_eq!(api.call("POST", SELECT, need.clone(), 200).await, fallback);
        api.call("PATCH", &b, json!({"enabled":false}), 200).await;
        api.call("POST", SELECT, need.clone(), 404).await;
        api.call(
            "PATCH",
            &first,
            json!({"enabled":true,"capabilities":["video","inpaint"]}),
            200,
        )
        .await;
        api.call("POST", SELECT, need, 404).await;
        api.call("POST", SELECT, json!({"capabilities":["inpaint"]}), 200)
            .await;
        api.call("POST", SELECT, json!({"capabilities":[]}), 400)
            .await;
        api.call("DELETE", &first, Value::Null, 204).await;
        api.call("GET", &first, Value::Null, 404).await;
        api.call("DELETE", &b, Value::Null, 204).await;
        api.call("GET", &other, Value::Null, 404).await;
        api.call("GET", &bm, Value::Null, 404).await;
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM channel_capabilities")
                .fetch_one(&db)
                .await
                .unwrap(),
            2
        );
        let channel_id = Uuid::parse_str(a.rsplit('/').next().unwrap()).unwrap();
        sqlx::query("INSERT INTO generation_jobs (user_id,channel_id,kind) VALUES ($1,$2,'music')")
            .bind(user(&db).await)
            .bind(channel_id)
            .execute(&db)
            .await
            .unwrap();
        api.call("DELETE", &a, Value::Null, 409).await;
        assert_eq!(api.get(&am).await.as_array().unwrap().len(), 1);
    })
    .await;
}

#[tokio::test]
async fn candidate_order_and_pagination_follow_persisted_channel_and_model_settings() {
    with_database(|db| async move {
        let api = Client::admin(&db).await;
        let a = api.create("A", 5).await;
        let b = api.create("B", 5).await;
        let c = api.create("C", -1).await;
        api.model(&a, "light", &["text"]).await;
        let heavy = api.model(&a, "heavy", &["text"]).await;
        let preferred = api.model(&b, "preferred", &["text"]).await;
        let last = api.model(&c, "last", &["text"]).await;
        api.call("PATCH", &a, json!({"weight": 2}), 200).await;
        api.call("PATCH", &heavy, json!({"weight": 9}), 200).await;
        api.call("PATCH", &preferred, json!({"priority": 1}), 200)
            .await;
        api.call("PATCH", &last, json!({"priority": 100}), 200)
            .await;
        let repo = Channels(db);
        let ordered = async || {
            repo.candidates(&["text".into()])
                .await
                .unwrap()
                .into_iter()
                .map(|r| r.model)
                .collect::<Vec<_>>()
        };
        assert_eq!(ordered().await, ["preferred", "heavy", "light", "last"]);
        assert_eq!(
            api.get(&format!("{ROOT}?limit=1&offset=1")).await[0]["name"],
            "B"
        );
        let need = json!({"capabilities":["text"]});
        assert_eq!(
            api.call("POST", SELECT, need.clone(), 200).await["model"],
            "preferred"
        );
        api.call("PATCH", &preferred, json!({"priority": 0}), 200)
            .await;
        assert_eq!(ordered().await, ["heavy", "light", "preferred", "last"]);
        api.call("PATCH", &c, json!({"priority": 6}), 200).await;
        assert_eq!(api.get(&format!("{ROOT}?limit=1")).await[0]["name"], "C");
        assert_eq!(api.call("POST", SELECT, need, 200).await["model"], "last");
    })
    .await;
}

async fn before_channels(db: &PgPool) -> sqlx::migrate::Migrator {
    let migrations = sqlx::migrate!("./migrations");
    let mut conn = db.acquire().await.unwrap();
    conn.ensure_migrations_table().await.unwrap();
    for migration in migrations.iter().take_while(|m| m.version < 5) {
        conn.apply(migration).await.unwrap();
    }
    migrations
}

#[tokio::test]
async fn legacy_urls_are_redacted_and_excluded_from_routing_until_repaired() {
    with_schema(|db| async move {
        let migrations = before_channels(&db).await;
        let marker = Uuid::new_v4().to_string();
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO channels (name,base_url,enabled) VALUES ('legacy',$1,true) RETURNING id",
        )
        .bind(format!("https://example.test/v1?legacy={marker}"))
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO channel_capabilities (channel_id,model,capability)
             VALUES ($1,'old','text')",
        )
        .bind(id)
        .execute(&db)
        .await
        .unwrap();
        migrations.run(&db).await.unwrap();
        let api = Client::admin(&db).await;
        let path = format!("{ROOT}/{id}");
        let need = json!({"capabilities":["text"]});
        assert!(!api.get(ROOT).await.to_string().contains(&marker));
        let detail = api.get(&path).await;
        assert!(!detail.to_string().contains(&marker));
        assert!(detail["base_url"] == "");
        api.call("POST", SELECT, need.clone(), 404).await;
        api.call("PATCH", &path, json!({"enabled":true}), 400).await;
        api.call("PATCH", &path, json!({"api_key":Uuid::new_v4()}), 400)
            .await;
        let failed = api
            .call("POST", &format!("{path}/health"), Value::Null, 200)
            .await;
        assert_eq!(failed["health_status"], "unhealthy");
        assert!(!failed.to_string().contains(&marker));
        let fixed = api
            .call(
                "PATCH",
                &path,
                json!({"base_url":"https://example.test/v1"}),
                200,
            )
            .await;
        assert_eq!(fixed["health_status"], "unknown");
        assert_eq!(api.call("POST", SELECT, need, 200).await["model"], "old");
        let repo = Channels(db);
        assert!(
            repo.create("unsafe", "https://user@example.test")
                .await
                .is_err()
        );
    })
    .await;
}

#[tokio::test]
async fn a_feature_alone_does_not_make_an_incomplete_model_routable() {
    with_database(|db| async move {
        let repo = Channels(db.clone());
        let api = Client::admin(&db).await;
        let path = api.create("legacy", 10).await;
        let id = Uuid::parse_str(path.rsplit('/').next().unwrap()).unwrap();
        repo.add_capability(id, "old", "inpaint", &json!({}))
            .await
            .unwrap();
        let need = json!({"capabilities":["inpaint"]});
        api.call("POST", SELECT, need.clone(), 404).await;
        repo.add_capability(id, "old", "image", &json!({}))
            .await
            .unwrap();
        assert_eq!(api.call("POST", SELECT, need, 200).await["model"], "old");
    })
    .await;
}

#[tokio::test]
async fn clearing_an_absent_key_cannot_reenable_an_unhealthy_route() {
    with_database(|db| async move {
        let api = Client::admin(&db).await;
        let path = api.create("disabled upstream", 1).await;
        api.model(&path, "one", &["text"]).await;
        api.call("PATCH", &path, json!({"base_url":"http://127.0.0.1"}), 200)
            .await;
        let failed = api
            .call("POST", &format!("{path}/health"), Value::Null, 200)
            .await;
        assert_eq!(failed["health_status"], "unhealthy");
        let unchanged = api
            .call("PATCH", &path, json!({"clear_api_key":true}), 200)
            .await;
        assert_eq!(unchanged["health_status"], "unhealthy");
        assert_eq!(unchanged["checked_at"], failed["checked_at"]);
        api.call("POST", SELECT, json!({"capabilities":["text"]}), 404)
            .await;
    })
    .await;
}

#[tokio::test]
async fn upgrade_preserves_legacy_model_capability_ids_and_params_on_rename() {
    with_schema(|db| async move {
        let migrations = before_channels(&db).await;
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO channels (name,base_url,enabled)
             VALUES ('legacy','https://example.test',true) RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let cap = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO channel_capabilities (id,channel_id,model,capability,params)
             VALUES ($1,$2,'model','music',$3), (gen_random_uuid(),$2,'model','continue','{}')",
        )
        .bind(cap)
        .bind(id)
        .bind(json!({"seconds":60}))
        .execute(&db)
        .await
        .unwrap();
        migrations.run(&db).await.unwrap();
        let repo = Channels(db.clone());
        let rows = repo.models(id, Page::new(10, 0).unwrap()).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].capabilities, ["continue", "music"]);
        assert!(rows[0].enabled && repo.get(id).await.unwrap().enabled);
        let change = serde_json::from_value(json!({
            "model":"new","capabilities":["music","persona"]
        }))
        .unwrap();
        let model = repo.update_model(id, rows[0].id, change).await.unwrap();
        assert_eq!(model.capabilities, ["music", "persona"]);
        let caps = repo.capabilities(id).await.unwrap();
        assert_eq!(caps.len(), 2);
        assert_eq!(caps[0].id, cap);
        assert_eq!(caps[0].model, "new");
        assert_eq!(caps[0].params, json!({"seconds":60}));
        assert!(
            repo.select_route(&["continue".into()])
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            repo.select_route(&["persona".into()])
                .await
                .unwrap()
                .unwrap()
                .model_id,
            model.id
        );
    })
    .await;
}

#[tokio::test]
async fn health_uses_authenticated_get_blocks_redirects_and_filters_failed_channels() {
    use axum::{http::StatusCode, response::Redirect};
    use std::sync::atomic::{AtomicUsize, Ordering};

    with_database(|db| async move {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let value = Uuid::new_v4().to_string();
        let expected = format!("Bearer {value}");
        let hits = Arc::new(AtomicUsize::new(0));
        let total = hits.clone();
        let mock = Router::new()
            .route(
                "/v1/models",
                get(move |headers: HeaderMap| async move {
                    total.fetch_add(1, Ordering::SeqCst);
                    let authorized = headers
                        .get(AUTHORIZATION)
                        .is_some_and(|v| v.as_bytes() == expected.as_bytes());
                    (
                        if authorized {
                            StatusCode::OK
                        } else {
                            StatusCode::UNAUTHORIZED
                        },
                        expected,
                    )
                }),
            )
            .route(
                "/redirect/models",
                get(async || Redirect::temporary("/v1/models")),
            );
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        let id = admin_id(&db).await;
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.channels.cipher = Some(cipher());
        let restricted = Client::new(&state, id);
        state.channels.allow_loopback = true;
        let api = Client::new(&state, id);
        let created = api
            .call(
                "POST",
                ROOT,
                json!({
                    "name":"mock","base_url":format!("{base}/v1"),"enabled":true,"api_key":value
                }),
                201,
            )
            .await;
        let path = format!("{ROOT}/{}", created["id"].as_str().unwrap());
        let health = format!("{path}/health");
        api.model(&path, "music", &["music"]).await;
        let need = json!({"capabilities":["music"]});
        let blocked = restricted.call("POST", &health, Value::Null, 200).await;
        assert_eq!(blocked["health_status"], "unhealthy");
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        api.call("POST", SELECT, need.clone(), 404).await;
        let ok = api.call("POST", &health, Value::Null, 200).await;
        assert_eq!(ok["health_status"], "healthy");
        assert!(ok["checked_at"].is_string());
        assert!(!ok.to_string().contains(&value));
        assert_eq!(ok, api.get(&path).await);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        api.call("POST", SELECT, need.clone(), 200).await;
        let reset = api
            .call("PATCH", &path, json!({"api_key":Uuid::new_v4()}), 200)
            .await;
        assert_eq!(reset["health_status"], "unknown");
        assert!(reset["checked_at"].is_null());
        let failed = api.call("POST", &health, Value::Null, 200).await;
        assert_eq!(failed["health_status"], "unhealthy");
        assert!(!failed.to_string().contains(&value));
        api.call("POST", SELECT, need, 404).await;
        api.call(
            "PATCH",
            &path,
            json!({"clear_api_key":true,"base_url":format!("{base}/redirect")}),
            200,
        )
        .await;
        let redirect = api.call("POST", &health, Value::Null, 200).await;
        assert_eq!(redirect["health_status"], "unhealthy");
        assert_eq!(hits.load(Ordering::SeqCst), 2);
        server.abort();
    })
    .await;
}

#[tokio::test]
async fn probe_in_flight_cannot_overwrite_new_channel_settings() {
    use std::sync::Arc;
    use tokio::sync::Notify;
    with_database(|db| async move {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let started = Arc::new(Notify::new());
        let finish = Arc::new(Notify::new());
        let (signal, wait) = (started.clone(), finish.clone());
        let mock = Router::new().route(
            "/models",
            get(move || async move {
                signal.notify_one();
                wait.notified().await;
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        let repo = Channels(db.clone());
        let channel = repo.create("mock", &base).await.unwrap();
        let task =
            tokio::spawn(async move { Channels(db).check_health(channel.id, None, true).await });
        tokio::time::timeout(std::time::Duration::from_secs(3), started.notified())
            .await
            .unwrap();
        repo.update_channel(
            channel.id,
            serde_json::from_value(json!({"base_url":"https://example.test"})).unwrap(),
            None,
        )
        .await
        .unwrap();
        finish.notify_one();
        assert!(matches!(
            task.await.unwrap(),
            Err(quya_server::channels::ChannelError::Stale)
        ));
        assert_eq!(repo.get(channel.id).await.unwrap().health_status, "unknown");
        server.abort();
    })
    .await;
}
