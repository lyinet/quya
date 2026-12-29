use axum::http::StatusCode as S;
use serde_json::json;
use uuid::Uuid;

use super::catalog::{request, request_with_method as call};
use super::{user, with_database};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

const ROOT: &str = "/api/inspirations";

#[test]
fn inspiration_openapi_describes_filters_and_protected_writes() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let filters = doc["paths"][ROOT]["get"]["parameters"].as_array().unwrap();
    for name in ["q", "kind", "tag", "limit", "offset"] {
        assert!(
            filters
                .iter()
                .any(|p| p["name"] == name && p["in"] == "query")
        );
    }
    for (suffix, method, status) in [
        ("/{id}", "patch", "200"),
        ("/{id}", "delete", "204"),
        ("/{id}/analyze", "post", "200"),
    ] {
        let op = &doc["paths"][format!("{ROOT}{suffix}")][method];
        assert_eq!(op["security"], json!([{"bearerAuth": []}]));
        for code in [status, "400", "401", "404"] {
            assert!(op["responses"][code].is_object());
        }
    }
    let schemas = &doc["components"]["schemas"];
    for schema in [
        "Inspiration",
        "InspirationAnalysis",
        "NewInspiration",
        "UpdateInspiration",
    ] {
        assert!(schemas[schema]["properties"].is_object(), "{schema}");
    }
    assert_eq!(schemas["UpdateInspiration"]["minProperties"], 1);
    assert!(schemas["UpdateInspiration"].get("maxProperties").is_none());
    assert_eq!(
        schemas["InspirationKind"]["enum"],
        json!([
            "text", "voice", "photo", "story", "humming", "ambient", "video", "dream", "diary"
        ])
    );
}

#[tokio::test]
async fn inspiration_crud_analysis_and_user_isolation() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 300).unwrap();
        let second = issue_token(&state, other, "access", 300).unwrap();
        let refresh = issue_token(&state, owner, "refresh", 300).unwrap();
        let app = app_with_state(state);
        let data = json!({
            "kind":"story",
            "content":"  失眠的夜\n听着雨  ",
            "tags":["  雨 ", "雨", "故事"]
        });
        let idea = request(&app, &access, ROOT, Some(data.clone()), S::CREATED).await;
        assert_eq!(idea["user_id"], owner.to_string());
        assert_eq!(idea["content"], "失眠的夜\n听着雨");
        assert_eq!(idea["tags"], json!(["雨", "故事"]));
        let path = format!("{ROOT}/{}", idea["id"].as_str().unwrap());
        let analyze = format!("{path}/analyze");
        for token in ["", &refresh] {
            request(&app, token, ROOT, None, S::UNAUTHORIZED).await;
            request(&app, token, ROOT, Some(data.clone()), S::UNAUTHORIZED).await;
        }
        for (method, target, payload) in [
            ("GET", &path, None),
            ("PATCH", &path, Some(json!({"content":"覆盖"}))),
            ("POST", &analyze, None),
            ("DELETE", &path, None),
        ] {
            for token in ["", &refresh] {
                call(
                    &app,
                    token,
                    method,
                    target,
                    payload.clone(),
                    S::UNAUTHORIZED,
                )
                .await;
            }
            call(&app, &second, method, target, payload, S::NOT_FOUND).await;
        }
        assert_eq!(request(&app, &second, ROOT, None, S::OK).await, json!([]));
        let by_tag = format!("{ROOT}?q=%E9%9B%A8");
        assert_eq!(
            request(&app, &second, &by_tag, None, S::OK).await,
            json!([])
        );
        for _ in 0..2 {
            assert_eq!(
                call(&app, &access, "POST", &analyze, None, S::OK).await,
                json!({"category":"叙事片段", "emotion":"忧伤", "mock":true})
            );
        }
        assert_eq!(request(&app, &access, &path, None, S::OK).await, idea);
        let edit = json!({"kind":"voice","content":"  录音  "});
        let updated = call(&app, &access, "PATCH", &path, Some(edit), S::OK).await;
        assert_eq!(updated["content"], "录音");
        assert_eq!(updated["tags"], idea["tags"]);
        assert_eq!(updated["created_at"], idea["created_at"]);
        assert_ne!(updated["updated_at"], idea["updated_at"]);
        let tags = call(
            &app,
            &access,
            "PATCH",
            &path,
            Some(json!({"tags":["欢快"]})),
            S::OK,
        )
        .await;
        assert_eq!(tags["kind"], "voice");
        assert_eq!(tags["content"], "录音");
        assert_eq!(
            call(&app, &access, "POST", &analyze, None, S::OK).await,
            json!({"category":"声音素材", "emotion":"喜悦", "mock":true})
        );
        let cleared = call(
            &app,
            &access,
            "PATCH",
            &path,
            Some(json!({"tags":[]})),
            S::OK,
        )
        .await;
        assert_eq!(cleared["tags"], json!([]));
        assert_eq!(request(&app, &access, &path, None, S::OK).await, cleared);
        call(&app, &access, "DELETE", &path, None, S::NO_CONTENT).await;
        call(&app, &access, "DELETE", &path, None, S::NOT_FOUND).await;
        request(&app, &access, &path, None, S::NOT_FOUND).await;
        assert_eq!(request(&app, &access, ROOT, None, S::OK).await, json!([]));
    })
    .await;
}

