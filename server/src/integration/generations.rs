use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode as S, header},
};
use quya_server::{
    artifacts::{ArtifactStore, LocalArtifacts},
    jobs::Worker,
    providers::MockProvider,
    repository::Workspace,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use super::{
    catalog::{request, request_with_method},
    drafts::{save, start},
    user, with_database,
};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

const PROFILES: &str = "/api/provider-profiles";
const DEFAULT_PROFILE: &str = "/api/provider-profiles/default";
const COPIES: &str = "/api/provider-profiles/copies";
const RENAME: &str = "/api/provider-profiles/rename";
const DELETE_COPY: &str = "/api/provider-profiles/delete";
const DUPLICATE: &str = "/api/provider-profiles/duplicate";
const POST: &str = "/api/generations";
const QUEUE: &str = "/api/generations/queue";
const PAUSE: &str = "/api/generations/queue/pause";
const RETRY_FAILED: &str = "/api/generations/queue/retry-failed";
const CANCEL_ALL: &str = "/api/generations/queue/cancel-all";

async fn submit(app: &Router, auth: &str, body: &Value) -> Value {
    request(app, auth, POST, Some(body.clone()), S::ACCEPTED).await
}

async fn assert_not_reorderable(app: &Router, auth: &str, job: &Value) {
    let path = format!("{POST}/{}/priority", job["id"].as_str().unwrap());
    let body = json!({"action":"top","queue_version":job["queue_version"]});
    let error = request(app, auth, &path, Some(body), S::CONFLICT).await;
    assert_eq!(error["error"]["code"], "generation_not_reorderable");
}

async fn read(app: &Router, auth: &str, path: &str, mime: &str) -> Vec<u8> {
    let req = Request::get(path)
        .header(header::AUTHORIZATION, format!("Bearer {auth}"))
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), S::OK);
    assert!(
        response.headers()[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .starts_with(mime)
    );
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        to_bytes(response.into_body(), 65536),
    )
    .await
    .unwrap()
    .unwrap()
    .to_vec()
}

async fn fund(db: &PgPool, owner: Uuid) {
    fund_amount(db, owner, 10).await;
}

async fn fund_amount(db: &PgPool, owner: Uuid, amount: i64) {
    let admin = user(db).await;
    sqlx::query("UPDATE users SET is_admin=true WHERE id=$1")
        .bind(admin)
        .execute(db)
        .await
        .unwrap();
    Workspace::new(db.clone(), admin)
        .admin_top_up(owner, amount, "test-funds")
        .await
        .unwrap();
}

async fn keyless_channel(db: &PgPool) -> Uuid {
    let channel: Uuid = sqlx::query_scalar(
        "INSERT INTO channels(name, base_url, enabled)
         VALUES ('Offline','https://mock.invalid',true) RETURNING id",
    )
    .fetch_one(db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO channel_models (channel_id, model) VALUES ($1,'demo')")
        .bind(channel)
        .execute(db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO channel_capabilities (channel_id, model, capability)
         VALUES ($1,'demo','music')",
    )
    .bind(channel)
    .execute(db)
    .await
    .unwrap();
    channel
}

async fn fusion_draft_fixture(app: &Router, auth: &str) -> (Value, Value, Value) {
    let base_path = format!("/api/drafts/{}", Uuid::new_v4());
    let base = save(app, auth, &base_path, &start(app, auth).await, S::OK).await;
    let versions = format!("/api/songs/{}/versions", base["song_id"].as_str().unwrap());
    let manual = request(
        app,
        auth,
        &versions,
        Some(json!({"genes":{"mood":"calm"}})),
        S::CREATED,
    )
    .await;
    let mut direction = base["direction"].clone();
    direction["mood"] = json!("calm");
    let input = json!({
        "revision":0, "sections":[{"kind":"verse","text":"Fusion fixture"}],
        "start":{
            "project_id":base["project_id"],"song_id":base["song_id"],"session_id":base["session_id"],
            "direction":direction,
            "reuse":{"base_draft_id":base["id"],"genes":{"version_id":base["version_id"],"version_number":1},
                "chorus":null,"fusion":{"source":{"version_id":manual["id"],"version_number":2},
                    "fields":{"genre":"first","mood":"second","instruments":"first","vocals":"first","perspective":"first"}}}
        }
    });
    let path = format!("/api/drafts/{}", Uuid::new_v4());
    let fused = save(app, auth, &path, &input, S::OK).await;
    (base, manual, fused)
}

async fn ledger(db: &PgPool, owner: Uuid) -> (i64, i64, i64, i64, i64) {
    sqlx::query_as(
        "SELECT balance, frozen, count(*) FILTER (WHERE kind='freeze'),
                count(*) FILTER (WHERE kind='settle'), count(*) FILTER (WHERE kind='refund')
         FROM credit_accounts JOIN credit_ledger USING (user_id)
         WHERE user_id=$1 GROUP BY balance, frozen",
    )
    .bind(owner)
    .fetch_one(db)
    .await
    .unwrap()
}

async fn expire(db: &PgPool, job: Uuid) {
    sqlx::query("UPDATE generation_jobs SET available_at=now() WHERE id=$1")
        .bind(job)
        .execute(db)
        .await
        .unwrap();
}

#[tokio::test]
async fn submit_route_recover_snapshot_settle_replay_and_listen_once() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let root = std::env::temp_dir().join(format!("quya-audio-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.artifacts = store.clone();
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let path = format!("/api/drafts/{draft}");
        let original = start(&app, &a).await;
        let saved = save(&app, &a, &path, &original, S::OK).await;
        let body = json!({"draft_id":draft, "revision":1});
        request(&app, "", POST, Some(body.clone()), S::UNAUTHORIZED).await;
        request(&app, &b, POST, Some(body.clone()), S::NOT_FOUND).await;
        request(&app, &a, POST, Some(body.clone()), S::PAYMENT_REQUIRED).await;
        request(&app, &a, POST, Some(json!({"draft_id":draft,"revision":2})), S::CONFLICT).await;
        request(&app, &a, POST, Some(json!({"draft_id":draft,"revision":1,"cost":0})), S::BAD_REQUEST).await;
        fund(&db, owner).await;
        let channel = keyless_channel(&db).await;

        // A queue insert failure must roll back the earlier freeze.
        sqlx::query("ALTER TABLE generation_jobs ADD CONSTRAINT stop_enqueue CHECK (kind <> 'music') NOT VALID")
            .execute(&db).await.unwrap();
        request(&app, &a, POST, Some(body.clone()), S::INTERNAL_SERVER_ERROR).await;
        assert_eq!(ledger(&db, owner).await, (10,0,0,0,0));
        sqlx::query("ALTER TABLE generation_jobs DROP CONSTRAINT stop_enqueue")
            .execute(&db).await.unwrap();

        let queued = submit(&app, &a, &body).await;
        assert_eq!(queued["status"], "queued");
        assert_eq!(queued["progress_percent"], 0);
        assert_eq!(queued["snapshot_revision"], 1);
        assert_eq!(queued["source_draft_id"], json!(draft));
        assert_eq!(queued["mock"], true);
        assert_eq!(queued["mock_reason"], "missing_key");
        assert!(queued.get("route_model").is_none());
        assert_eq!(submit(&app, &a, &body).await, queued);
        let id: Uuid = serde_json::from_value(queued["id"].clone()).unwrap();
        let repo = Workspace::new(db.clone(), owner);
        assert_eq!(repo.job(id).await.unwrap().channel_id, Some(channel));
        assert_eq!(ledger(&db, owner).await, (5,5,1,0,0));
        assert_eq!(request(&app, &a, &path, None, S::OK).await["generation_id"], queued["id"]);
        let detail = format!("{POST}/{id}");
        let audio = format!("{detail}/audio");
        request(&app, &b, &detail, None, S::NOT_FOUND).await;
        request(&app, &a, &audio, None, S::NOT_FOUND).await;
        let updated = save(&app, &a, &path, &json!({"revision":1, "sections":[{"kind":"verse","text":"New line"}]}), S::OK).await;
        assert!(updated["generation_id"].is_null());
        request(&app, &a, POST, Some(body), S::CONFLICT).await;

        // Interrupt settlement after writing the file and creating the child.
        sqlx::query("ALTER TABLE credit_ledger ADD CONSTRAINT stop_settle CHECK (kind <> 'settle') NOT VALID")
            .execute(&db).await.unwrap();
        let worker = Worker::with_store(db.clone(), MockProvider, store.clone());
        assert!(worker.run_once().await.is_err());
        assert!(store.read(id, 1).await.is_ok());
        assert_eq!(ledger(&db, owner).await, (5,5,1,0,0));
        let running = request(&app, &a, &detail, None, S::OK).await;
        assert_eq!(running["status"], "running");
        assert_eq!(running["stage"], "saving");
        assert_eq!(running["progress_percent"], 90);
        assert_not_reorderable(&app, &a, &running).await;
        assert!(running["queue_position"].is_null() && running["estimated_wait_seconds"].is_null());
        // The owner may cancel a running attempt. A different user cannot
        // interfere with recovery or observe its intermediate progress.
        request_with_method(&app, &b, "POST", &format!("{detail}/cancel"), None, S::NOT_FOUND).await;
        request(&app, &b, &format!("/api/jobs/{id}/events"), None, S::NOT_FOUND).await;
        assert_eq!(ledger(&db, owner).await, (5,5,1,0,0));
        request(&app, &a, &audio, None, S::NOT_FOUND).await;
        sqlx::query("ALTER TABLE credit_ledger DROP CONSTRAINT stop_settle").execute(&db).await.unwrap();
        let restart = Worker::with_store(db.clone(), MockProvider, store.clone());
        expire(&db, id).await;
        assert!(restart.run_once().await.unwrap());
        assert!(store.read(id, 1).await.is_err());
        let retrying = request(&app, &a, &detail, None, S::OK).await;
        assert_eq!(retrying["status"], "queued");
        assert!(retrying.get("stage").is_none());
        assert_eq!(retrying["progress_percent"], 0);
        assert_eq!(retrying["queue_position"], 1);
        assert_eq!(retrying["queue_version"].as_i64().unwrap(), running["queue_version"].as_i64().unwrap() + 1);
        let stale = request(&app, &a, &format!("{detail}/priority"),
            Some(json!({"action":"top","queue_version":running["queue_version"]})), S::CONFLICT).await;
        assert_eq!(stale["error"]["code"], "generation_queue_conflict");
        expire(&db, id).await;
        assert!(restart.run_once().await.unwrap());
        assert!(!restart.run_once().await.unwrap());
        let done = request(&app, &a, &detail, None, S::OK).await;
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["progress_percent"], 100);
        assert_eq!(done["attempts"], 2);
        assert_not_reorderable(&app, &a, &done).await;
        request_with_method(&app, &a, "POST", &format!("{detail}/cancel"), None, S::CONFLICT).await;
        assert_eq!(done["mock_reason"], "missing_key");
        assert_eq!(done["mock"], true);
        assert_eq!(done["version_number"], 2);
        assert_eq!(done["audio_url"], audio);
        assert_eq!(done["cost_credits"], 5);
        assert_eq!(ledger(&db, owner).await, (5,0,1,1,0));
        let version = repo.version(serde_json::from_value(done["version_id"].clone()).unwrap()).await.unwrap();
        assert_eq!(json!(version.parent_version_id), saved["version_id"]);
        assert_eq!(version.generation_job_id, Some(id));
        assert_eq!(version.params["direction"], saved["direction"]);
        let mut genes = saved["direction"].clone();
        genes.as_object_mut().unwrap().remove("title");
        assert_eq!(version.genes, genes);
        let reuse_path = format!("/api/versions/{}/reuse", version.id);
        let reusable = request(&app, &a, &reuse_path, None, S::OK).await;
        assert_eq!(reusable["genes"], version.genes);
        assert_eq!(reusable["audio_url"], audio);
        assert_eq!(reusable["choruses"], json!([{"section_index":1,"text":original["sections"][1]["text"]}]));
        request(&app, &b, &reuse_path, None, S::NOT_FOUND).await;
        assert_eq!(version.params["route_model"], "demo");
        let tree = format!("/api/songs/{}/version-tree", saved["song_id"].as_str().unwrap());
        let nodes = request(&app, &a, &tree, None, S::OK).await;
        assert_eq!(nodes[0]["is_draft"], true);
        assert!(nodes[0]["mock"].is_null());
        assert_eq!(nodes[1]["id"], done["version_id"]);
        assert_eq!(nodes[1]["parent_version_id"], saved["version_id"]);
        assert_eq!(nodes[1]["status"], done["status"]);
        assert_eq!(nodes[1]["mock"], done["mock"]);
        assert_eq!(nodes[1]["is_draft"], false);
        assert_eq!(nodes[1]["favorite"], false);
        assert_eq!(repo.lyrics(version.id).await.unwrap().sections, original["sections"]);
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM song_versions WHERE generation_job_id=$1")
            .bind(id).fetch_one(&db).await.unwrap(), 1);
        let events = read(&app, &a, &format!("/api/jobs/{id}/events"), "text/event-stream").await;
        let events = String::from_utf8(events).unwrap();
        // Both attempts reached storage. Only the second committed settlement.
        assert_eq!(events.matches("event: job").count(), 11);
        for stage in ["preparing", "rendering", "saving"] {
            assert_eq!(events.matches(&format!(r#""stage":"{stage}""#)).count(), 2);
        }
        request_with_method(&app, &a, "POST", &format!("{detail}/cancel"), None, S::CONFLICT).await;
        assert!(events.contains("succeeded"));
        request(&app, &b, &audio, None, S::NOT_FOUND).await;
        let bytes = read(&app, &a, &audio, "audio/wav").await;
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(bytes, store.read(id, 2).await.unwrap());
        assert_eq!(ledger(&db, owner).await, (5,0,1,1,0));
        let history_path = format!("/api/songs/{}/generations", saved["song_id"].as_str().unwrap());
        let history = request(&app, &a, &history_path, None, S::OK).await;
        assert_eq!(history.as_array().unwrap().len(), 1);
        assert_eq!(history[0]["id"], queued["id"]);
        assert_eq!(history[0]["params"]["direction"], saved["direction"]);
        assert!(history[0]["params"].get("sections").is_none());
        assert_eq!(request(&app, &b, &history_path, None, S::OK).await, json!([]));
        let attach = format!("{detail}/attachment");
        let change = |attached: bool| json!({"draft_id":draft, "snapshot_revision":1,
                                            "version_id":version.id, "attached":attached});
        request(&app, &b, &attach, Some(change(true)), S::NOT_FOUND).await;
        let mut wrong = change(true);
        wrong["snapshot_revision"] = json!(2);
        request(&app, &a, &attach, Some(wrong), S::NOT_FOUND).await;
        for attached in [true, true, false, false] {
            let result = request(&app, &a, &attach, Some(change(attached)), S::OK).await;
            let expected = json!(attached.then_some(version.id));
            assert_eq!(result["attached_version_id"], expected);
            assert_eq!(request(&app, &a, &history_path, None, S::OK).await[0]["attached_version_id"], expected);
            assert_eq!(request(&app, &a, &path, None, S::OK).await, updated);
        }
        assert_eq!(ledger(&db, owner).await, (5,0,1,1,0));
        let replay_path = format!("{POST}/{id}/replay");
        request_with_method(&app, &b, "POST", &replay_path, None, S::NOT_FOUND).await;
        let replayed = request_with_method(&app, &a, "POST", &replay_path, None, S::ACCEPTED).await;
        assert_ne!(replayed["id"], queued["id"]);
        assert_eq!(replayed["status"], "queued");
        assert_eq!(replayed["mock"], true);
        assert_eq!(ledger(&db, owner).await, (0,5,2,1,0));
        let history = request(&app, &a, &history_path, None, S::OK).await;
        assert_eq!(history.as_array().unwrap().len(), 2);
        assert_eq!(history[0]["params"]["direction"], saved["direction"]);
        store.discard(id, 2).await.unwrap();
        std::fs::remove_dir(root).unwrap();
    }).await;
}

#[tokio::test]
async fn built_in_mock_retries_storage_failure_then_refunds_and_allows_explicit_retry() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let root = std::env::temp_dir().join(format!("quya-blocked-{}", Uuid::new_v4()));
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.artifacts = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, state.artifacts.clone());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let path = format!("/api/drafts/{draft}");
        save(&app, &auth, &path, &start(&app, &auth).await, S::OK).await;
        let body = json!({"draft_id":draft,"revision":1});
        let queued = submit(&app, &auth, &body).await;
        let id: Uuid = serde_json::from_value(queued["id"].clone()).unwrap();
        let repo = Workspace::new(db.clone(), owner);
        assert!(repo.job(id).await.unwrap().channel_id.is_none());
        assert_eq!(queued["mock"], true);
        assert_eq!(queued["mock_reason"], "no_route");
        std::fs::File::create_new(&root).unwrap();
        let initial_version = queued["queue_version"].as_i64().unwrap();
        for _ in 0..3 {
            assert_eq!(ledger(&db, owner).await, (5, 5, 1, 0, 0));
            expire(&db, id).await;
            assert!(worker.run_once().await.unwrap());
        }
        let failed = submit(&app, &auth, &body).await;
        assert_eq!(failed["id"], queued["id"]);
        assert_eq!(failed["error_code"], "artifact_unavailable");
        // Three claims, two automatic requeues and one terminal failure.
        assert_eq!(failed["queue_version"], initial_version + 6);
        request(
            &app,
            &auth,
            RETRY_FAILED,
            Some(json!({"queue_version":initial_version + 5})),
            S::CONFLICT,
        )
        .await;
        assert_eq!(failed["status"], "failed");
        assert_not_reorderable(&app, &auth, &failed).await;
        assert!(failed["version_id"].is_null());
        assert_eq!(ledger(&db, owner).await, (10, 0, 1, 0, 1));
        std::fs::remove_file(&root).unwrap();
        // History retries target the failed snapshot. A duplicate click or a draft
        // retry while the job is active must not reserve another five credits.
        request_with_method(
            &app,
            &auth,
            "POST",
            &format!("{POST}/{id}/cancel"),
            None,
            S::CONFLICT,
        )
        .await;
        let replay = format!("{POST}/{id}/replay");
        let next = request_with_method(&app, &auth, "POST", &replay, None, S::ACCEPTED).await;
        let repeated = request_with_method(&app, &auth, "POST", &replay, None, S::ACCEPTED).await;
        assert_eq!(repeated["id"], next["id"]);
        assert_eq!(next["queue_position"], 1);
        // Replay changes the shared queue version, not the old failed snapshot.
        let mut original = failed.clone();
        original["queue_version"] = next["queue_version"].clone();
        assert_eq!(
            request(&app, &auth, &format!("{POST}/{id}"), None, S::OK).await,
            original
        );
        let retry = json!({"draft_id":draft,"revision":1,"retry_of":id});
        assert_ne!(next["id"], failed["id"]);
        assert_eq!(submit(&app, &auth, &retry).await, next);
        assert!(worker.run_once().await.unwrap());
        let done = submit(&app, &auth, &body).await;
        assert_eq!(done["id"], next["id"]);
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["version_number"], 2);
        assert_eq!(ledger(&db, owner).await, (5, 0, 2, 1, 1));
        let id: Uuid = serde_json::from_value(next["id"].clone()).unwrap();
        LocalArtifacts::new(&root).discard(id, 1).await.unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn running_preview_can_be_cancelled_and_refunded_once() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let token = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let path = format!("/api/drafts/{draft}");
        save(&app, &token, &path, &start(&app, &token).await, S::OK).await;
        let queued = submit(&app, &token, &json!({"draft_id": draft, "revision": 1})).await;
        let id: Uuid = serde_json::from_value(queued["id"].clone()).unwrap();
        sqlx::query(
            "UPDATE generation_jobs SET status='running', attempts=1,
             available_at=now()+interval '1 minute' WHERE id=$1",
        )
        .bind(id)
        .execute(&db)
        .await
        .unwrap();
        let detail = format!("{POST}/{id}");
        assert_eq!(
            request(&app, &token, &detail, None, S::OK).await["status"],
            "running"
        );

        let cancel = format!("{detail}/cancel");
        let cancelled = request_with_method(&app, &token, "POST", &cancel, None, S::OK).await;
        assert_eq!(cancelled["status"], "cancelled");
        assert!(cancelled["queue_position"].is_null());
        assert_eq!(ledger(&db, owner).await, (10, 0, 1, 0, 1));
        assert_eq!(
            request_with_method(&app, &token, "POST", &cancel, None, S::OK).await,
            cancelled
        );
        assert_eq!(ledger(&db, owner).await, (10, 0, 1, 0, 1));
    })
    .await;
}

