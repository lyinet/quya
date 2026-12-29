use axum::http::StatusCode as S;
use quya_server::{
    producers::ProducerError,
    providers::{Generated, LlmProvider, MockProvider, ProviderError, ProviderResult},
    repository::Workspace,
};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    catalog::{request, request_with_method},
    user, with_database,
};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

const CHAT: &str = "/api/producers/chat";
const LIST: &str = "/api/producers";

#[test]
fn producer_openapi_describes_chat_and_three_directions() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    for (path, method) in [
        (CHAT, "post"),
        (LIST, "get"),
        ("/api/producers/{id}", "get"),
        ("/api/producers/{id}/directions", "post"),
    ] {
        let operation = &doc["paths"][path][method];
        assert_eq!(operation["security"], json!([{"bearerAuth":[]}]));
        if path != LIST {
            assert_eq!(
                operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/ProducerSession"
            );
        }
    }
    let schemas = &doc["components"]["schemas"];
    assert_eq!(schemas["ProducerChat"]["required"], json!(["message"]));
    let directions = &schemas["ProducerSession"]["properties"]["directions"];
    assert_eq!(directions["minItems"], 3);
    assert_eq!(directions["maxItems"], 3);
    assert_eq!(
        schemas["Direction"]["required"].as_array().unwrap().len(),
        6
    );
}

#[tokio::test]
async fn producer_api_persists_turns_proposes_three_and_invalidates_stale_cards() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state.clone());
        let chat = request(
            &app,
            &access,
            CHAT,
            Some(json!({"message":"  想写一首回到故乡的歌　"})),
            S::OK,
        )
        .await;
        let id = chat["session_id"].as_str().unwrap();
        let path = format!("{LIST}/{id}");
        let generate = format!("{path}/directions");
        assert_eq!(
            chat["messages"][0],
            json!({"role":"user","content":"想写一首回到故乡的歌"})
        );
        assert_eq!(chat["messages"][1]["role"], "assistant");
        assert!(
            chat["messages"][1]["content"]
                .as_str()
                .unwrap()
                .contains("故乡")
        );
        assert!(chat["directions"].is_null());
        assert!(chat.get("user_id").is_none());

        let propose = || request_with_method(&app, &access, "POST", &generate, None, S::OK);
        let first = propose().await;
        let cards = first["directions"].as_array().unwrap();
        assert_eq!(cards.len(), 3);
        for (i, card) in cards.iter().enumerate() {
            assert_eq!(card.as_object().unwrap().len(), 6);
            for key in ["title", "genre", "mood", "vocals", "perspective"] {
                assert!(!card[key].as_str().unwrap().trim().is_empty());
                assert!(cards[..i].iter().all(|prev| prev[key] != card[key]));
            }
            assert!(!card["instruments"].as_array().unwrap().is_empty());
        }
        assert_eq!(first, propose().await);
        let restored = app_with_state(state);
        assert_eq!(request(&restored, &access, &path, None, S::OK).await, first);
        let second = request(
            &restored,
            &access,
            CHAT,
            Some(json!({"session_id":id,"message":"想用女声和钢琴"})),
            S::OK,
        )
        .await;
        assert_eq!(second["session_id"], id);
        assert_eq!(second["messages"].as_array().unwrap().len(), 4);
        assert_eq!(second["messages"][1], first["messages"][1]);
        assert_eq!(second["directions"], Value::Null);
        assert_eq!(request(&app, &access, &path, None, S::OK).await, second);
        let revised = propose().await;
        assert_ne!(revised["directions"], first["directions"]);
        assert!(revised["directions"].as_array().unwrap().iter().all(|d| {
            d["vocals"].as_str().unwrap().contains("女声")
                && d["instruments"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("钢琴"))
        }));
        assert_eq!(
            request(&app, &access, LIST, None, S::OK).await,
            json!([{"session_id":id,"topic":"想写一首回到故乡的歌"}])
        );
    })
    .await;
}

#[tokio::test]
async fn producer_api_checks_auth_owner_and_input_before_writes() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let refresh = issue_token(&state, owner, "refresh", 60).unwrap();
        let app = app_with_state(state);
        for invalid in [
            json!({}),
            json!(["hello"]),
            json!({"message":"　 "}),
            json!({"message":"x\0"}),
            json!({"message":"曲".repeat(2001)}),
            json!({"message":"hi","user_id":other}),
            json!({"message":"hi","session_id":"invalid"}),
            json!({"message":"hi","role":"assistant"}),
        ] {
            request(&app, &access, CHAT, Some(invalid), S::BAD_REQUEST).await;
        }
        request(
            &app,
            &access,
            "/api/producers/oops/directions",
            Some(json!({})),
            S::BAD_REQUEST,
        )
        .await;
        assert_eq!(request(&app, &access, LIST, None, S::OK).await, json!([]));
        let session = request(
            &app,
            &access,
            CHAT,
            Some(json!({"message":"春".repeat(2000)})),
            S::OK,
        )
        .await;
        let id = session["session_id"].as_str().unwrap();
        let path = format!("{LIST}/{id}");
        let follow = json!({"session_id":id, "message":"再来一段"});
        for (token, expected) in [
            ("", S::UNAUTHORIZED),
            (&refresh, S::UNAUTHORIZED),
            (&second, S::NOT_FOUND),
        ] {
            request(&app, token, CHAT, Some(follow.clone()), expected).await;
            request(&app, token, &path, None, expected).await;
            request(
                &app,
                token,
                &format!("{path}/directions"),
                Some(json!({})),
                expected,
            )
            .await;
        }
        assert_eq!(request(&app, &second, LIST, None, S::OK).await, json!([]));
        assert_eq!(request(&app, &access, &path, None, S::OK).await, session);
    })
    .await;
}