#[tokio::test]
async fn inspiration_search_combines_literal_content_tags_kind_and_paging() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let token = issue_token(&state, owner, "access", 300).unwrap();
        let app = app_with_state(state);
        let a = request(
            &app,
            &token,
            ROOT,
            Some(json!({"kind":"photo","content":"日落 100%_A","tags":["sea","Warm Light"]})),
            S::CREATED,
        )
        .await;
        let b = request(
            &app,
            &token,
            ROOT,
            Some(json!({"kind":"text","content":"Sea 海风","tags":["日落","seaside"]})),
            S::CREATED,
        )
        .await;
        let c = request(
            &app,
            &token,
            ROOT,
            Some(json!({"kind":"photo","content":"山谷"})),
            S::CREATED,
        )
        .await;
        assert_eq!(c["tags"], json!([]));
        for (query, expected) in [
            ("", json!([c, b, a])),
            ("limit=1&offset=1", json!([b])),
            ("q=SEA", json!([b, a])),
            ("q=%E6%97%A5%E8%90%BD", json!([b, a])),
            ("q=warm+light&tag=sea&kind=photo", json!([a])),
            ("q=%25", json!([a])),
            ("q=_", json!([a])),
            ("tag=sea", json!([a])),
            ("tag=SEA", json!([])),
            ("tag=sea&kind=text", json!([])),
            ("kind=photo&limit=1&offset=1", json!([a])),
            ("q=sea+warm", json!([])),
        ] {
            assert_eq!(
                request(&app, &token, &format!("{ROOT}?{query}"), None, S::OK).await,
                expected,
                "{query}"
            );
        }
    })
    .await;
}

#[tokio::test]
async fn inspiration_rejects_invalid_input_without_modifying_data() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let token = issue_token(&state, owner, "access", 300).unwrap();
        let app = app_with_state(state);
        let initial = request(
            &app,
            &token,
            ROOT,
            Some(json!({"kind":"text","content":"原文"})),
            S::CREATED,
        )
        .await;
        let path = format!("{ROOT}/{}", initial["id"].as_str().unwrap());
        for invalid in [
            json!({}),
            json!(["text", "说明", []]),
            json!({"kind":"other","content":"原文"}),
            json!({"kind":{"text":null},"content":"原文"}),
            json!({"kind":"text","content":"　 "}),
            json!({"kind":"text","content":"a\0b"}),
            json!({"kind":"story","content":"字".repeat(10001)}),
            json!({"kind":"text","content":"原文","user_id":owner}),
            json!({"kind":"text","content":"原文","tags":[" "]}),
            json!({"kind":"text","content":"原文","tags":["x,y"]}),
            json!({"kind":"text","content":"原文","tags":["长".repeat(33)]}),
            json!({"kind":"text","content":"原文","tags":vec!["标签";13]}),
            json!({"kind":"text","content":"原文","tags":null}),
        ] {
            request(&app, &token, ROOT, Some(invalid.clone()), S::BAD_REQUEST).await;
            call(&app, &token, "PATCH", &path, Some(invalid), S::BAD_REQUEST).await;
        }
        for invalid in [
            json!({"kind":null,"tags":["不应写入"]}),
            json!({"content":null,"kind":"voice"}),
            json!({"tags":null,"content":"不应写入"}),
        ] {
            call(&app, &token, "PATCH", &path, Some(invalid), S::BAD_REQUEST).await;
        }
        for suffix in [
            "/invalid",
            "?limit=0",
            "?limit=101",
            "?offset=-1",
            "?q=%00",
            "?kind=bad",
            "?tag=+",
            "?user_id=123",
            &format!("?q={}", "x".repeat(201)),
        ] {
            request(
                &app,
                &token,
                &format!("{ROOT}{suffix}"),
                None,
                S::BAD_REQUEST,
            )
            .await;
        }
        assert_eq!(
            request(&app, &token, ROOT, None, S::OK).await,
            json!([initial])
        );
    })
    .await;
}

#[tokio::test]
async fn inspiration_unicode_limits_and_all_kinds_round_trip() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let token = issue_token(&state, owner, "access", 300).unwrap();
        let app = app_with_state(state);
        let content = "🌱".repeat(10_000);
        let tags: Vec<_> = (0..12)
            .map(|i| format!("{i:02}{}", "🎧".repeat(30)))
            .collect();
        let data = json!({"kind":"text", "content":content, "tags":tags});
        let idea = request(&app, &token, ROOT, Some(data), S::CREATED).await;
        assert_eq!(idea["content"], content);
        assert_eq!(idea["tags"], json!(tags));
        let path = format!("{ROOT}/{}", idea["id"].as_str().unwrap());
        let query = format!("{ROOT}?q={}", "%F0%9F%8C%B1".repeat(200));
        assert_eq!(
            request(&app, &token, &query, None, S::OK).await,
            json!([idea])
        );
        for kind in [
            "voice", "photo", "story", "humming", "ambient", "video", "dream", "diary",
        ] {
            let edit = json!({"kind":kind});
            let updated = call(&app, &token, "PATCH", &path, Some(edit), S::OK).await;
            assert_eq!(updated["kind"], kind);
            assert_eq!(updated["content"], content);
            assert_eq!(updated["tags"], idea["tags"]);
            let filter = format!("{ROOT}?kind={kind}");
            assert_eq!(
                request(&app, &token, &filter, None, S::OK).await,
                json!([updated])
            );
        }
    })
    .await;
}