#[tokio::test]
async fn queue_order_cancel_refund_and_resubmit() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let worker = Worker::with_store(db.clone(), MockProvider, state.artifacts.clone());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, user(&db).await, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let path = format!("/api/drafts/{draft}");
        let saved = save(&app, &a, &path, &start(&app, &a).await, S::OK).await;
        let history = format!("/api/songs/{}/generations", saved["song_id"].as_str().unwrap());
        let body = json!({"draft_id":draft, "revision":1});
        let first = submit(&app, &a, &body).await;
        let id: Uuid = serde_json::from_value(first["id"].clone()).unwrap();
        let cancel = format!("{POST}/{id}/cancel");
        assert_eq!(first["queue_position"], 1);
        assert_eq!(first["estimated_wait_seconds"], 1);
        save(&app, &a, &path, &json!({"revision":1, "sections":[{"kind":"verse","text":"Revision two"}]}), S::OK).await;
        let second_body = json!({"draft_id":draft, "revision":2});
        let second = submit(&app, &a, &second_body).await;
        let second_id = second["id"].as_str().unwrap();
        assert_eq!(second["queue_position"], 2);
        assert_eq!(second["estimated_wait_seconds"], 2);

        // A later deadline raises the wait estimate without overriding saved priority.
        sqlx::query("UPDATE generation_jobs SET attempts=1, error_code='provider_timeout',
                     available_at=now()+interval '1 hour' WHERE id=$1")
            .bind(id).execute(&db).await.unwrap();
        let rows = request(&app, &a, &history, None, S::OK).await;
        assert_eq!(rows[0]["id"], second["id"]);
        assert_eq!(rows[0]["queue_position"], 2);
        assert_eq!(rows[1]["queue_position"], 1);
        assert!(rows[1]["estimated_wait_seconds"].as_i64().unwrap() > 3500);
        request_with_method(&app, "", "POST", &cancel, None, S::UNAUTHORIZED).await;
        request_with_method(&app, &b, "POST", &cancel, None, S::NOT_FOUND).await;
        assert_eq!(ledger(&db, owner).await, (0,10,2,0,0));

        // Roll back status, event and refund as one unit if the ledger write fails.
        sqlx::query("ALTER TABLE credit_ledger ADD CONSTRAINT stop_refund CHECK (kind <> 'refund') NOT VALID")
            .execute(&db).await.unwrap();
        request_with_method(&app, &a, "POST", &cancel, None, S::INTERNAL_SERVER_ERROR).await;
        assert_eq!(request(&app, &a, &format!("{POST}/{id}"), None, S::OK).await["status"], "queued");
        assert_eq!(ledger(&db, owner).await, (0,10,2,0,0));
        sqlx::query("ALTER TABLE credit_ledger DROP CONSTRAINT stop_refund").execute(&db).await.unwrap();
        let cancelled = request_with_method(&app, &a, "POST", &cancel, None, S::OK).await;
        assert_eq!(cancelled["status"], "cancelled");
        assert_not_reorderable(&app, &a, &cancelled).await;
        assert_eq!(cancelled["cost_credits"], 0);
        assert_eq!(cancelled["queue_version"], 3);
        let stale = request(&app, &a, &format!("{POST}/{second_id}/priority"),
            Some(json!({"action":"top","queue_version":second["queue_version"]})), S::CONFLICT).await;
        assert_eq!(stale["error"]["code"], "generation_queue_conflict");
        for key in ["queue_position", "estimated_wait_seconds", "error_code", "version_id", "audio_url"] {
            assert_eq!(cancelled.get(key), Some(&Value::Null));
        }
        assert_eq!(request_with_method(&app, &a, "POST", &cancel, None, S::OK).await, cancelled);
        assert_eq!(ledger(&db, owner).await, (5,5,2,0,1));
        let events = read(&app, &a, &format!("/api/jobs/{id}/events"), "text/event-stream").await;
        let events = String::from_utf8(events).unwrap();
        assert_eq!(events.matches("event: job").count(), 2);
        assert!(events.contains("cancelled"));
        request(&app, &a, &format!("{POST}/{id}/audio"), None, S::NOT_FOUND).await;
        request_with_method(&app, &a, "POST", &format!("{POST}/{second_id}/cancel"), None, S::OK).await;
        expire(&db, id).await;
        assert!(!worker.run_once().await.unwrap());
        assert_eq!(ledger(&db, owner).await, (10,0,2,0,2));
        let tree = format!("/api/songs/{}/version-tree", saved["song_id"].as_str().unwrap());
        assert_eq!(request(&app, &a, &tree, None, S::OK).await.as_array().unwrap().len(), 1);
        assert_eq!(submit(&app, &a, &second_body).await["status"], "cancelled");
        let retry = json!({"draft_id":draft,"revision":2,"retry_of":second_id});
        let resubmitted = submit(&app, &a, &retry).await;
        assert_ne!(resubmitted["id"], second["id"]);
        assert_eq!(resubmitted["queue_position"], 1);
        assert_eq!(submit(&app, &a, &retry).await["id"], resubmitted["id"]);
        assert_eq!(ledger(&db, owner).await, (5,5,3,0,2));
        let rows = request(&app, &a, &history, None, S::OK).await;
        assert_eq!(rows.as_array().unwrap().len(), 3);
        assert_eq!(rows[1]["status"], "cancelled");
        assert_eq!(rows[2]["status"], "cancelled");

        // The shared queue also processes older jobs without a preview hold.
        // Even their owner cannot use the preview cancellation endpoint.
        let legacy = Workspace::new(db.clone(), owner)
            .create_job(None, "music", &json!({})).await.unwrap();
        let legacy_cancel = format!("{POST}/{}/cancel", legacy.id);
        request_with_method(&app, &a, "POST", &legacy_cancel, None, S::NOT_FOUND).await;
        sqlx::query("UPDATE generation_jobs SET available_at=now()-interval '1 minute' WHERE id=$1")
            .bind(legacy.id).execute(&db).await.unwrap();
        let behind = request(&app, &a, &history, None, S::OK).await;
        assert_eq!(behind.as_array().unwrap().len(), 3);
        assert_eq!(behind[0]["queue_position"], 1);
        let down = json!({"action":"down","queue_version":behind[0]["queue_version"]});
        request(&app, &a, &format!("{POST}/{}/priority", legacy.id), Some(down.clone()), S::NOT_FOUND).await;
        let moved = request(&app, &a, &format!("{POST}/{}/priority", resubmitted["id"].as_str().unwrap()),
            Some(down), S::OK).await;
        assert_eq!(moved["queue_position"], 2);
        sqlx::query("UPDATE generation_jobs SET status='running', attempts=1,
                     available_at=now()+interval '1 minute' WHERE id=$1")
            .bind(legacy.id).execute(&db).await.unwrap();
        let ready = request(&app, &a, &history, None, S::OK).await;
        assert_eq!(ready[0]["queue_position"], 1);
        assert_eq!(ready[0]["estimated_wait_seconds"], 2);
        assert_eq!(ledger(&db, owner).await, (5,5,3,0,2));
    }).await;
}

