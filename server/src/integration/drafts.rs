mod reuse;

use axum::{Router, http::StatusCode as S};
use quya_server::{domain::NewVersion, repository::Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    catalog::{request, request_with_method},
    user, with_database,
};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

const LIST: &str = "/api/drafts";
const CHAT: &str = "/api/producers/chat";

pub(super) async fn start(app: &Router, auth: &str) -> Value {
    let chat = request(
        app,
        auth,
        CHAT,
        Some(json!({"message":"A toy observatory"})),
        S::OK,
    )
    .await;
    let id = chat["session_id"].as_str().unwrap();
    let cards = request_with_method(
        app,
        auth,
        "POST",
        &format!("/api/producers/{id}/directions"),
        None,
        S::OK,
    )
    .await;
    json!({
        "revision":0,
        "start":{"session_id":id,"direction":cards["directions"][1],
                 "project_name":"  Orbit  ","song_title":"  Satellites  "},
        "sections":[{"kind":"verse","text":"Test line 1\n测试行 2"},{"kind":"chorus","text":"🎶"}]
    })
}

pub(super) async fn save(app: &Router, auth: &str, path: &str, body: &Value, status: S) -> Value {
    request_with_method(app, auth, "PUT", path, Some(body.clone()), status).await
}

#[tokio::test]
async fn section_review_endpoints_are_private_and_document_conflicts() {
    let path = format!("/api/drafts/{}/section-review", Uuid::nil());
    let app = app_with_state(AppState::unconfigured());
    request(&app, "", &path, None, S::UNAUTHORIZED).await;
    request(
        &app,
        "",
        &path,
        Some(json!({"version":0,"revision":1,
        "change":{"kind":"add","section":1,"body":"Fixture"}})),
        S::UNAUTHORIZED,
    )
    .await;
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let route = &doc["paths"]["/api/drafts/{id}/section-review"];
    for method in ["get", "post"] {
        assert_eq!(route[method]["security"], json!([{"bearerAuth":[]}]));
        assert_eq!(
            route[method]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/SectionReview"
        );
    }
    for code in ["400", "409", "422"] {
        assert!(route["post"]["responses"][code].is_object());
    }
    let schemas = &doc["components"]["schemas"];
    assert!(schemas["SaveDraft"]["properties"]["section_origins"].is_object());
    assert!(schemas["Draft"]["properties"]["review_counts"].is_object());
    assert!(schemas["LyricSection"]["properties"]["review_counts"].is_null());
}

#[tokio::test]
async fn invalid_melody_is_rejected_before_any_database_access() {
    use quya_server::drafts::DraftError;
    let state = AppState::unconfigured();
    state.db.close().await;
    let repo = Workspace::new(state.db, Uuid::new_v4());
    for melody in [
        json!([{"pitch":128,"start":0,"end":1}]),
        json!([{"pitch":60,"start":2,"end":2}]),
        json!([{"pitch":60,"start":1,"end":3},{"pitch":61,"start":2,"end":4}]),
    ] {
        let input = serde_json::from_value(json!({
            "revision":1, "sections":[{"kind":"verse","text":"Fixture"}], "melody":melody
        }))
        .unwrap();
        assert!(matches!(
            repo.save_draft(Uuid::new_v4(), input).await,
            Err(DraftError::Invalid)
        ));
    }
}