#[tokio::test]
async fn producer_api_pages_by_last_update_and_keeps_full_sessions_usable() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let send = |body| request(&app, &access, CHAT, Some(body), S::OK);
        let topic = "🎹".repeat(40);
        let start = send(json!({"message":format!("{topic}毕业季")})).await;
        let id = start["session_id"].as_str().unwrap();
        let other = send(json!({"message":"另一首歌"})).await;
        let next = json!({"session_id":id,"message":"再轻快一点"});
        for _ in 1..32 {
            send(next.clone()).await;
        }
        let path = format!("{LIST}/{id}");
        let saved = request_with_method(
            &app,
            &access,
            "POST",
            &format!("{path}/directions"),
            None,
            S::OK,
        )
        .await;
        assert_eq!(saved["messages"].as_array().unwrap().len(), 64);
        assert_eq!(saved["directions"].as_array().unwrap().len(), 3);
        request(&app, &access, CHAT, Some(next), S::BAD_REQUEST).await;
        assert_eq!(request(&app, &access, &path, None, S::OK).await, saved);
        for (offset, expected) in [
            (0, json!([{"session_id":id,"topic":topic}])),
            (
                1,
                json!([{"session_id":other["session_id"],"topic":"另一首歌"}]),
            ),
            (2, json!([])),
        ] {
            let url = format!("{LIST}?limit=1&offset={offset}");
            assert_eq!(request(&app, &access, &url, None, S::OK).await, expected);
        }
        request(
            &app,
            &access,
            &format!("{LIST}?limit=101"),
            None,
            S::BAD_REQUEST,
        )
        .await;
    })
    .await;
}

struct BrokenProvider(Result<String, ProviderError>);
impl LlmProvider for BrokenProvider {
    async fn generate_text(&self, _: &str) -> ProviderResult<String> {
        Ok(Generated {
            output: self.0.clone()?,
            cost_credits: 0,
        })
    }
}

struct ConcurrentTurn<'a>(&'a Workspace, Uuid);
impl LlmProvider for ConcurrentTurn<'_> {
    async fn generate_text(&self, prompt: &str) -> ProviderResult<String> {
        self.0
            .producer_chat(&MockProvider, Some(self.1), "安静一点")
            .await
            .unwrap();
        MockProvider.generate_text(prompt).await
    }
}

#[tokio::test]
async fn producer_rejects_invalid_and_outdated_llm_output_without_overwriting_history() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let repo = Workspace::new(db, owner);
        let first = repo
            .producer_chat(&MockProvider, None, "毕业季")
            .await
            .unwrap();
        let id = first.session_id;
        let saved = repo.producer_directions(&MockProvider, id).await.unwrap();
        // Valid JSON and exactly three typed cards, but the schema forbids an empty band.
        let mut invalid = json!({"directions":saved.directions});
        invalid["directions"][1]["instruments"] = json!([]);
        let broken = BrokenProvider(Ok(invalid.to_string()));
        assert!(matches!(
            repo.producer_directions(&broken, id).await,
            Err(ProducerError::InvalidOutput)
        ));
        let blank = BrokenProvider(Ok(" ".into()));
        assert!(matches!(
            repo.producer_chat(&blank, Some(id), "继续").await,
            Err(ProducerError::InvalidOutput)
        ));
        let timeout = BrokenProvider(Err(ProviderError::Timeout));
        assert!(matches!(
            repo.producer_directions(&timeout, id).await,
            Err(ProducerError::Unavailable)
        ));
        assert!(matches!(
            repo.producer_chat(&timeout, Some(id), "继续").await,
            Err(ProducerError::Unavailable)
        ));
        assert_eq!(
            serde_json::to_value(repo.producer_session(id).await.unwrap()).unwrap(),
            serde_json::to_value(saved).unwrap()
        );
        let slow = ConcurrentTurn(&repo, id);
        assert!(matches!(
            repo.producer_directions(&slow, id).await,
            Err(ProducerError::Changed)
        ));
        assert!(matches!(
            repo.producer_chat(&slow, Some(id), "被抢先的消息").await,
            Err(ProducerError::Changed)
        ));
        let latest = repo.producer_session(id).await.unwrap();
        assert_eq!(latest.messages.len(), 6);
        assert_eq!(latest.messages[4].content, "安静一点");
        assert!(latest.directions.is_none());
    })
    .await;
}