#[tokio::test]
async fn priority_migration_preserves_s25_order_and_nonqueued_jobs() {
    use sqlx::migrate::Migrate;

    super::with_schema(|db| async move {
        let migrations = sqlx::migrate!("./migrations");
        let mut conn = db.acquire().await.unwrap();
        conn.ensure_migrations_table().await.unwrap();
        for migration in migrations.iter().take_while(|m| m.version < 16) {
            conn.apply(migration).await.unwrap();
        }
        drop(conn);
        let owner = user(&db).await;
        sqlx::query(
            "INSERT INTO generation_jobs (user_id, kind, status, available_at)
             VALUES ($1,'music','queued',now()+interval '1 hour'),
                    ($1,'music','queued',now()), ($1,'music','queued',now()),
                    ($1,'music','running',now()), ($1,'music','failed',now()),
                    ($1,'music','succeeded',now()), ($1,'music','cancelled',now())",
        )
        .bind(owner)
        .execute(&db)
        .await
        .unwrap();
        let order = "SELECT id FROM generation_queue_positions ORDER BY queue_position";
        let before: Vec<Uuid> = sqlx::query_scalar(order).fetch_all(&db).await.unwrap();
        assert_eq!(before.len(), 3);
        migrations.run(&db).await.unwrap();
        let after: Vec<Uuid> = sqlx::query_scalar(order).fetch_all(&db).await.unwrap();
        assert_eq!(after, before);
        let priorities: Vec<i64> = sqlx::query_scalar(
            "SELECT queue_priority FROM generation_jobs ORDER BY queue_priority",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(priorities, vec![0, 0, 0, 0, 1, 2, 3]);
        let version: i64 = sqlx::query_scalar("SELECT version FROM generation_queue_state")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(version, 0);
    })
    .await;
}

#[tokio::test]
async fn queue_priority_is_persisted_scoped_versioned_and_rejects_nonqueued_jobs() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let owner_token = issue_token(&state, owner, "access", 60).unwrap();
        let other_token = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let draft_path = format!("/api/drafts/{draft}");
        let saved = save(
            &app,
            &owner_token,
            &draft_path,
            &start(&app, &owner_token).await,
            S::OK,
        )
        .await;
        let first = submit(&app, &owner_token, &json!({"draft_id":draft,"revision":1})).await;
        save(
            &app,
            &owner_token,
            &draft_path,
            &json!({"revision":1,"sections":[{"kind":"verse","text":"Second queue item"}]}),
            S::OK,
        )
        .await;
        let second = submit(&app, &owner_token, &json!({"draft_id":draft,"revision":2})).await;
        assert_eq!(
            (
                first["queue_position"].as_i64(),
                first["estimated_wait_seconds"].as_i64()
            ),
            (Some(1), Some(1))
        );
        assert_eq!(
            (
                second["queue_position"].as_i64(),
                second["estimated_wait_seconds"].as_i64()
            ),
            (Some(2), Some(2))
        );
        assert_eq!(
            (
                first["queue_version"].as_i64(),
                second["queue_version"].as_i64()
            ),
            (Some(1), Some(2))
        );

        let id = second["id"].as_str().unwrap();
        let priority = format!("{POST}/{id}/priority");
        let change =
            |action: &str, version: i64| Some(json!({"action":action,"queue_version":version}));
        request(&app, "", &priority, change("up", 2), S::UNAUTHORIZED).await;
        request(
            &app,
            &other_token,
            &priority,
            change("top", 1),
            S::NOT_FOUND,
        )
        .await;
        for invalid in [
            json!({"action":"up"}),
            json!({"action":"skip","queue_version":2}),
            json!({"action":"up","queue_version":-1}),
        ] {
            request(&app, &owner_token, &priority, Some(invalid), S::BAD_REQUEST).await;
        }

        // A boundary move is idempotent. The following swap uses the same version.
        let last = request(&app, &owner_token, &priority, change("down", 2), S::OK).await;
        assert_eq!(last, second);
        let moved = request(&app, &owner_token, &priority, change("up", 2), S::OK).await;
        assert_eq!(moved["queue_position"], 1);
        assert_eq!(moved["estimated_wait_seconds"], 1);
        assert_eq!(moved["queue_version"], 3);
        let stale = request(
            &app,
            &owner_token,
            &priority,
            change("down", 2),
            S::CONFLICT,
        )
        .await;
        assert_eq!(stale["error"]["code"], "generation_queue_conflict");
        let history = format!(
            "/api/songs/{}/generations",
            saved["song_id"].as_str().unwrap()
        );
        let rows = request(&app, &owner_token, &history, None, S::OK).await;
        assert_eq!(rows[0]["id"], second["id"]);
        assert_eq!(rows[0]["queue_position"], 1);
        assert_eq!(rows[1]["queue_position"], 2);
        assert_eq!(rows[1]["estimated_wait_seconds"], 2);
        assert_eq!(rows[1]["queue_version"], 3);

        let down = request(&app, &owner_token, &priority, change("down", 3), S::OK).await;
        assert_eq!(down["queue_position"], 2);
        assert_eq!(down["queue_version"], 4);
        // A different account's generic job occupies a global position, but stays private.
        Workspace::new(db.clone(), other)
            .create_job(None, "music", &json!({}))
            .await
            .unwrap();
        let down = request(&app, &owner_token, &priority, change("down", 5), S::OK).await;
        assert_eq!(down["queue_position"], 3);
        let top = request(&app, &owner_token, &priority, change("top", 6), S::OK).await;
        assert_eq!(top["queue_position"], 1);
        assert_eq!(top["estimated_wait_seconds"], 1);
        assert_eq!(top["queue_version"], 7);
        for action in ["top", "up"] {
            assert_eq!(
                request(&app, &owner_token, &priority, change(action, 7), S::OK).await,
                top
            );
        }
        let rows = request(&app, &owner_token, &history, None, S::OK).await;
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[1]["id"], first["id"]);
        assert_eq!(rows[1]["queue_position"], 2);
        assert_eq!(ledger(&db, owner).await, (0, 10, 2, 0, 0));

        // The worker must dispatch the newer job first after a move to the top.
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../target")
            .join(format!("quya-priority-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, store.clone());
        assert!(worker.run_once().await.unwrap());
        let done = request(&app, &owner_token, &format!("{POST}/{id}"), None, S::OK).await;
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["queue_version"], 8);
        assert_not_reorderable(&app, &owner_token, &top).await;
        store
            .discard(Uuid::parse_str(id).unwrap(), 1)
            .await
            .unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

fn queue_counts(mut queue: Value) -> Value {
    let items = queue.as_object_mut().unwrap().remove("items").unwrap();
    assert_eq!(queue["queued_count"], items.as_array().unwrap().len());
    queue
}

async fn queue_new_song(app: &Router, auth: &str) -> Uuid {
    let draft = Uuid::new_v4();
    let mut body = start(app, auth).await;
    body["start"]["project_name"] = json!(format!("Project {draft}"));
    save(app, auth, &format!("/api/drafts/{draft}"), &body, S::OK).await;
    let job = submit(app, auth, &json!({"draft_id":draft,"revision":1})).await;
    serde_json::from_value(job["id"].clone()).unwrap()
}

#[tokio::test]
async fn queue_pause_is_scoped_versioned_and_preserves_keyless_jobs() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        fund(&db, owner).await;
        fund(&db, other).await;
        keyless_channel(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let change =
            |paused: bool, version: i64| Some(json!({"paused":paused,"queue_version":version}));
        request(&app, "", PAUSE, change(true, 0), S::UNAUTHORIZED).await;
        for invalid in [
            json!({"paused":true}),
            json!({"queue_version":0}),
            json!({"paused":"true","queue_version":0}),
            json!({"paused":false,"queue_version":"0"}),
            json!({"paused":null,"queue_version":0}),
            json!({"paused":true,"queue_version":-1}),
            json!({"paused":true,"queue_version":0,"user_id":other}),
        ] {
            request(&app, &a, PAUSE, Some(invalid), S::BAD_REQUEST).await;
        }
        let initial = request(&app, &a, QUEUE, None, S::OK).await;
        assert_eq!(
            initial,
            json!({"paused":false,"resume_at":null,"queued_count":0,"items":[],"failed_count":0,
            "retryable_count":0,"queue_version":0})
        );
        assert_eq!(
            request(&app, &a, PAUSE, change(false, 0), S::OK).await,
            initial
        );
        let first = queue_new_song(&app, &a).await;
        request(&app, &a, PAUSE, change(true, 0), S::CONFLICT).await;
        let paused = request(&app, &a, PAUSE, change(true, 1), S::OK).await;
        assert_eq!(paused["items"][0]["id"], json!(first));
        assert_eq!(paused["items"][0]["queue_position"], 1);
        assert_eq!(paused["items"][0]["estimated_wait_seconds"], Value::Null);
        assert_eq!(
            queue_counts(paused.clone()),
            json!({"paused":true,"resume_at":null,"queued_count":1,"failed_count":0,
            "retryable_count":0,"queue_version":2})
        );
        assert_eq!(
            request(&app, &a, PAUSE, change(true, 2), S::OK).await,
            paused
        );
        assert_eq!(request(&app, &a, QUEUE, None, S::OK).await, paused);
        assert_eq!(request(&app, &b, QUEUE, None, S::OK).await["paused"], false);

        let second = queue_new_song(&app, &a).await;
        let foreign = queue_new_song(&app, &b).await;
        let repo = Workspace::new(db.clone(), owner);
        let queued = repo.generation_queue().await.unwrap();
        assert!(queued.paused);
        assert_eq!((queued.queued_count, queued.queue_version), (2, 4));
        let other_repo = Workspace::new(db.clone(), other);
        let ready = other_repo.generation(foreign).await.unwrap();
        assert_eq!(
            (ready.queue_position, ready.estimated_wait_seconds),
            (Some(3), Some(1))
        );
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../target")
            .join(format!("quya-queue-pause-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, store.clone());
        assert!(worker.run_once().await.unwrap());
        assert_eq!(
            other_repo.generation(foreign).await.unwrap().version_number,
            Some(2)
        );
        assert!(!worker.run_once().await.unwrap());
        request(&app, &a, PAUSE, change(false, 4), S::CONFLICT).await;
        for (id, position) in [(first, 1), (second, 2)] {
            let job = repo.generation(id).await.unwrap();
            assert!(job.mock);
            assert_eq!(job.mock_reason.as_deref(), Some("missing_key"));
            assert_eq!(job.queue_position, Some(position));
            assert_eq!(job.estimated_wait_seconds, None);
            assert_eq!(job.attempts, 0);
            assert_eq!(repo.job_events(id, 0).await.unwrap().len(), 1);
        }
        assert_eq!(ledger(&db, owner).await, (0, 10, 2, 0, 0));
        let resumed = request(&app, &a, PAUSE, change(false, 5), S::OK).await;
        assert_eq!(resumed["paused"], false);
        assert_eq!(resumed["queue_version"], 6);
        assert_eq!(
            repo.generation(first).await.unwrap().estimated_wait_seconds,
            Some(1)
        );
        assert!(worker.run_once().await.unwrap());
        assert!(repo.generation(first).await.unwrap().version_id.is_some());
        assert_eq!(repo.generation(second).await.unwrap().attempts, 0);
        assert!(worker.run_once().await.unwrap());
        assert!(!worker.run_once().await.unwrap());
        assert_eq!(ledger(&db, owner).await, (0, 0, 2, 2, 0));
        for id in [first, second, foreign] {
            store.discard(id, 1).await.unwrap();
        }
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn queue_pause_schedules_replace_cancel_and_expire_under_the_claim_lock() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let id = queue_new_song(&app, &auth).await;
        let repo = Workspace::new(db.clone(), owner);
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../target")
            .join(format!("quya-resume-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, store.clone());
        let deadline: time::OffsetDateTime =
            sqlx::query_scalar("SELECT statement_timestamp() + interval '1 hour'")
                .fetch_one(&db)
                .await
                .unwrap();
        let future = deadline
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        let schedule =
            |version: i64| Some(json!({"paused":true,"resume_at":future,"queue_version":version}));
        let make_due = "UPDATE generation_queue_pauses SET resume_at=statement_timestamp()
                        WHERE user_id=$1 AND resume_at IS NOT NULL";
        for invalid in [
            json!({"paused":false,"resume_at":future,"queue_version":1}),
            json!({"paused":true,"resume_at":"2000-01-01T00:00:00Z","queue_version":1}),
            json!({"paused":true,"resume_at":"20:30","queue_version":1}),
            json!({"paused":true,"resume_at":3600,"queue_version":1}),
        ] {
            request(&app, &auth, PAUSE, Some(invalid), S::BAD_REQUEST).await;
        }
        let paused = request(&app, &auth, PAUSE, schedule(1), S::OK).await;
        assert_eq!(paused["resume_at"], future);
        assert_eq!(paused["queue_version"], 2);
        assert_eq!(
            request(&app, &auth, PAUSE, schedule(2), S::OK).await,
            paused
        );
        assert!(!worker.run_once().await.unwrap());
        let queued = repo.generation(id).await.unwrap();
        assert_eq!(
            (queued.queue_position, queued.estimated_wait_seconds),
            (Some(1), None)
        );
        let resume = Some(json!({"paused":false,"queue_version":2}));
        let active = request(&app, &auth, PAUSE, resume.clone(), S::OK).await;
        assert_eq!(active["resume_at"], Value::Null);
        assert_eq!(active["paused"], false);
        assert_eq!(active["queue_version"], 3);
        assert_eq!(
            repo.generation(id).await.unwrap().estimated_wait_seconds,
            Some(1)
        );

        request(&app, &auth, PAUSE, schedule(3), S::OK).await;
        sqlx::query(make_due)
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        // The new manual pause wins before the worker checks the old deadline.
        let manual = Some(json!({"paused":true,"resume_at":null,"queue_version":4}));
        let replaced = request(&app, &auth, PAUSE, manual, S::OK).await;
        assert_eq!(replaced["queue_version"], 5);
        assert_eq!(replaced["resume_at"], Value::Null);
        request(&app, &auth, PAUSE, resume, S::CONFLICT).await;
        assert!(!worker.run_once().await.unwrap());
        assert_eq!(request(&app, &auth, QUEUE, None, S::OK).await, replaced);

        request(&app, &auth, PAUSE, schedule(5), S::OK).await;
        sqlx::query(make_due)
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        assert!(worker.run_once().await.unwrap());
        let after = repo.generation_queue().await.unwrap();
        assert!(!after.paused);
        assert_eq!(after.resume_at, None);
        assert_eq!(after.queue_version, 8); // One sweep and one claim.
        assert!(repo.generation(id).await.unwrap().version_id.is_some());
        request(&app, &auth, PAUSE, schedule(6), S::CONFLICT).await;

        // Idle polls must commit the expiry even without a claim.
        request(&app, &auth, PAUSE, schedule(8), S::OK).await;
        sqlx::query(make_due)
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        assert!(!worker.run_once().await.unwrap());
        assert!(!worker.run_once().await.unwrap());
        let empty = repo.generation_queue().await.unwrap();
        assert!(!empty.paused);
        assert_eq!(empty.queue_version, 10);
        store.discard(id, 1).await.unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn queue_pause_preserves_batch_retry_receipts_and_priority_on_resume() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let repo = Workspace::new(db.clone(), owner);
        let at = |version: i64| Some(json!({"queue_version":version}));
        let top = |version: i64| Some(json!({"action":"top","queue_version":version}));

        // Pausing an empty queue must also cover future submissions and retries.
        let pause = Some(json!({"paused":true,"queue_version":0}));
        let empty = request(&app, &auth, PAUSE, pause.clone(), S::OK).await;
        assert_eq!(empty["queue_version"], 1);
        assert_eq!(empty["queued_count"], 0);
        request(&app, &auth, PAUSE, pause, S::CONFLICT).await;
        let source = failed_song(&db, &app, &auth, owner).await;
        let first = queue_new_song(&app, &auth).await;
        let before = request(&app, &auth, QUEUE, None, S::OK).await;
        assert_eq!(
            queue_counts(before),
            json!({"paused":true,"resume_at":null,"queued_count":1,"failed_count":1,
            "retryable_count":1,"queue_version":3})
        );
        request(&app, &auth, RETRY_FAILED, at(2), S::CONFLICT).await;
        let receipt = request(&app, &auth, RETRY_FAILED, at(3), S::OK).await;
        let next: Uuid =
            serde_json::from_value(receipt["retries"].get(source.to_string()).unwrap().clone())
                .unwrap();
        assert_ne!(source, next);
        assert_eq!(
            receipt,
            json!({"retried_count":1,"skipped_count":0,"failed_count":0,
            "queue_version":4,"retries":{(source.to_string()):next}})
        );
        assert_eq!(repo.generation(next).await.unwrap().queue_position, Some(2));

        let priority = format!("{POST}/{next}/priority");
        let stale = request(&app, &auth, &priority, top(3), S::CONFLICT).await;
        assert_eq!(stale["error"]["code"], "generation_queue_conflict");
        let moved = request(&app, &auth, &priority, top(4), S::OK).await;
        assert_eq!(moved["queue_position"], 1);
        assert_eq!(moved["estimated_wait_seconds"], Value::Null);
        assert_eq!(moved["queue_version"], 5);
        request(&app, &auth, CANCEL_ALL, at(4), S::CONFLICT).await;
        let after = request(&app, &auth, QUEUE, None, S::OK).await;
        assert_eq!(after["items"][0]["id"], json!(next));
        assert_eq!(after["items"][1]["id"], json!(first));
        assert_eq!(
            queue_counts(after),
            json!({"paused":true,"resume_at":null,"queued_count":2,"failed_count":1,
            "retryable_count":0,"queue_version":5})
        );
        assert_eq!(ledger(&db, owner).await, (0, 10, 3, 0, 1));

        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../target")
            .join(format!("quya-paused-retry-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, store.clone());
        assert!(!worker.run_once().await.unwrap());
        let resume = Some(json!({"paused":false,"queue_version":5}));
        let resumed = request(&app, &auth, PAUSE, resume, S::OK).await;
        assert_eq!(resumed["queue_version"], 6);
        assert!(worker.run_once().await.unwrap());
        assert!(repo.generation(next).await.unwrap().version_id.is_some());
        assert_eq!(repo.generation(first).await.unwrap().attempts, 0);
        let cancelled = request(&app, &auth, CANCEL_ALL, at(7), S::OK).await;
        assert_eq!(cancelled["cancelled_count"], 1);
        assert_eq!(ledger(&db, owner).await, (5, 0, 3, 1, 2));
        store.discard(next, 1).await.unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn queue_pause_leaves_running_attempts_and_recovers_expired_leases() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let id = queue_new_song(&app, &auth).await;
        sqlx::query(
            "UPDATE generation_jobs SET status='running', attempts=1,
                     available_at=now()+interval '1 hour' WHERE id=$1",
        )
        .bind(id)
        .execute(&db)
        .await
        .unwrap();
        let repo = Workspace::new(db.clone(), owner);
        let worker = Worker::new(db.clone(), MockProvider);
        let paused = request(
            &app,
            &auth,
            PAUSE,
            Some(json!({"paused":true,"queue_version":1})),
            S::OK,
        )
        .await;
        assert_eq!(paused["queued_count"], 0);
        assert!(paused["paused"].as_bool().unwrap());
        assert!(!worker.run_once().await.unwrap());
        assert_eq!(
            repo.generation(id).await.unwrap().status,
            quya_server::domain::JobStatus::Running
        );
        expire(&db, id).await;
        assert!(worker.run_once().await.unwrap());
        expire(&db, id).await;
        assert!(!worker.run_once().await.unwrap());
        let retry = repo.generation(id).await.unwrap();
        assert_eq!(retry.status, quya_server::domain::JobStatus::Queued);
        assert_eq!(retry.error_code.as_deref(), Some("lease_expired"));
        assert_eq!(retry.attempts, 1);
        assert_eq!(ledger(&db, owner).await, (5, 5, 1, 0, 0));
    })
    .await;
}

#[tokio::test]
async fn cancel_all_is_account_scoped_versioned_and_atomic() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        fund_amount(&db, owner, 30).await;
        fund(&db, other).await;
        let repo = Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let at = |version: i64| Some(json!({"queue_version":version}));
        request(&app, "", QUEUE, None, S::UNAUTHORIZED).await;
        request(&app, "", CANCEL_ALL, at(0), S::UNAUTHORIZED).await;
        for invalid in [
            json!({}),
            json!({"queue_version":-1}),
            json!({"queue_version":"1"}),
            json!({"queue_version":0,"user_id":other}),
            json!({"queue_version":0,"ids":[]}),
        ] {
            request(&app, &a, CANCEL_ALL, Some(invalid), S::BAD_REQUEST).await;
        }

        // Seed nonqueued states and a legacy entry with no preview hold.
        let legacy = repo.create_job(None, "music", &json!({})).await.unwrap();
        let cancelled = queue_new_song(&app, &a).await;
        request_with_method(
            &app,
            &a,
            "POST",
            &format!("{POST}/{cancelled}/cancel"),
            None,
            S::OK,
        )
        .await;
        let mut untouched = vec![legacy.id, cancelled];
        for status in ["running", "succeeded", "failed"] {
            let id = queue_new_song(&app, &a).await;
            let hold: Uuid = sqlx::query_scalar(
                "UPDATE generation_jobs SET status=$2, attempts=1 WHERE id=$1 RETURNING freeze_id",
            )
            .bind(id)
            .bind(status)
            .fetch_one(&db)
            .await
            .unwrap();
            if status != "running" {
                let cost = if status == "succeeded" { 5 } else { 0 };
                repo.settle(hold, cost, &format!("generation:{id}:close"))
                    .await
                    .unwrap();
            }
            untouched.push(id);
        }
        // A synthetic retry with a different hold makes count * current price incorrect.
        let first = Uuid::new_v4();
        let hold = repo
            .freeze(7, &format!("generation:{first}:hold"))
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO generation_jobs (id, user_id, song_id, kind, source_draft_id,
                source_revision, params, freeze_id, attempts, error_code, available_at)
             SELECT $1, user_id, song_id, kind, source_draft_id, source_revision, params,
                    $2, 1, 'provider_timeout', now()+interval '1 hour'
             FROM generation_jobs WHERE id=$3",
        )
        .bind(first)
        .bind(hold.id)
        .bind(cancelled)
        .execute(&db)
        .await
        .unwrap();
        let second = queue_new_song(&app, &a).await;
        let before = request(&app, &a, QUEUE, None, S::OK).await;
        assert_eq!(before["queued_count"], 2);
        let stale = before["queue_version"].as_i64().unwrap();
        untouched.push(queue_new_song(&app, &b).await);
        let snapshot = request(&app, &a, QUEUE, None, S::OK).await;
        let version = stale + 1;
        assert_eq!(
            queue_counts(snapshot.clone()),
            json!({"paused":false,"resume_at":null,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":version})
        );
        assert_eq!(
            request(&app, &b, QUEUE, None, S::OK).await["queued_count"],
            1
        );
        let read_jobs = "SELECT to_jsonb(j) FROM generation_jobs j WHERE id=ANY($1) ORDER BY id";
        let original: Vec<Value> = sqlx::query_scalar(read_jobs)
            .bind(&untouched)
            .fetch_all(&db)
            .await
            .unwrap();
        request(&app, &a, CANCEL_ALL, at(stale), S::CONFLICT).await;
        assert_eq!(ledger(&db, owner).await, (8, 17, 6, 1, 2));

        // Fail the second refund after the first has posted. Neither cancellation may survive.
        sqlx::query(&format!(
            "ALTER TABLE credit_ledger ADD CONSTRAINT stop_second
            CHECK (idempotency_key <> 'generation:{second}:close') NOT VALID"
        ))
        .execute(&db)
        .await
        .unwrap();
        request(&app, &a, CANCEL_ALL, at(version), S::INTERNAL_SERVER_ERROR).await;
        assert_eq!(request(&app, &a, QUEUE, None, S::OK).await, snapshot);
        assert_eq!(ledger(&db, owner).await, (8, 17, 6, 1, 2));
        sqlx::query("ALTER TABLE credit_ledger DROP CONSTRAINT stop_second")
            .execute(&db)
            .await
            .unwrap();

        let result = request(&app, &a, CANCEL_ALL, at(version), S::OK).await;
        assert_eq!(
            result,
            json!({"cancelled_count":2,"refunded_credits":12,"queue_version":version+1})
        );
        request(&app, &a, CANCEL_ALL, at(version), S::CONFLICT).await;
        assert_eq!(
            request(&app, &a, CANCEL_ALL, at(version + 1), S::OK).await,
            json!({"cancelled_count":0,"refunded_credits":0,"queue_version":version+1})
        );
        assert_eq!(
            request(&app, &a, QUEUE, None, S::OK).await,
            json!({"paused":false,"resume_at":null,"queued_count":0,"items":[],"failed_count":1,"retryable_count":1,"queue_version":version+1})
        );
        for id in [first, second] {
            let job = request_with_method(
                &app,
                &a,
                "POST",
                &format!("{POST}/{id}/cancel"),
                None,
                S::OK,
            )
            .await;
            assert_eq!(job["status"], "cancelled");
            assert!(job["error_code"].is_null() && job["queue_position"].is_null());
            assert!(job["version_id"].is_null());
            assert_eq!(job["queue_version"], version + 1);
            let events: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM generation_job_events WHERE job_id=$1 AND status='cancelled'",
            )
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(events, 1);
        }
        assert_eq!(
            sqlx::query_scalar::<_, Value>(read_jobs)
                .bind(&untouched)
                .fetch_all(&db)
                .await
                .unwrap(),
            original
        );
        assert_eq!(ledger(&db, owner).await, (20, 5, 6, 1, 4));
        assert_eq!(ledger(&db, other).await, (5, 5, 1, 0, 0));
    })
    .await;
}

async fn failed_song(db: &PgPool, app: &Router, auth: &str, owner: Uuid) -> Uuid {
    let id = queue_new_song(app, auth).await;
    fail_and_refund(db, owner, id).await;
    id
}

async fn fail_and_refund(db: &PgPool, owner: Uuid, id: Uuid) {
    let hold: Uuid = sqlx::query_scalar(
        "UPDATE generation_jobs SET status='failed', attempts=3, error_code='artifact_unavailable'
         WHERE id=$1 RETURNING freeze_id",
    )
    .bind(id)
    .fetch_one(db)
    .await
    .unwrap();
    Workspace::new(db.clone(), owner)
        .refund(hold, &format!("generation:{id}:close"))
        .await
        .unwrap();
}

#[tokio::test]
async fn retry_failed_uses_the_latest_attempt_of_each_saved_revision() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let repo = Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let path = format!("/api/drafts/{draft}");
        let initial = start(&app, &auth).await;
        save(&app, &auth, &path, &initial, S::OK).await;
        let body = json!({"draft_id":draft, "revision":1});
        let first = submit(&app, &auth, &body).await;
        let first: Uuid = serde_json::from_value(first["id"].clone()).unwrap();
        fail_and_refund(&db, owner, first).await;
        let latest = repo.replay_generation(first).await.unwrap().id;
        fail_and_refund(&db, owner, latest).await;

        let changed = json!({"revision":1,"sections":[{"kind":"verse","text":"Second revision"}]});
        save(&app, &auth, &path, &changed, S::OK).await;
        let body = json!({"draft_id":draft, "revision":2});
        let second = submit(&app, &auth, &body).await;
        let second: Uuid = serde_json::from_value(second["id"].clone()).unwrap();
        fail_and_refund(&db, owner, second).await;
        let queue = repo.generation_queue().await.unwrap();
        assert_eq!((queue.failed_count, queue.retryable_count), (3, 2));
        let payload = Some(json!({"queue_version":queue.queue_version}));
        let result = request(&app, &auth, RETRY_FAILED, payload, S::OK).await;
        assert_eq!(result["retried_count"], 2);
        assert_eq!(result["skipped_count"], 1);
        assert_eq!(result["failed_count"], 0);
        let retries = result["retries"].as_object().unwrap();
        assert!(!retries.contains_key(&first.to_string()));
        for (source, expected) in [
            (latest, &initial["sections"]),
            (second, &changed["sections"]),
        ] {
            let id: Uuid =
                serde_json::from_value(retries.get(&source.to_string()).unwrap().clone()).unwrap();
            let sections: Value =
                sqlx::query_scalar("SELECT params->'sections' FROM generation_jobs WHERE id=$1")
                    .bind(id)
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert_eq!(&sections, expected);
        }
        let after = repo.generation_queue().await.unwrap();
        assert_eq!(after.queue_version, queue.queue_version + 1);
        assert_eq!((after.queued_count, after.retryable_count), (2, 0));
        assert_eq!(ledger(&db, owner).await, (0, 10, 5, 0, 3));
    })
    .await;
}