#[tokio::test]
async fn draft_history_rejects_invalid_sources_before_database_access() {
    use quya_server::drafts::{ChangeHead, DraftError};
    let state = AppState::unconfigured();
    state.db.close().await;
    let repo = Workspace::new(state.db, Uuid::new_v4());
    for (revision, source) in [(0, 1), (1, 2), (2, 0)] {
        let change = serde_json::from_value(json!({
            "action":"fork", "revision":revision, "source":source
        }))
        .unwrap();
        assert!(matches!(
            repo.change_head(Uuid::new_v4(), change).await,
            Err(DraftError::Invalid)
        ));
    }
    let plan = json!({"right":2,"choices":["left"],"tracks":"right","confirmed":true});
    for (action, field, value) in [
        ("merge", "right", json!(1)),
        ("merge", "right", json!(0)),
        ("merge", "right", json!(3)),
        ("merge", "choices", json!([])),
        ("merge", "choices", json!(vec!["left"; 33])),
        ("merge", "confirmed", json!(false)),
        ("fork", "confirmed", json!(true)),
        ("switch", "confirmed", json!(true)),
    ] {
        let mut invalid = plan.clone();
        invalid[field] = value;
        let change = serde_json::from_value(json!({
            "action":action,"revision":2,"source":1,"merge":invalid
        }))
        .unwrap();
        assert!(matches!(
            repo.change_head(Uuid::new_v4(), change).await,
            Err(DraftError::Invalid)
        ));
    }
    for bad in [
        json!({"revision":1,"source":1,"action":"delete"}),
        json!({"revision":1,"source":1,"action":"switch","sections":[]}),
        json!({"revision":2,"source":1,"action":"merge","merge":null}),
        json!({"revision":2,"source":1,"action":"merge","merge":{
            "right":2,"choices":["both"],"tracks":"left","confirmed":true
        }}),
        json!({"revision":2,"source":1,"action":"merge","merge":{
            "right":2,"choices":["left"],"tracks":"right"
        }}),
        json!({"revision":2,"source":1,"action":"merge","merge":plan,"sections":[]}),
    ] {
        assert!(serde_json::from_value::<ChangeHead>(bad).is_err());
    }
}

#[tokio::test]
async fn draft_history_fork_switch_and_save_keep_all_snapshots() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let guest = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("{LIST}/{}", Uuid::new_v4());
        let history = format!("{path}/history");
        let mut body = start(&app, &auth).await;
        body["sections"][0]["chords"] = json!(["C"]);
        body["melody"] = json!([{"pitch":60,"start":0,"end":4}]);
        body["alignment"] = json!({"meter":"3/4","bars_per_line":1});
        let first = save(&app, &auth, &path, &body, S::OK).await;
        assert_eq!(first["head_revision"], 1);
        let edit = json!({"revision":1,"sections":[{"kind":"verse","text":"New"},
            {"kind":"chorus","text":"合成","chords":["G"]}],
            "melody":[],"alignment":null});
        let second = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(save(&app, &auth, &path, &edit, S::OK).await, second);
        let fork = json!({"action":"fork","revision":2,"source":1});
        request(&app, &guest, &history, None, S::NOT_FOUND).await;
        request(&app, &guest, &format!("{history}/1"), None, S::NOT_FOUND).await;
        request(&app, &guest, &history, Some(fork.clone()), S::NOT_FOUND).await;
        let third = request(&app, &auth, &history, Some(fork.clone()), S::OK).await;
        assert_eq!(third["head_revision"], 3);
        for key in ["sections", "melody", "alignment"] {
            assert_eq!(third[key], first[key]);
        }
        request(&app, &auth, &history, Some(fork), S::CONFLICT).await;
        let switch = json!({"action":"switch","revision":3,"source":1});
        let fourth = request(&app, &auth, &history, Some(switch), S::OK).await;
        assert_eq!(fourth["head_revision"], 1);
        assert_eq!(fourth["revision"], 4);
        let fifth = save(
            &app,
            &auth,
            &path,
            &json!({"revision":4,"sections":edit["sections"]}),
            S::OK,
        )
        .await;
        assert_eq!(fifth["head_revision"], 5);
        assert_eq!(
            request(&app, &auth, &history, None, S::OK).await,
            json!([
                {"revision":1,"parent_revision":null,"fork":false},
                {"revision":2,"parent_revision":1,"fork":false},
                {"revision":3,"parent_revision":1,"fork":true},
                {"revision":5,"parent_revision":1,"fork":false}
            ])
        );
        let merge = json!({"action":"merge","revision":5,"source":2,"merge":{
            "right":3,"choices":["right","left"],"tracks":"right","confirmed":true
        }});
        request(&app, &guest, &history, Some(merge.clone()), S::NOT_FOUND).await;
        let mut invalid = merge.clone();
        invalid["merge"]["right"] = json!(4);
        request(&app, &auth, &history, Some(invalid), S::NOT_FOUND).await;
        let mut invalid = merge.clone();
        invalid["merge"]["choices"] = json!(["right"]);
        request(&app, &auth, &history, Some(invalid), S::BAD_REQUEST).await;
        let sixth = request(&app, &auth, &history, Some(merge.clone()), S::OK).await;
        assert_eq!(sixth["head_revision"], 6);
        assert_eq!(
            sixth["sections"],
            json!([third["sections"][0], second["sections"][1]])
        );
        assert_eq!(sixth["melody"], third["melody"]);
        assert_eq!(
            sixth["alignment"]["settings"],
            third["alignment"]["settings"]
        );
        assert_eq!(
            sixth["alignment"]["lines"]
                .as_array()
                .unwrap()
                .last()
                .unwrap()["section"],
            2
        );
        request(&app, &auth, &history, Some(merge), S::CONFLICT).await;
        let nodes = request(&app, &auth, &history, None, S::OK).await;
        assert_eq!(
            nodes[4],
            json!({"revision":6,"parent_revision":2,"merge_revision":3,"fork":true})
        );
        for (n, expected) in [(1, first), (2, second), (3, third), (5, fifth), (6, sixth)] {
            let item = request(&app, &auth, &format!("{history}/{n}"), None, S::OK).await;
            for key in ["sections", "melody", "alignment"] {
                assert_eq!(item[key], expected[key]);
            }
        }
    })
    .await;
}