#[tokio::test]
async fn retry_failed_is_scoped_versioned_and_isolates_each_hold() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        fund_amount(&db, owner, 30).await;
        fund(&db, other).await;
        let repo = Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let at = |version: i64| Some(json!({"queue_version":version}));
        request(&app, "", RETRY_FAILED, at(0), S::UNAUTHORIZED).await;
        for invalid in [
            json!({}), json!({"queue_version":-1}), json!({"queue_version":"0"}),
            json!({"queue_version":0,"user_id":other}), json!({"queue_version":0,"ids":[]}),
        ] {
            request(&app, &a, RETRY_FAILED, Some(invalid), S::BAD_REQUEST).await;
        }
        assert_eq!(
            request(&app, &a, RETRY_FAILED, at(0), S::OK).await,
            json!({"retried_count":0,"skipped_count":0,"failed_count":0,"queue_version":0,"retries":{}})
        );

        let first = failed_song(&db, &app, &a, owner).await;
        let blocked = failed_song(&db, &app, &a, owner).await;
        let second = failed_song(&db, &app, &a, owner).await;
        let unfunded = failed_song(&db, &app, &a, owner).await;
        let replaced = failed_song(&db, &app, &a, owner).await;
        let superseded = failed_song(&db, &app, &a, owner).await;
        let open_hold = queue_new_song(&app, &a).await;
        let legacy = repo.create_job(None, "music", &json!({})).await.unwrap().id;
        sqlx::query("UPDATE generation_jobs SET status='failed' WHERE id IN ($1,$2)")
            .bind(open_hold).bind(legacy).execute(&db).await.unwrap();
        let active = repo.replay_generation(replaced).await.unwrap().id;
        let cancelled = repo.replay_generation(superseded).await.unwrap().id;
        repo.cancel_generation(cancelled).await.unwrap();
        let running = queue_new_song(&app, &a).await;
        let succeeded = queue_new_song(&app, &a).await;
        sqlx::query("UPDATE generation_jobs SET status='running' WHERE id=$1")
            .bind(running).execute(&db).await.unwrap();
        let hold: Uuid = sqlx::query_scalar(
            "UPDATE generation_jobs SET status='succeeded' WHERE id=$1 RETURNING freeze_id")
            .bind(succeeded).fetch_one(&db).await.unwrap();
        repo.settle(hold, 5, &format!("generation:{succeeded}:close")).await.unwrap();
        let stale = repo.generation_queue().await.unwrap().queue_version;
        let foreign = failed_song(&db, &app, &b, other).await;
        let original_ids = vec![first, blocked, second, unfunded, replaced, superseded,
            open_hold, legacy, active, cancelled, running, succeeded, foreign];
        let read = "SELECT to_jsonb(j) FROM generation_jobs j WHERE id=ANY($1) ORDER BY id";
        let originals: Vec<Value> = sqlx::query_scalar(read)
            .bind(&original_ids).fetch_all(&db).await.unwrap();
        let version = stale + 1;
        let snapshot = request(&app, &a, QUEUE, None, S::OK).await;
        assert_eq!(queue_counts(snapshot.clone()), json!({"paused":false,"resume_at":null,"queued_count":1,"failed_count":7,"retryable_count":5,"queue_version":version}));
        assert_eq!(request(&app, &b, QUEUE, None, S::OK).await["failed_count"], 1);
        request(&app, &a, RETRY_FAILED, at(stale), S::CONFLICT).await;
        assert_eq!(request(&app, &a, QUEUE, None, S::OK).await, snapshot);
        assert_eq!(ledger(&db, owner).await, (10, 15, 11, 1, 7));

        // Force an INSERT failure *after* the freeze. The next song can still
        // use those five credits. The fourth eligible attempt lacks funds.
        let song: Uuid = sqlx::query_scalar("SELECT song_id FROM generation_jobs WHERE id=$1")
            .bind(blocked).fetch_one(&db).await.unwrap();
        sqlx::query(&format!(
            "ALTER TABLE generation_jobs ADD CONSTRAINT stop_retry
             CHECK (song_id <> '{song}' OR status <> 'queued') NOT VALID"
        )).execute(&db).await.unwrap();
        let result = request(&app, &a, RETRY_FAILED, at(version), S::OK).await;
        assert_eq!(result["retried_count"], 2);
        assert_eq!(result["skipped_count"], 2);
        assert_eq!(result["failed_count"], 3);
        assert_eq!(result["queue_version"], version + 1);
        let retries = result["retries"].as_object().unwrap();
        assert_eq!(retries.len(), 2);
        for source in [first, second] {
            let new_id: Uuid = serde_json::from_value(retries.get(&source.to_string()).unwrap().clone()).unwrap();
            assert_ne!(new_id, source);
            let matching: bool = sqlx::query_scalar(
                "SELECT n.user_id=j.user_id AND n.song_id=j.song_id
                     AND n.source_draft_id=j.source_draft_id AND n.source_revision=j.source_revision
                     AND n.params=j.params AND n.freeze_id<>j.freeze_id
                     AND n.status='queued' AND n.attempts=0 AND n.error_code IS NULL
                 FROM generation_jobs n, generation_jobs j WHERE n.id=$1 AND j.id=$2")
                .bind(new_id).bind(source).fetch_one(&db).await.unwrap();
            assert!(matching);
            assert_eq!(repo.job_events(new_id, 0).await.unwrap().len(), 1);
        }
        assert_eq!(ledger(&db, owner).await, (0, 25, 13, 1, 7));
        request(&app, &a, RETRY_FAILED, at(version), S::CONFLICT).await;
        assert_eq!(
            request(&app, &a, RETRY_FAILED, at(version + 1), S::OK).await,
            json!({"retried_count":0,"skipped_count":4,"failed_count":3,"queue_version":version+1,"retries":{}})
        );
        assert_eq!(ledger(&db, owner).await, (0, 25, 13, 1, 7));
        assert_eq!(ledger(&db, other).await, (10, 0, 1, 0, 1));
        assert_eq!(sqlx::query_scalar::<_, Value>(read)
            .bind(&original_ids).fetch_all(&db).await.unwrap(), originals);
        let retried: Uuid = serde_json::from_value(retries.get(&first.to_string()).unwrap().clone()).unwrap();
        repo.cancel_generation(retried).await.unwrap();
        repo.cancel_generation(retried).await.unwrap();
        assert_eq!(ledger(&db, owner).await, (5, 20, 13, 1, 8));
    }).await;
}

#[tokio::test]
async fn retry_failed_requires_a_full_refund_before_creating_a_new_hold() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let id = queue_new_song(&app, &auth).await;
        let hold: Uuid = sqlx::query_scalar(
            "UPDATE generation_jobs SET status='failed', attempts=3,
                    error_code='artifact_unavailable'
             WHERE id=$1 RETURNING freeze_id",
        )
        .bind(id)
        .fetch_one(&db)
        .await
        .unwrap();
        Workspace::new(db.clone(), owner)
            .settle(hold, 1, &format!("generation:{id}:close"))
            .await
            .unwrap();

        let snapshot = Workspace::new(db.clone(), owner)
            .generation_queue()
            .await
            .unwrap();
        assert_eq!((snapshot.failed_count, snapshot.retryable_count), (1, 1));
        let jobs_before: i64 =
            sqlx::query_scalar("SELECT count(*) FROM generation_jobs WHERE user_id=$1")
                .bind(owner)
                .fetch_one(&db)
                .await
                .unwrap();
        let result = request(
            &app,
            &auth,
            RETRY_FAILED,
            Some(json!({"queue_version":snapshot.queue_version})),
            S::OK,
        )
        .await;
        assert_eq!(
            result,
            json!({"retried_count":0,"skipped_count":0,"failed_count":1,
                "queue_version":snapshot.queue_version,"retries":{}})
        );
        let jobs_after: i64 =
            sqlx::query_scalar("SELECT count(*) FROM generation_jobs WHERE user_id=$1")
                .bind(owner)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(jobs_after, jobs_before);
        assert_eq!(ledger(&db, owner).await, (9, 0, 1, 1, 0));
    })
    .await;
}

#[test]
fn rename_errors_have_distinct_status_codes() {
    use quya_server::generations::GenerationError::*;

    for (error, status, code) in [
        (InvalidProfileCopy, S::BAD_REQUEST, "invalid_request"),
        (InvalidProfileName, S::BAD_REQUEST, "invalid_request"),
        (
            Database(sqlx::Error::RowNotFound),
            S::NOT_FOUND,
            "not_found",
        ),
        (ProfileNameTaken, S::CONFLICT, "profile_name_taken"),
    ] {
        let api = crate::ApiError::from(error);
        assert_eq!((api.status, api.code), (status, code));
    }
}

#[tokio::test]
async fn rename_requires_a_session_before_processing_the_copy() {
    let app = app_with_state(AppState::unconfigured());
    let body = json!({"provider_profile":"fast","provider_profile_copy":1,"name":"Orbit"});
    request(&app, "", RENAME, Some(body), S::UNAUTHORIZED).await;
    request(&app, "", RENAME, Some(json!({})), S::UNAUTHORIZED).await;
}

#[tokio::test]
async fn delete_requires_a_session_and_reports_a_missing_copy() {
    use quya_server::generations::GenerationError;

    let app = app_with_state(AppState::unconfigured());
    let body = json!({"provider_profile":"fast","provider_profile_copy":1});
    request(&app, "", DELETE_COPY, Some(body), S::UNAUTHORIZED).await;
    request(&app, "", DELETE_COPY, Some(json!({})), S::UNAUTHORIZED).await;
    let missing = crate::ApiError::from(GenerationError::ProfileCopyNotFound);
    assert_eq!(
        (missing.status, missing.code),
        (S::NOT_FOUND, "profile_copy_not_found")
    );
}

#[tokio::test]
async fn default_profile_requires_a_session() {
    let app = app_with_state(AppState::unconfigured());
    request(&app, "", PROFILES, None, S::UNAUTHORIZED).await;
    request(
        &app,
        "",
        DEFAULT_PROFILE,
        Some(json!({"provider_profile":"fast"})),
        S::UNAUTHORIZED,
    )
    .await;
    request(&app, "", DEFAULT_PROFILE, Some(json!({})), S::UNAUTHORIZED).await;
}