#[tokio::test]
async fn draft_alignment_roundtrip_recounts_changed_lyrics_and_keeps_melody() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("{LIST}/{}", Uuid::new_v4());
        let mut body = start(&app, &auth).await;
        body["sections"] = json!([{"kind":"verse","text":"星光"}]);
        body["melody"] = json!([{"pitch":60,"start":0,"end":1}]);
        body["alignment"] = json!({"meter":"4/4","bars_per_line":1});
        let first = save(&app, &auth, &path, &body, S::OK).await;
        assert_eq!(first["alignment"]["lines"][0]["delta"], -2);
        let mut edit = json!({"revision":1,"sections":body["sections"],
            "alignment":{"meter":"3/4","bars_per_line":1}});
        let next = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(next["revision"], 2);
        assert_eq!(next["alignment"]["lines"][0]["flagged"], false);
        assert_eq!(save(&app, &auth, &path, &edit, S::OK).await, next);
        edit["revision"] = json!(2);
        edit["alignment"]["bars_per_line"] = json!(0);
        save(&app, &auth, &path, &edit, S::BAD_REQUEST).await;
        edit.as_object_mut().unwrap().remove("alignment");
        edit["sections"][0]["text"] = json!("星光灯塔远");
        let changed = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(changed["alignment"]["lines"][0]["bars"], json!([3, 2]));
        assert_eq!(changed["melody"], body["melody"]);
        assert_eq!(request(&app, &auth, &path, None, S::OK).await, changed);
        edit["revision"] = json!(3);
        edit["alignment"] = Value::Null;
        let cleared = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(cleared["revision"], 4);
        assert_eq!(cleared["alignment"], Value::Null);
    })
    .await;
}

#[tokio::test]
async fn draft_melody_roundtrip_retry_clear_and_legacy_edit() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("{LIST}/{}", Uuid::new_v4());
        let mut body = start(&app, &auth).await;
        body["melody"] = json!([{"pitch":62,"start":1,"end":5}]);
        let first = save(&app, &auth, &path, &body, S::OK).await;
        assert_eq!(first["melody"], body["melody"]);
        let mut edit = json!({"revision":1, "sections":body["sections"],
            "melody":[{"pitch":63,"start":0,"end":4},{"pitch":64,"start":4,"end":8}]});
        let next = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(next["revision"], 2);
        assert_eq!(next["melody"], edit["melody"]);
        assert_eq!(save(&app, &auth, &path, &edit, S::OK).await, next);
        edit["melody"] = json!([]);
        save(&app, &auth, &path, &edit, S::CONFLICT).await;
        let legacy = json!({"revision":2,"sections":[{"kind":"verse","text":"New"}]});
        let kept = save(&app, &auth, &path, &legacy, S::OK).await;
        assert_eq!(kept["melody"], next["melody"]);
        edit["revision"] = json!(3);
        edit["melody"] = json!([{"pitch":60,"start":0,"end":4},{"pitch":62,"start":3,"end":5}]);
        save(&app, &auth, &path, &edit, S::BAD_REQUEST).await;
        assert_eq!(request(&app, &auth, &path, None, S::OK).await, kept);
        edit["melody"] = json!([]);
        assert_eq!(
            save(&app, &auth, &path, &edit, S::OK).await["melody"],
            json!([])
        );
    })
    .await;
}