#[tokio::test]
async fn default_profile_is_private_and_applies_only_to_new_implicit_previews() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund_amount(&db, owner, 15).await;
        keyless_channel(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, user(&db).await, "access", 60).unwrap();
        let app = app_with_state(state);
        let high = json!({"provider_profile":"high_quality"});
        let copy = json!({"provider_profile":"fast", "provider_profile_copy":1});
        assert_eq!(
            request(&app, &a, PROFILES, None, S::OK).await,
            json!({"copies":[]})
        );
        for invalid in [
            json!({"provider_profile":"fast","provider_profile_copy":0}),
            json!({"provider_profile":"fast","provider_profile_copy":-1}),
            json!({"provider_profile":"fast","user_id":owner}),
        ] {
            request(&app, &a, DEFAULT_PROFILE, Some(invalid), S::BAD_REQUEST).await;
        }
        request(
            &app,
            &a,
            DUPLICATE,
            Some(json!({"provider_profile":"fast"})),
            S::CREATED,
        )
        .await;
        request(&app, &b, DEFAULT_PROFILE, Some(high.clone()), S::OK).await;
        request(&app, &b, DEFAULT_PROFILE, Some(copy.clone()), S::NOT_FOUND).await;
        assert_eq!(
            request(&app, &b, PROFILES, None, S::OK).await,
            json!({"copies":[], "default_profile":high})
        );
        for target in [&high, &copy, &copy] {
            assert_eq!(
                request(&app, &a, DEFAULT_PROFILE, Some(target.clone()), S::OK).await,
                *target
            );
        }
        let mut rename = copy.clone();
        rename["name"] = json!("Orbit");
        let named = request(&app, &a, RENAME, Some(rename), S::OK).await;
        assert_eq!(
            request(&app, &a, PROFILES, None, S::OK).await,
            json!({"copies":[named],"default_profile":copy})
        );
        let draft = Uuid::new_v4();
        save(
            &app,
            &a,
            &format!("/api/drafts/{draft}"),
            &start(&app, &a).await,
            S::OK,
        )
        .await;
        let body = json!({"draft_id":draft,"revision":1});
        let job = submit(&app, &a, &body).await;
        assert_eq!(job["provider_profile"], "fast");
        assert_eq!(job["provider_profile_copy"], 1);
        assert_eq!(job["provider_profile_name"], "Orbit");
        request(&app, &a, DELETE_COPY, Some(copy), S::OK).await;
        assert_eq!(
            request(&app, &a, PROFILES, None, S::OK).await,
            json!({"copies":[]})
        );
        assert_eq!(
            submit(&app, &a, &body).await["provider_profile_name"],
            "Orbit"
        );
        assert_eq!(
            request(&app, &b, PROFILES, None, S::OK).await["default_profile"],
            high
        );
        let fallback = Uuid::new_v4();
        save(
            &app,
            &a,
            &format!("/api/drafts/{fallback}"),
            &start(&app, &a).await,
            S::OK,
        )
        .await;
        let implicit = json!({"draft_id":fallback, "revision":1});
        let preview = submit(&app, &a, &implicit).await;
        assert_eq!(preview["provider_profile"], "balanced");
        assert!(preview["provider_profile_copy"].is_null());
        assert!(preview["provider_profile_name"].is_null());

        request(&app, &a, DEFAULT_PROFILE, Some(high), S::OK).await;
        let other = Uuid::new_v4();
        save(
            &app,
            &a,
            &format!("/api/drafts/{other}"),
            &start(&app, &a).await,
            S::OK,
        )
        .await;
        let explicit = json!({"draft_id":other,"revision":1,"provider_profile":"balanced"});
        assert_eq!(
            submit(&app, &a, &explicit).await["provider_profile"],
            "balanced"
        );
    })
    .await;
}

#[tokio::test]
async fn duplicate_simulation_tiers_are_private_and_frozen() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        keyless_channel(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, user(&db).await, "access", 60).unwrap();
        let app = app_with_state(state);
        let fast = json!({"provider_profile":"fast"});
        request(&app, "", COPIES, None, S::UNAUTHORIZED).await;
        request(&app, "", DUPLICATE, Some(fast.clone()), S::UNAUTHORIZED).await;
        for invalid in [
            json!({"provider_profile":"fast", "api_key":null}),
            json!({"provider_profile":"fast", "provider_profile_copy":0}),
            json!({"provider_profile":"unknown"}),
        ] {
            request(&app, &a, DUPLICATE, Some(invalid), S::BAD_REQUEST).await;
        }
        let first = request(&app, &a, DUPLICATE, Some(fast.clone()), S::CREATED).await;
        assert_eq!(first, json!({"provider_profile":"fast", "provider_profile_copy":1, "name":"Fast (copy)"}));
        let source = json!({"provider_profile":"fast", "provider_profile_copy":1});
        request(&app, &b, DUPLICATE, Some(source.clone()), S::NOT_FOUND).await;
        assert_eq!(request(&app, &b, COPIES, None, S::OK).await, json!([]));
        let second = request(&app, &a, DUPLICATE, Some(source), S::CREATED).await;
        assert_eq!(second["name"], "Fast (copy 2)");
        assert_eq!(request(&app, &a, COPIES, None, S::OK).await, json!([first, second]));
        let rename = json!({"provider_profile":"fast","provider_profile_copy":2,"name":"  夜曲 🎧  "});
        request(&app, "", RENAME, Some(rename.clone()), S::UNAUTHORIZED).await;
        request(&app, &b, RENAME, Some(rename.clone()), S::NOT_FOUND).await;
        for invalid in [
            json!({"provider_profile":"fast","name":"New"}),
            json!({"provider_profile":"fast","provider_profile_copy":0,"name":"New"}),
            json!({"provider_profile":"fast","provider_profile_copy":1,"name":"  "}),
            json!({"provider_profile":"fast","provider_profile_copy":1,"name":"x".repeat(41)}),
            json!({"provider_profile":"fast","provider_profile_copy":1,"name":"New","user_id":null}),
        ] {
            request(&app, &a, RENAME, Some(invalid), S::BAD_REQUEST).await;
        }
        let named = request(&app, &a, RENAME, Some(rename.clone()), S::OK).await;
        assert_eq!(named, json!({"provider_profile":"fast","provider_profile_copy":2,"name":"夜曲 🎧","renamed":true}));
        assert_eq!(request(&app, &a, RENAME, Some(rename.clone()), S::OK).await, named);
        let mut other = rename.clone();
        other["provider_profile_copy"] = json!(1);
        request(&app, &a, RENAME, Some(other.clone()), S::CONFLICT).await;
        assert_eq!(request(&app, &b, DUPLICATE, Some(fast), S::CREATED).await, first);
        request(&app, &b, RENAME, Some(other), S::OK).await;
        assert_eq!(request(&app, &a, COPIES, None, S::OK).await, json!([first, named]));
        let balanced = json!({"provider_profile":"balanced"});
        request(&app, &a, DUPLICATE, Some(balanced), S::CREATED).await;
        let collision = json!({"provider_profile":"balanced","provider_profile_copy":1,"name":"夜曲 🎧"});
        request(&app, &a, RENAME, Some(collision), S::CONFLICT).await;
        assert_eq!(ledger(&db, owner).await, (10,0,0,0,0));

        let draft = Uuid::new_v4();
        let saved = save(&app, &a, &format!("/api/drafts/{draft}"), &start(&app, &a).await, S::OK).await;
        let history = format!("/api/songs/{}/generations", saved["song_id"].as_str().unwrap());
        let mut body = json!({"draft_id":draft, "revision":1, "provider_profile":"balanced", "provider_profile_copy":2});
        request(&app, &a, POST, Some(body.clone()), S::NOT_FOUND).await;
        body["provider_profile"] = json!("fast");
        let job = submit(&app, &a, &body).await;
        assert_eq!(job["mock_reason"], "missing_key");
        assert_eq!(job["provider_profile_copy"], 2);
        assert_eq!(job["provider_profile_name"], "夜曲 🎧");
        let mut change = rename;
        change["name"] = json!("Sunrise");
        request(&app, &a, RENAME, Some(change.clone()), S::OK).await;
        let detail = format!("{POST}/{}", job["id"].as_str().unwrap());
        assert_eq!(request(&app, &a, &detail, None, S::OK).await["provider_profile_name"], "夜曲 🎧");
        let copies = request(&app, &a, COPIES, None, S::OK).await;
        assert_eq!(copies[0]["name"], "Balanced (copy)");
        assert_eq!(copies[2]["name"], "Sunrise");
        let target = json!({"provider_profile":"fast","provider_profile_copy":2});
        for invalid in [
            json!({"provider_profile":"fast"}),
            json!({"provider_profile":"fast","provider_profile_copy":0}),
            json!({"provider_profile":"fast","provider_profile_copy":-1}),
            json!({"provider_profile":"fast","provider_profile_copy":2,"user_id":owner}),
        ] {
            request(&app, &a, DELETE_COPY, Some(invalid), S::BAD_REQUEST).await;
        }
        request(&app, &b, DELETE_COPY, Some(target.clone()), S::NOT_FOUND).await;
        assert_eq!(request(&app, &a, COPIES, None, S::OK).await, copies);
        assert_eq!(request(&app, &a, DELETE_COPY, Some(target.clone()), S::OK).await,
            json!({"provider_profile":"fast","provider_profile_copy":2,"deleted":true}));
        assert_eq!(request(&app, &a, COPIES, None, S::OK).await, json!([copies[0], first]));
        request(&app, &a, RENAME, Some(change), S::NOT_FOUND).await;
        request(&app, &a, DUPLICATE, Some(target.clone()), S::NOT_FOUND).await;
        let fresh = request(&app, &a, DUPLICATE, Some(json!({"provider_profile":"fast"})), S::CREATED).await;
        assert_eq!(fresh["provider_profile_copy"], 3);
        request(&app, &a, DELETE_COPY, Some(target), S::NOT_FOUND).await;
        assert_eq!(request(&app, &a, &detail, None, S::OK).await["provider_profile_name"], "夜曲 🎧");
        let another = Uuid::new_v4();
        save(&app, &a, &format!("/api/drafts/{another}"), &start(&app, &a).await, S::OK).await;
        body["draft_id"] = json!(another);
        request(&app, &a, POST, Some(body), S::NOT_FOUND).await;
        let path = format!("{POST}/{}/cancel", job["id"].as_str().unwrap());
        request_with_method(&app, &a, "POST", &path, None, S::OK).await;
        // The saved snapshot wins over a different choice on the retry request.
        let retry = submit(&app, &a, &json!({"draft_id":draft, "revision":1, "retry_of":job["id"],
            "provider_profile":"high_quality", "provider_profile_copy":1})).await;
        assert_eq!(retry["provider_profile"], "fast");
        assert_eq!(retry["provider_profile_copy"], 2);
        assert_eq!(retry["provider_profile_name"], "夜曲 🎧");
        let cancel = format!("{POST}/{}/cancel", retry["id"].as_str().unwrap());
        request_with_method(&app, &a, "POST", &cancel, None, S::OK).await;
        let replay = format!("{POST}/{}/replay", job["id"].as_str().unwrap());
        let next = request_with_method(&app, &a, "POST", &replay, None, S::ACCEPTED).await;
        assert_ne!(next["id"], retry["id"]);
        assert_eq!(next["mock_reason"], "missing_key");
        assert_eq!(next["provider_profile"], "fast");
        assert_eq!(next["provider_profile_copy"], 2);
        assert_eq!(next["provider_profile_name"], "夜曲 🎧");
        let rows = request(&app, &a, &history, None, S::OK).await;
        assert_eq!(rows.as_array().unwrap().len(), 3);
        for row in rows.as_array().unwrap() {
            assert_eq!(row["provider_profile_copy"], 2);
            assert_eq!(row["params"]["provider_profile_copy"], 2);
            assert_eq!(row["provider_profile_name"], "夜曲 🎧");
            assert_eq!(row["params"]["provider_profile_name"], "夜曲 🎧");
        }
        assert_eq!(ledger(&db, owner).await, (5,5,3,0,2));
    }).await;
}

#[test]
fn generation_task_documents_snapshot_progress_and_attachment() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let path = &doc["paths"]["/api/generations/{id}/attachment"]["post"];
    assert_eq!(path["security"], json!([{"bearerAuth": []}]));
    assert_eq!(
        path["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/GenerationAttachment"
    );
    for status in ["200", "400", "401", "404", "409"] {
        assert!(path["responses"][status].is_object());
    }
    for schema in ["Generation", "GenerationHistory"] {
        let fields = &doc["components"]["schemas"][schema]["properties"];
        for name in [
            "stage",
            "snapshot_revision",
            "source_draft_id",
            "attached_version_id",
        ] {
            assert!(fields[name].is_object());
        }
        assert_eq!(fields["progress_percent"]["maximum"].as_f64(), Some(100.0));
    }
}