#[tokio::test]
async fn chord_edits_persist_with_lyric_revisions() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("{LIST}/{}", Uuid::new_v4());
        let mut body = start(&app, &auth).await;
        body["sections"][0]["chords"] = json!(["F#m7", "C/E"]);
        let first = save(&app, &auth, &path, &body, S::OK).await;
        assert_eq!(first["sections"], body["sections"]);
        let mut edit = json!({"revision":1, "sections":first["sections"]});
        edit["sections"][0]["chords"] = json!(["Gm7", "Db/F"]);
        let next = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(next["revision"], 2);
        assert_eq!(next["sections"], edit["sections"]);
        assert_eq!(save(&app, &auth, &path, &edit, S::OK).await, next);
        edit["sections"][0]["chords"] = json!([]);
        save(&app, &auth, &path, &edit, S::CONFLICT).await;
        edit["revision"] = json!(2);
        edit["sections"][0]["chords"] = json!(["Z7"]);
        save(&app, &auth, &path, &edit, S::BAD_REQUEST).await;
        assert_eq!(request(&app, &auth, &path, None, S::OK).await, next);
        edit["sections"][0]["chords"] = json!([]);
        let cleared = save(&app, &auth, &path, &edit, S::OK).await;
        assert_eq!(cleared["revision"], 3);
        assert!(cleared["sections"][0].get("chords").is_none());
    })
    .await;
}

#[tokio::test]
async fn drafts_isolate_source_destination_reads_and_writes() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let body = start(&app, &a).await;
        let path = format!("{LIST}/{}", Uuid::new_v4());
        save(&app, "", &path, &body, S::UNAUTHORIZED).await;
        save(&app, &b, &path, &body, S::NOT_FOUND).await;
        let saved = save(&app, &a, &path, &body, S::OK).await;
        request(&app, &b, &path, None, S::NOT_FOUND).await;
        assert_eq!(request(&app, &b, LIST, None, S::OK).await, json!([]));
        let edit = json!({"revision":1,"sections":[{"kind":"bridge","text":"Another fixture"}]});
        save(&app, &b, &path, &edit, S::NOT_FOUND).await;
        let mut foreign = start(&app, &b).await;
        save(&app, &b, &path, &foreign, S::NOT_FOUND).await;
        let repo = Workspace::new(db.clone(), other);
        let project = repo.create_project("Toy", "").await.unwrap();
        let song = repo.create_song(project.id, "Moon").await.unwrap();
        let second = repo.create_project("Lab", "").await.unwrap();
        let fresh = format!("{LIST}/{}", Uuid::new_v4());
        let target = foreign["start"].as_object_mut().unwrap();
        target.remove("project_name");
        target.insert("project_id".into(), saved["project_id"].clone());
        save(&app, &b, &fresh, &foreign, S::NOT_FOUND).await;
        foreign["start"]["project_id"] = json!(second.id);
        foreign["start"]
            .as_object_mut()
            .unwrap()
            .remove("song_title");
        for id in [&saved["song_id"], &json!(song.id)] {
            foreign["start"]["song_id"] = id.clone();
            save(&app, &b, &fresh, &foreign, S::NOT_FOUND).await;
        }
        assert_eq!(request(&app, &a, &path, None, S::OK).await, saved);
        assert_eq!(
            request(&app, &b, "/api/projects", None, S::OK)
                .await
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM song_versions")
                .fetch_one(&db)
                .await
                .unwrap(),
            1
        );
    })
    .await;
}