#[test]
fn generation_endpoints_document_access_and_media() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let batch = &doc["paths"]["/api/songs/{song_id}/generations/batch"]["post"];
    assert_eq!(batch["security"], json!([{"bearerAuth": []}]));
    assert_eq!(
        batch["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/GenerationBatch"
    );
    assert_eq!(
        batch["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/GenerationReceipt"
    );
    for code in ["400", "401", "409", "500"] {
        assert!(batch["responses"][code].is_object());
    }
    let schemas = &doc["components"]["schemas"];
    let queue_schema = "#/components/schemas/GenerationQueue";
    assert_eq!(
        doc["paths"][QUEUE]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        queue_schema
    );
    let pause = &doc["paths"][PAUSE]["post"];
    assert_eq!(pause["requestBody"]["required"], true);
    assert_eq!(
        schemas["SetQueuePause"]["properties"]["queue_version"]["minimum"].as_f64(),
        Some(0.0)
    );
    assert_eq!(
        pause["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/SetQueuePause"
    );
    assert_eq!(
        pause["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        queue_schema
    );
    for code in ["400", "401", "409", "500"] {
        assert!(pause["responses"][code].is_object());
    }
    for schema in ["SetQueuePause", "GenerationQueue"] {
        assert_eq!(schemas[schema]["properties"]["paused"]["type"], "boolean");
        assert_eq!(
            schemas[schema]["properties"]["resume_at"]["format"],
            "date-time"
        );
        assert_eq!(
            schemas[schema]["required"]
                .as_array()
                .unwrap()
                .contains(&json!("resume_at")),
            schema == "GenerationQueue"
        );
        for field in ["paused", "queue_version"] {
            assert!(
                schemas[schema]["required"]
                    .as_array()
                    .unwrap()
                    .contains(&json!(field))
            );
        }
    }
    let retry = &doc["paths"][RETRY_FAILED]["post"];
    assert_eq!(
        retry["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/RetryFailedGenerations"
    );
    assert_eq!(
        schemas["RetryFailedGenerations"]["required"],
        json!(["queue_version"])
    );
    for code in ["400", "401", "409", "500"] {
        assert!(retry["responses"][code].is_object());
    }
    for field in [
        "retried_count",
        "skipped_count",
        "failed_count",
        "queue_version",
        "retries",
    ] {
        assert!(schemas["QueueRetry"]["properties"][field].is_object());
    }
    for field in ["failed_count", "retryable_count"] {
        assert!(schemas["GenerationQueue"]["properties"][field].is_object());
    }
    let cancel_all = &doc["paths"][CANCEL_ALL]["post"];
    assert_eq!(
        cancel_all["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/CancelQueuedGenerations"
    );
    assert_eq!(
        schemas["CancelQueuedGenerations"]["required"],
        json!(["queue_version"])
    );
    for code in ["400", "401", "409", "500"] {
        assert!(cancel_all["responses"][code].is_object());
    }
    for field in ["cancelled_count", "refunded_credits", "queue_version"] {
        assert!(schemas["QueueCancellation"]["properties"][field].is_object());
    }
    assert!(schemas["GenerationQueue"]["properties"]["queued_count"].is_object());
    assert!(schemas["GenerationQueue"]["properties"]["queue_version"].is_object());
    assert!(doc["paths"][QUEUE]["get"]["responses"]["401"].is_object());
    let priority = &doc["paths"]["/api/generations/{id}/priority"]["post"];
    assert_eq!(
        priority["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ReorderGeneration"
    );
    assert_eq!(
        schemas["QueueMove"]["enum"],
        json!(["up", "down", "top", "raise", "lower"])
    );
    assert_eq!(
        schemas["GenerationQueue"]["properties"]["items"]["items"]["$ref"],
        "#/components/schemas/QueuedPreview"
    );
    for field in ["action", "queue_version"] {
        assert!(
            schemas["ReorderGeneration"]["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
    }
    for code in ["400", "401", "404"] {
        assert!(priority["responses"][code].is_object());
    }
    assert_eq!(
        schemas["ProviderProfile"]["enum"],
        json!(["fast", "balanced", "high_quality"])
    );
    let default = &doc["paths"][DEFAULT_PROFILE]["post"];
    for code in ["400", "401", "404"] {
        assert!(default["responses"][code].is_object());
    }
    assert_eq!(
        default["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/DefaultProviderProfile"
    );
    assert_eq!(
        doc["paths"][PROFILES]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
            ["$ref"],
        "#/components/schemas/ProviderProfiles"
    );
    let duplicate = &doc["paths"][DUPLICATE]["post"];
    assert_eq!(
        duplicate["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/DuplicateProviderProfile"
    );
    assert_eq!(
        duplicate["responses"]["201"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ProviderProfileCopy"
    );
    assert_eq!(
        schemas["DuplicateProviderProfile"]["properties"]
            .as_object()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        schemas["ProviderProfileCopy"]["properties"]
            .as_object()
            .unwrap()
            .len(),
        4
    );
    let delete = &doc["paths"][DELETE_COPY]["post"];
    assert_eq!(
        delete["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/DeleteProviderProfile"
    );
    assert_eq!(
        delete["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/DeletedProviderProfile"
    );
    for code in ["400", "401", "404"] {
        assert!(delete["responses"][code].is_object());
    }
    let reference = &schemas["DeleteProviderProfile"];
    assert_eq!(reference["properties"].as_object().unwrap().len(), 2);
    assert!(
        reference["required"]
            .as_array()
            .unwrap()
            .contains(&json!("provider_profile_copy"))
    );
    let rename = &doc["paths"][RENAME]["post"];
    assert_eq!(
        rename["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/RenameProviderProfile"
    );
    assert_eq!(
        rename["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ProviderProfileCopy"
    );
    for code in ["400", "401", "404", "409"] {
        assert!(rename["responses"][code].is_object());
    }
    assert_eq!(
        schemas["RenameProviderProfile"]["properties"]["name"]["maxLength"],
        40
    );
    assert_eq!(
        schemas["RenameProviderProfile"]["properties"]
            .as_object()
            .unwrap()
            .len(),
        3
    );
    assert!(
        schemas["SubmitGeneration"]["properties"]
            .get("provider_profile_name")
            .is_none()
    );
    for code in ["400", "401", "404"] {
        assert!(duplicate["responses"][code].is_object());
    }
    for schema in [
        "SubmitGeneration",
        "Generation",
        "GenerationHistory",
        "DefaultProviderProfile",
        "DuplicateProviderProfile",
        "DeleteProviderProfile",
        "RenameProviderProfile",
        "ProviderProfileCopy",
    ] {
        assert_eq!(
            schemas[schema]["properties"]["provider_profile_copy"]["minimum"].as_f64(),
            Some(1.0)
        );
        assert_eq!(
            schemas[schema]["properties"]["provider_profile"]["$ref"],
            "#/components/schemas/ProviderProfile"
        );
        assert_eq!(
            schemas[schema]["required"]
                .as_array()
                .unwrap()
                .contains(&json!("provider_profile")),
            schema != "SubmitGeneration"
        );
    }
    for schema in ["Generation", "GenerationHistory"] {
        for field in [
            "provider_profile_name",
            "queue_position",
            "estimated_wait_seconds",
            "queue_version",
        ] {
            assert!(schemas[schema]["properties"][field].is_object());
        }
    }
    assert!(
        schemas["JobStatus"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("cancelled"))
    );
    for (path, method, code, mime) in [
        (PROFILES, "get", "200", "application/json"),
        (DEFAULT_PROFILE, "post", "200", "application/json"),
        (COPIES, "get", "200", "application/json"),
        (DUPLICATE, "post", "201", "application/json"),
        (RENAME, "post", "200", "application/json"),
        (DELETE_COPY, "post", "200", "application/json"),
        (POST, "post", "202", "application/json"),
        (QUEUE, "get", "200", "application/json"),
        (PAUSE, "post", "200", "application/json"),
        (CANCEL_ALL, "post", "200", "application/json"),
        (RETRY_FAILED, "post", "200", "application/json"),
        (
            "/api/generations/{id}/replay",
            "post",
            "202",
            "application/json",
        ),
        (
            "/api/generations/{id}/cancel",
            "post",
            "200",
            "application/json",
        ),
        (
            "/api/generations/{id}/cancel",
            "post",
            "409",
            "application/json",
        ),
        (
            "/api/generations/{id}/priority",
            "post",
            "200",
            "application/json",
        ),
        (
            "/api/generations/{id}/priority",
            "post",
            "409",
            "application/json",
        ),
        ("/api/generations/{id}", "get", "200", "application/json"),
        ("/api/generations/{id}/audio", "get", "200", "audio/wav"),
        (
            "/api/songs/{song_id}/generations",
            "get",
            "200",
            "application/json",
        ),
    ] {
        let operation = &doc["paths"][path][method];
        assert_eq!(operation["security"], json!([{"bearerAuth": []}]));
        assert!(operation["responses"][code]["content"][mime].is_object());
    }
}

#[tokio::test]
async fn fused_draft_previews_without_a_key() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        keyless_channel(&db).await;
        let root = std::env::temp_dir().join(format!("quya-fusion-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.artifacts = store.clone();
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let (base, manual, fused) = fusion_draft_fixture(&app, &auth).await;
        assert_eq!(ledger(&db, owner).await, (10, 0, 0, 0, 0));
        let body = json!({"draft_id":fused["id"],"revision":1});
        let queued = submit(&app, &auth, &body).await;
        assert_eq!(submit(&app, &auth, &body).await, queued);
        assert_eq!(queued["mock_reason"], "missing_key");
        let job: Uuid = serde_json::from_value(queued["id"].clone()).unwrap();
        let worker = Worker::with_store(db.clone(), MockProvider, store.clone());
        assert!(worker.run_once().await.unwrap());
        let done = request(&app, &auth, &format!("{POST}/{job}"), None, S::OK).await;
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["mock"], true);
        let preview = format!("/api/versions/{}", done["version_id"].as_str().unwrap());
        let child = request(&app, &auth, &preview, None, S::OK).await;
        assert_eq!(child["parent_version_id"], fused["version_id"]);
        assert_eq!(child["params"]["reuse"], fused["reuse"]);
        assert_eq!(child["params"]["direction"], fused["direction"]);
        assert_eq!(child["genes"]["mood"], "calm");
        assert_eq!(ledger(&db, owner).await, (5, 0, 1, 1, 0));
        assert_eq!(
            child["params"]["reuse"]["genes"]["version_id"],
            base["version_id"]
        );
        assert_eq!(
            child["params"]["reuse"]["fusion"]["source"]["version_id"],
            manual["id"]
        );
        let tree = request(
            &app,
            &auth,
            &format!(
                "/api/songs/{}/version-tree",
                fused["song_id"].as_str().unwrap()
            ),
            None,
            S::OK,
        )
        .await;
        let child_node = tree
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == child["id"])
            .unwrap();
        assert_eq!(child_node["parent_version_id"], fused["version_id"]);
        assert_eq!(
            tree.as_array()
                .unwrap()
                .iter()
                .filter(|node| node["id"] == child["id"])
                .count(),
            1
        );
        let bytes = read(
            &app,
            &auth,
            done["audio_url"].as_str().unwrap(),
            "audio/wav",
        )
        .await;
        assert_eq!(&bytes[..4], b"RIFF");
        store.discard(job, 1).await.unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn fused_draft_no_route_failure_refunds_and_retries_without_a_child() {
    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        let root = std::env::temp_dir().join(format!("quya-fusion-retry-{}", Uuid::new_v4()));
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.artifacts = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, state.artifacts.clone());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let (_, _, fused) = fusion_draft_fixture(&app, &auth).await;
        let body = json!({"draft_id":fused["id"],"revision":1});
        let queued = submit(&app, &auth, &body).await;
        let id: Uuid = serde_json::from_value(queued["id"].clone()).unwrap();
        assert_eq!(queued["mock_reason"], "no_route");
        assert_eq!(ledger(&db, owner).await, (5, 5, 1, 0, 0));
        std::fs::File::create_new(&root).unwrap();
        for _ in 0..3 {
            expire(&db, id).await;
            assert!(worker.run_once().await.unwrap());
        }
        let failed = submit(&app, &auth, &body).await;
        assert_eq!(failed["status"], "failed");
        assert_eq!(failed["error_code"], "artifact_unavailable");
        assert!(failed["version_id"].is_null());
        assert_eq!(ledger(&db, owner).await, (10, 0, 1, 0, 1));
        let tree = request(
            &app,
            &auth,
            &format!(
                "/api/songs/{}/version-tree",
                fused["song_id"].as_str().unwrap()
            ),
            None,
            S::OK,
        )
        .await;
        assert_eq!(
            tree.as_array()
                .unwrap()
                .iter()
                .filter(|node| node["is_draft"] == true)
                .count(),
            2
        );
        std::fs::remove_file(&root).unwrap();
        let retry = submit(
            &app,
            &auth,
            &json!({"draft_id":fused["id"],"revision":1,"retry_of":id}),
        )
        .await;
        assert_ne!(retry["id"], failed["id"]);
        assert_eq!(
            submit(
                &app,
                &auth,
                &json!({"draft_id":fused["id"],"revision":1,"retry_of":id})
            )
            .await,
            retry
        );
        assert!(worker.run_once().await.unwrap());
        let done = submit(&app, &auth, &body).await;
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["version_number"], 4);
        assert_eq!(ledger(&db, owner).await, (5, 0, 2, 1, 1));
        let child = request(
            &app,
            &auth,
            &format!("/api/versions/{}", done["version_id"].as_str().unwrap()),
            None,
            S::OK,
        )
        .await;
        assert_eq!(child["parent_version_id"], fused["version_id"]);
        assert_eq!(child["params"]["reuse"], fused["reuse"]);
        LocalArtifacts::new(&root)
            .discard(serde_json::from_value(done["id"].clone()).unwrap(), 1)
            .await
            .unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn simulated_provider_failure_refunds_once_and_batch_retry_publishes_one_child() {
    use quya_server::domain::JobStatus::{Failed, Queued, Running, Succeeded};

    with_database(|db| async move {
        let owner = user(&db).await;
        fund(&db, owner).await;
        keyless_channel(&db).await;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../target")
            .join(format!("s32-{}", Uuid::new_v4()));
        let mut state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        state.artifacts = LocalArtifacts::new(&root);
        let worker = Worker::with_store(db.clone(), MockProvider, state.artifacts.clone());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let draft = Uuid::new_v4();
        let path = format!("/api/drafts/{draft}");
        let saved = save(&app, &auth, &path, &start(&app, &auth).await, S::OK).await;
        let tree = format!(
            "/api/songs/{}/version-tree",
            saved["song_id"].as_str().unwrap()
        );
        let body = json!({"draft_id":draft,"revision":1,"simulate_failure":true});
        let queued = submit(&app, &auth, &body).await;
        assert_eq!(queued["mock_reason"], "missing_key");
        assert_eq!(queued["status"], "queued");
        assert_eq!(submit(&app, &auth, &body).await, queued);
        assert_eq!(ledger(&db, owner).await, (5, 5, 1, 0, 0));
        assert!(worker.run_once().await.unwrap());
        let failed = submit(&app, &auth, &body).await;
        assert_eq!(failed["status"], "failed");
        assert_eq!(failed["error_code"], "simulated_failure");
        assert_eq!(failed["attempts"], 1);
        assert!(failed["version_id"].is_null() && failed["audio_url"].is_null());
        assert_eq!(ledger(&db, owner).await, (10, 0, 1, 0, 1));
        let before = request(&app, &auth, &tree, None, S::OK).await;
        assert_eq!(before.as_array().unwrap().len(), 1);

        let queue = request(&app, &auth, QUEUE, None, S::OK).await;
        assert_eq!(queue["retryable_count"], 1);
        let retry = Some(json!({"queue_version":queue["queue_version"]}));
        let receipt = request(&app, &auth, RETRY_FAILED, retry.clone(), S::OK).await;
        request(&app, &auth, RETRY_FAILED, retry, S::CONFLICT).await;
        assert_eq!(receipt["retried_count"], 1);
        assert_eq!(ledger(&db, owner).await, (5, 5, 2, 0, 1));
        let replacement = &receipt["retries"][failed["id"].as_str().unwrap()];
        assert_ne!(replacement, &failed["id"]);
        assert!(worker.run_once().await.unwrap());
        assert!(!worker.run_once().await.unwrap());
        let done = submit(&app, &auth, &body).await;
        assert_eq!(&done["id"], replacement);
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["version_number"], 2);
        assert_eq!(done["mock_reason"], "missing_key");
        assert_eq!(done["cost_credits"], 5);
        let audio = read(
            &app,
            &auth,
            done["audio_url"].as_str().unwrap(),
            "audio/wav",
        )
        .await;
        assert_eq!(&audio[..4], b"RIFF");
        assert_eq!(&audio[8..12], b"WAVE");
        assert_eq!(audio.len(), 44 + 8_000 * 2);
        assert_eq!(ledger(&db, owner).await, (5, 0, 2, 1, 1));
        let after = request(&app, &auth, &tree, None, S::OK).await;
        assert_eq!(after.as_array().unwrap().len(), 2);
        assert_eq!(after[1]["parent_version_id"], saved["version_id"]);
        assert_eq!(after[1]["id"], done["version_id"]);
        assert_eq!(after[1]["mock"], true);
        let repo = Workspace::new(db.clone(), owner);
        let first: Uuid = serde_json::from_value(failed["id"].clone()).unwrap();
        let id: Uuid = serde_json::from_value(replacement.clone()).unwrap();
        let original = repo.job(first).await.unwrap();
        let retried = repo.job(id).await.unwrap();
        assert_eq!(original.params["simulate_failure"], true);
        assert!(retried.params.get("simulate_failure").is_none());
        assert_eq!(retried.params["sections"], original.params["sections"]);
        use quya_server::domain::PreviewStage::*;
        let other = Workspace::new(db.clone(), user(&db).await);
        for (job, terminal, stages) in [
            (first, Failed, vec![Preparing]),
            (id, Succeeded, vec![Preparing, Rendering, Saving]),
        ] {
            assert!(other.job_events(job, 0).await.unwrap().is_empty());
            let events = repo.job_events(job, 0).await.unwrap();
            assert_eq!(events.len(), stages.len() + 3);
            assert_eq!(events[0].status, Queued);
            assert_eq!(events[1].status, Running);
            assert_eq!(events.last().unwrap().status, terminal);
            for (index, event) in events.iter().enumerate() {
                assert_eq!(event.sequence, (index + 1) as i64);
                assert_eq!(
                    event.stage,
                    index.checked_sub(2).and_then(|i| stages.get(i).copied())
                );
                if event.stage.is_some() {
                    assert_eq!(
                        (event.status, event.attempts, event.cost_credits),
                        (Running, 1, 0)
                    );
                }
            }
            let tail = repo.job_events(job, 3).await.unwrap();
            assert_eq!(tail[0].stage, Some(Preparing));
        }
        LocalArtifacts::new(&root).discard(id, 1).await.unwrap();
        std::fs::remove_dir(root).unwrap();
    })
    .await;
}

#[tokio::test]
async fn project_stats_isolate_accounts_and_count_refunded_and_held_credits_once() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        fund(&db, owner).await;
        let repo = Workspace::new(db.clone(), owner);
        let empty = repo.create_project("Synthetic empty", "").await.unwrap();
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let empty_path = format!("/api/projects/{}/stats", empty.id);
        let initial = request(&app, &a, &empty_path, None, S::OK).await;
        for key in [
            "song_count",
            "version_count",
            "job_count",
            "queued",
            "running",
            "succeeded",
            "failed",
            "cancelled",
            "credits_spent",
            "credits_returned",
        ] {
            assert_eq!(initial[key], 0, "{key}");
        }
        assert!(initial["last_activity_at"].is_string());
        let draft = Uuid::new_v4();
        let saved = save(
            &app,
            &a,
            &format!("/api/drafts/{draft}"),
            &start(&app, &a).await,
            S::OK,
        )
        .await;
        let path = format!(
            "/api/projects/{}/stats",
            saved["project_id"].as_str().unwrap()
        );
        request(&app, "", &path, None, S::UNAUTHORIZED).await;
        request(&app, &b, &path, None, S::NOT_FOUND).await;
        let body = json!({"draft_id":draft,"revision":1});
        let queued = submit(&app, &a, &body).await;
        let active = request(&app, &a, &path, None, S::OK).await;
        assert_eq!(active["queued"], 1);
        assert_eq!(active["credits_spent"], 0);
        assert_eq!(active["credits_returned"], 0);
        let id = queued["id"].as_str().unwrap();
        request_with_method(
            &app,
            &a,
            "POST",
            &format!("{POST}/{id}/cancel"),
            None,
            S::OK,
        )
        .await;
        let cancelled = request(&app, &a, &path, None, S::OK).await;
        assert_eq!(cancelled["project_id"], saved["project_id"]);
        assert_eq!(cancelled["song_count"], 1);
        assert_eq!(cancelled["version_count"], 1);
        assert_eq!(cancelled["job_count"], 1);
        assert_eq!(cancelled["cancelled"], 1);
        assert_eq!(cancelled["queued"], 0);
        assert_eq!(cancelled["credits_spent"], 0);
        assert_eq!(cancelled["credits_returned"], 5);
        let version: Uuid = serde_json::from_value(saved["version_id"].clone()).unwrap();
        let project_id: Uuid = serde_json::from_value(saved["project_id"].clone()).unwrap();
        let before = repo.project_stats(project_id).await.unwrap();
        repo.set_version_favorite(version, true).await.unwrap();
        let changed = repo.project_stats(project_id).await.unwrap();
        assert!(changed.last_activity_at > before.last_activity_at);
        repo.set_version_favorite(version, true).await.unwrap();
        assert_eq!(
            repo.project_stats(project_id)
                .await
                .unwrap()
                .last_activity_at,
            changed.last_activity_at
        );
        assert_eq!(request(&app, &a, &empty_path, None, S::OK).await, initial);
    })
    .await;
}

#[tokio::test]
async fn selected_jobs_require_session_before_preview_or_confirmation() {
    let app = app_with_state(AppState::unconfigured());
    let path = format!("/api/songs/{}/generations/batch", Uuid::nil());
    let mut input = json!({"action":"cancel","job_ids":[Uuid::nil()],"queue_version":0});
    request(&app, "", &path, Some(input.clone()), S::UNAUTHORIZED).await;
    input["confirmed_credits"] = json!([5]);
    request(&app, "", &path, Some(input), S::UNAUTHORIZED).await;
}

#[tokio::test]
async fn generation_selection_is_song_scoped_and_settles_only_confirmed_holds() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        fund_amount(&db, owner, 20).await;
        fund_amount(&db, other, 10).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let source = failed_song(&db, &app, &a, owner).await;
        let sibling = failed_song(&db, &app, &a, owner).await;
        let foreign = failed_song(&db, &app, &b, other).await;
        let song: Uuid = sqlx::query_scalar("SELECT song_id FROM generation_jobs WHERE id=$1")
            .bind(source)
            .fetch_one(&db)
            .await
            .unwrap();
        let path = format!("/api/songs/{song}/generations/batch");
        let version = request(&app, &a, QUEUE, None, S::OK).await["queue_version"]
            .as_i64()
            .unwrap();
        let mut input =
            json!({"action":"retry","queue_version":version,"job_ids":[sibling,source,foreign]});
        let before = ledger(&db, owner).await;
        let preview = request(&app, &a, &path, Some(input.clone()), S::OK).await;
        assert_eq!(preview["preview"], true);
        assert_eq!(
            preview["items"],
            json!([
                {"job_id":sibling,"status":"unavailable","credits":0},
                {"job_id":source,"status":"ready","credits":5},
                {"job_id":foreign,"status":"unavailable","credits":0}
            ])
        );
        assert_eq!(ledger(&db, owner).await, before);
        input["confirmed_credits"] = json!([0, 5, 0]);
        let result = request(&app, &a, &path, Some(input.clone()), S::OK).await;
        assert_eq!(result["items"][1]["status"], "retried");
        assert_eq!(ledger(&db, owner).await, (15, 5, 3, 0, 2));
        request(&app, &a, &path, Some(input), S::CONFLICT).await;
        let next = &result["items"][1]["replacement_id"];
        let mut cancel =
            json!({"action":"cancel","queue_version":version+1,"job_ids":[next,source]});
        let quote = request(&app, &a, &path, Some(cancel.clone()), S::OK).await;
        assert_eq!(quote["items"][0]["credits"], 5);
        assert_eq!(ledger(&db, owner).await, (15, 5, 3, 0, 2));
        cancel["confirmed_credits"] = json!([5, 0]);
        let closed = request(&app, &a, &path, Some(cancel.clone()), S::OK).await;
        assert_eq!(closed["items"][0]["status"], "cancelled");
        request(&app, &a, &path, Some(cancel), S::CONFLICT).await;
        assert_eq!(ledger(&db, owner).await, (20, 0, 3, 0, 3));
        assert_eq!(ledger(&db, other).await, (10, 0, 1, 0, 1));
    })
    .await;
}

#[tokio::test]
async fn provider_comparison_authentication_contract_and_conflict() {
    let path = "/api/drafts/00000000-0000-4000-8000-000000000001/provider-comparison";
    let app = app_with_state(AppState::unconfigured());
    request(&app, "", path, None, S::UNAUTHORIZED).await;
    request(
        &app,
        "",
        path,
        Some(json!({"version":0,"revision":1,"action":"start"})),
        S::UNAUTHORIZED,
    )
    .await;
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let endpoint = &doc["paths"]["/api/drafts/{id}/provider-comparison"];
    for method in ["get", "post"] {
        assert_eq!(endpoint[method]["security"], json!([{"bearerAuth": []}]));
        assert_eq!(
            endpoint[method]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/ProviderComparison"
        );
    }
    assert!(endpoint["post"]["responses"]["409"].is_object());
    let schemas = &doc["components"]["schemas"];
    assert!(schemas["ComparisonPair"]["properties"]["reversed"].is_null());
    assert!(schemas["ComparisonPair"]["properties"]["reveal"].is_object());
    assert!(schemas["MockRoute"].is_object());
    let error =
        crate::ApiError::from(quya_server::generations::GenerationError::ComparisonConflict);
    assert_eq!(
        (error.status, error.code),
        (S::CONFLICT, "provider_comparison_conflict")
    );
}

#[tokio::test]
async fn provider_drill_requires_a_session_and_documents_conflicts() {
    const PATH: &str = "/api/providers/drill";
    let app = app_with_state(AppState::unconfigured());
    request(&app, "", PATH, None, S::UNAUTHORIZED).await;
    request(
        &app,
        "",
        PATH,
        Some(json!({"action":"check"})),
        S::UNAUTHORIZED,
    )
    .await;
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    for method in ["get", "post"] {
        let endpoint = &doc["paths"][PATH][method];
        assert_eq!(endpoint["security"], json!([{"bearerAuth": []}]));
        assert_eq!(
            endpoint["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/ProviderDrill"
        );
    }
    let post = &doc["paths"][PATH]["post"];
    assert!(post["responses"]["409"].is_object());
    assert_eq!(
        post["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/RunDrill"
    );
    let error = crate::ApiError::from(quya_server::generations::GenerationError::DrillConflict);
    assert_eq!(
        (error.status, error.code),
        (S::CONFLICT, "provider_drill_conflict")
    );
}