#[tokio::test]
async fn save_retry_edit_reopen_after_chat_and_reuse_song() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state.clone());
        let body = start(&app, &auth).await;
        let id = Uuid::new_v4();
        let path = format!("{LIST}/{id}");
        let first = save(&app, &auth, &path, &body, S::OK).await;
        assert_eq!(first["id"], json!(id));
        assert_eq!(first["revision"], 1);
        assert_eq!(first["version_number"], 1);
        assert_eq!(first["project_name"], "Orbit");
        assert_eq!(first["song_title"], "Satellites");
        assert_eq!(first["sections"], body["sections"]);
        assert_eq!(first["direction"], body["start"]["direction"]);
        assert_eq!(save(&app, &auth, &path, &body, S::OK).await, first);
        let continued = request(
            &app,
            &auth,
            CHAT,
            Some(json!({
                "session_id":body["start"]["session_id"],"message":"A second toy"
            })),
            S::OK,
        )
        .await;
        assert!(continued["directions"].is_null());
        assert_eq!(save(&app, &auth, &path, &body, S::OK).await, first);
        save(
            &app,
            &auth,
            &format!("{LIST}/{}", Uuid::new_v4()),
            &body,
            S::CONFLICT,
        )
        .await;
        let change =
            json!({"revision":1,"sections":[{"kind":"bridge","text":"  Fixture\n\n月  "}]});
        let edited = save(&app, &auth, &path, &change, S::OK).await;
        assert_eq!(edited["version_id"], first["version_id"]);
        assert_eq!(edited["revision"], 2);
        assert_eq!(edited["sections"], change["sections"]);
        assert_eq!(edited["direction"], first["direction"]);
        assert_eq!(save(&app, &auth, &path, &change, S::OK).await, edited);
        save(&app, &auth, &path, &body, S::CONFLICT).await;
        let stale = json!({"revision":1,"sections":body["sections"]});
        save(&app, &auth, &path, &stale, S::CONFLICT).await;
        let reopened = app_with_state(state);
        assert_eq!(request(&reopened, &auth, &path, None, S::OK).await, edited);
        let list = request(&reopened, &auth, LIST, None, S::OK).await;
        assert_eq!(list.as_array().unwrap().len(), 1);
        assert_eq!(list[0]["id"], json!(id));
        let version_path = format!("/api/versions/{}", first["version_id"].as_str().unwrap());
        let version = request(&app, &auth, &version_path, None, S::OK).await;
        assert_eq!(version["params"]["direction"], first["direction"]);
        for table in ["projects", "songs", "song_versions", "lyrics"] {
            assert_eq!(
                sqlx::query_scalar::<_, i64>(&format!("SELECT count(*) FROM {table}"))
                    .fetch_one(&db)
                    .await
                    .unwrap(),
                1
            );
        }
        let mut another = start(&app, &auth).await;
        let target = another["start"].as_object_mut().unwrap();
        target.remove("project_name");
        target.remove("song_title");
        target.insert("project_id".into(), first["project_id"].clone());
        target.insert("song_id".into(), first["song_id"].clone());
        let second = save(
            &app,
            &auth,
            &format!("{LIST}/{}", Uuid::new_v4()),
            &another,
            S::OK,
        )
        .await;
        assert_eq!(second["version_number"], 2);
        assert_ne!(second["version_id"], first["version_id"]);
        assert_eq!(request(&app, &auth, &path, None, S::OK).await, edited);
        another["start"].as_object_mut().unwrap().remove("song_id");
        another["start"]["song_title"] = json!("Planet");
        let third = save(
            &app,
            &auth,
            &format!("{LIST}/{}", Uuid::new_v4()),
            &another,
            S::OK,
        )
        .await;
        assert_eq!(third["project_id"], first["project_id"]);
        assert_ne!(third["song_id"], first["song_id"]);
        assert_eq!(third["version_number"], 1);
    })
    .await;
}

#[tokio::test]
async fn drafts_reject_forged_cards_and_invalid_sections_without_writes() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let original = start(&app, &auth).await;
        let path = format!("{LIST}/{}", Uuid::new_v4());
        let mut body = original.clone();
        body["start"]["direction"]["genre"] = json!("forged");
        save(&app, &auth, &path, &body, S::CONFLICT).await;
        for invalid in [
            json!([]),
            json!([{"kind":"invalid","text":"a"}]),
            json!([{"kind":"verse","text":" \n　"}]),
            json!([{"kind":"verse","text":"a\0"}]),
            json!([{"kind":"verse","text":"a".repeat(4001)}]),
            json!(vec![json!({"kind":"chorus","text":"x"}); 33]),
        ] {
            let mut body = original.clone();
            body["sections"] = invalid;
            save(&app, &auth, &path, &body, S::BAD_REQUEST).await;
        }
        let mut body = original.clone();
        body["start"]["project_id"] = json!(Uuid::new_v4());
        save(&app, &auth, &path, &body, S::BAD_REQUEST).await;
        assert_eq!(
            request(&app, &auth, "/api/projects", None, S::OK).await,
            json!([])
        );
    })
    .await;
}

#[test]
fn draft_routes_require_auth_and_expose_structured_sections() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    for (path, method) in [
        (LIST, "get"),
        ("/api/drafts/analyze", "post"),
        ("/api/versions/{version_id}/reuse", "get"),
        ("/api/versions/{version_id}/restore-lyrics", "post"),
        ("/api/drafts/{id}", "get"),
        ("/api/drafts/{id}", "put"),
        ("/api/drafts/{id}/history", "get"),
        ("/api/drafts/{id}/history", "post"),
        ("/api/drafts/{id}/history/{revision}", "get"),
    ] {
        assert_eq!(
            doc["paths"][path][method]["security"],
            json!([{"bearerAuth":[]}])
        );
    }
    assert_eq!(
        doc["components"]["schemas"]["SaveDraft"]["properties"]["sections"]["maxItems"],
        32
    );
    let reuse = &doc["paths"]["/api/versions/{version_id}/reuse"]["get"];
    assert_eq!(
        reuse["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/VersionReuse"
    );
    let restore = &doc["paths"]["/api/versions/{version_id}/restore-lyrics"]["post"];
    assert_eq!(
        restore["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/RestoreLyrics"
    );
    let schemas = &doc["components"]["schemas"];
    assert_eq!(
        schemas["MergePlan"]["properties"]["choices"]["maxItems"],
        32
    );
    assert_eq!(
        schemas["HistoryAction"]["enum"],
        json!(["fork", "switch", "merge"])
    );
    assert!(schemas["DraftNode"]["properties"]["merge_revision"].is_object());
    assert!(schemas["Draft"]["properties"]["head_revision"].is_object());
    assert_eq!(
        schemas["AlignmentSettings"]["properties"]["bars_per_line"]["maximum"],
        4
    );
    assert_eq!(
        schemas["Meter"]["enum"],
        json!(["2/4", "3/4", "4/4", "6/8"])
    );
    assert!(schemas["LyricAlignment"]["properties"]["lines"].is_object());
    for name in ["SaveDraft", "Draft"] {
        assert_eq!(schemas[name]["properties"]["melody"]["maxItems"], 512);
    }
    assert_eq!(schemas["MelodyNote"]["properties"]["pitch"]["maximum"], 127);
    for (key, model) in [
        ("energy_plan", "EnergyPlan"),
        ("arrangement", "SectionArrangement"),
    ] {
        assert!(schemas["LyricSection"]["properties"][key].is_object());
        assert_eq!(schemas[model]["properties"]["level"]["minimum"], 1);
        assert_eq!(schemas[model]["properties"]["level"]["maximum"], 5);
    }
    assert_eq!(
        schemas["InstrumentDensity"]["enum"],
        json!(["sparse", "medium", "dense"])
    );
    assert_eq!(
        schemas["ArrangementCue"]["enum"].as_array().unwrap().len(),
        8
    );
    assert_eq!(
        schemas["LyricSection"]["properties"]["chords"]["maxItems"],
        64
    );
    let analyze = &doc["paths"]["/api/drafts/analyze"]["post"];
    assert_eq!(
        analyze["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/AnalyzeLyrics"
    );
    assert_eq!(
        analyze["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/LyricAnalysis"
    );
    assert!(schemas["LyricAnalysis"]["properties"]["suggestions"].is_object());
    assert!(schemas["AnalyzedLine"]["properties"]["group"].is_object());
    for model in ["DraftStart", "Draft"] {
        assert!(schemas[model]["properties"]["reuse"].is_object());
    }
    assert!(schemas["DraftReuse"]["properties"]["fusion"].is_object());
    for key in ["genre", "mood", "instruments", "vocals", "perspective"] {
        assert!(schemas["FusionFields"]["properties"][key].is_object());
    }
    assert_eq!(
        schemas["GeneChoice"]["enum"],
        json!(["first", "second", "merge", "base"])
    );
    let properties = &schemas["VersionReuse"]["properties"];
    for field in ["source", "genes", "revision", "choruses"] {
        assert!(properties[field].is_object());
    }
    assert!(properties.get("song_id").is_none());
}

#[tokio::test]
async fn restore_lyrics_creates_a_new_child_and_keeps_old_versions_unchanged() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let foreign = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let body = start(&app, &auth).await;
        let draft_path = format!("{LIST}/{}", Uuid::new_v4());
        let saved = save(&app, &auth, &draft_path, &body, S::OK).await;
        let repo = Workspace::new(db.clone(), owner);
        let song_id: Uuid = saved["song_id"].as_str().unwrap().parse().unwrap();
        let source = repo
            .create_version(
                song_id,
                &NewVersion {
                    parent_version_id: Some(saved["version_id"].as_str().unwrap().parse().unwrap()),
                    change_summary: "Older lyric branch".into(),
                    params: json!({"tempo":80}),
                    genes: json!({"mood":"quiet"}),
                },
            )
            .await
            .unwrap();
        let source_lyrics = json!([
            {"kind":"verse","text":"Old line"},
            {"kind":"chorus","text":"Old hook"}
        ]);
        repo.create_lyrics(source.id, &source_lyrics, &["synthetic".into()])
            .await
            .unwrap();
        let parent_id: Uuid = saved["version_id"].as_str().unwrap().parse().unwrap();
        let restore_path = format!("/api/versions/{}/restore-lyrics", source.id);
        let restored = request_with_method(
            &app,
            &auth,
            "POST",
            &restore_path,
            Some(json!({"parent_version_id":parent_id})),
            S::CREATED,
        )
        .await;
        assert_eq!(restored["version_number"], 3);
        assert_eq!(restored["parent_version_id"], parent_id.to_string());
        assert!(restored["generation_job_id"].is_null());
        let restored_id: Uuid = restored["id"].as_str().unwrap().parse().unwrap();
        assert_eq!(
            repo.lyrics(restored_id).await.unwrap().sections,
            source_lyrics
        );
        assert_eq!(
            repo.lyrics(source.id).await.unwrap().sections,
            source_lyrics
        );
        assert_eq!(
            repo.versions(song_id, quya_server::repository::Page::new(100, 0).unwrap())
                .await
                .unwrap()
                .len(),
            3
        );
        request_with_method(
            &app,
            &auth,
            "POST",
            &format!("/api/versions/{}", saved["version_id"].as_str().unwrap()),
            Some(json!({"parent_version_id":parent_id})),
            S::METHOD_NOT_ALLOWED,
        )
        .await;
        let empty = repo
            .create_version(
                song_id,
                &NewVersion {
                    parent_version_id: Some(restored_id),
                    change_summary: "No lyrics".into(),
                    params: json!({}),
                    genes: json!({}),
                },
            )
            .await
            .unwrap();
        let empty_error = request_with_method(
            &app,
            &auth,
            "POST",
            &format!("/api/versions/{}/restore-lyrics", empty.id),
            Some(json!({"parent_version_id":parent_id})),
            S::CONFLICT,
        )
        .await;
        assert_eq!(empty_error["error"]["code"], "restore_lyrics_empty");
        request_with_method(
            &app,
            &foreign,
            "POST",
            &restore_path,
            Some(json!({"parent_version_id":parent_id})),
            S::NOT_FOUND,
        )
        .await;
    })
    .await;
}
