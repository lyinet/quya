use std::{sync::Arc, time::Duration};

use axum::{
    Router,
    body::Body,
    http::{
        Request, StatusCode,
        header::{AUTHORIZATION, CONTENT_TYPE},
    },
    response::Response,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::StreamExt;
use quya_server::{
    domain::JobStatus::*,
    jobs::Worker,
    providers::{
        ImageProvider, LlmProvider, Media, MockProvider, MusicProvider, ProviderError,
        ProviderResult,
    },
    repository::Workspace,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::{sync::Notify, time::timeout};
use tower::ServiceExt;
use uuid::Uuid;

use super::{catalog::request, user, with_database, with_schema};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

const WAIT: Duration = Duration::from_secs(5);

async fn ready_now(db: &PgPool, id: Uuid) {
    sqlx::query("UPDATE generation_jobs SET available_at = now() WHERE id = $1")
        .bind(id)
        .execute(db)
        .await
        .unwrap();
}

#[tokio::test]
async fn workers_skip_locked_rows_and_only_one_claims_each_job() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let worker = Worker::new(db.clone(), MockProvider);
        assert!(!worker.run_once().await.unwrap());
        let first = repo
            .create_job(None, "lyrics", &json!({"prompt":"小路"}))
            .await
            .unwrap();
        let second = repo.create_job(None, "music", &json!({})).await.unwrap();
        let mut lock = db.begin().await.unwrap();
        sqlx::query("SELECT id FROM generation_jobs WHERE id=$1 FOR UPDATE")
            .bind(first.id)
            .execute(&mut *lock)
            .await
            .unwrap();
        let (a, b, c) = timeout(WAIT, async {
            tokio::join!(worker.run_once(), worker.run_once(), worker.run_once())
        })
        .await
        .unwrap();
        assert_eq!(
            [a, b, c]
                .map(Result::unwrap)
                .into_iter()
                .filter(|&done| done)
                .count(),
            1
        );
        assert_eq!(repo.job(first.id).await.unwrap().status, Queued);
        lock.rollback().await.unwrap();
        let audio = repo.job(second.id).await.unwrap();
        assert_eq!(
            (audio.status, audio.attempts, audio.cost_credits),
            (Succeeded, 1, 5)
        );
        let result = audio.result.unwrap();
        assert_eq!(result["content_type"], "audio/wav");
        let wav = STANDARD
            .decode(result["data_base64"].as_str().unwrap())
            .unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert!(worker.run_once().await.unwrap());
        assert!(!worker.run_once().await.unwrap());
        let text = repo.job(first.id).await.unwrap();
        assert!(
            text.result.unwrap()["lyrics"]
                .as_str()
                .unwrap()
                .contains("小路")
        );
        assert_eq!(repo.job_events(first.id, 0).await.unwrap().len(), 3);
    })
    .await;
}

// Explicit test double: block text until released, always fail music transiently.
#[derive(Default, Clone)]
struct ControlledProvider {
    entered: Arc<Notify>,
    release: Arc<Notify>,
}

impl LlmProvider for ControlledProvider {
    async fn generate_text(&self, prompt: &str) -> ProviderResult<String> {
        self.entered.notify_one();
        self.release.notified().await;
        MockProvider.generate_text(prompt).await
    }
}

impl MusicProvider for ControlledProvider {
    async fn generate_music(&self, _: &str) -> ProviderResult<Media> {
        Err(ProviderError::Unavailable)
    }
}

impl ImageProvider for ControlledProvider {
    async fn generate_image(&self, prompt: &str) -> ProviderResult<Media> {
        MockProvider.generate_image(prompt).await
    }
}

#[tokio::test]
async fn retries_are_delayed_bounded_and_do_not_charge_failed_attempts() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let worker = Worker::new(db.clone(), ControlledProvider::default());
        let id = repo.create_job(None, "music", &json!({})).await.unwrap().id;
        for n in 1..=3 {
            assert!(worker.run_once().await.unwrap());
            let job = repo.job(id).await.unwrap();
            assert_eq!((job.attempts, job.cost_credits), (n, 0));
            assert_eq!(job.status, if n < 3 { Queued } else { Failed });
            assert_eq!(job.error_code.as_deref(), Some("provider_unavailable"));
            assert!(job.result.is_none());
            assert!(!worker.run_once().await.unwrap());
            ready_now(&db, id).await;
        }
        assert!(!worker.run_once().await.unwrap());
        let events = repo.job_events(id, 0).await.unwrap();
        assert_eq!(
            events.iter().map(|e| e.status).collect::<Vec<_>>(),
            [Queued, Running, Queued, Running, Queued, Running, Failed]
        );
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let token = issue_token(&state, owner, "access", 600).unwrap();
        let app = app_with_state(state);
        let path = format!("/api/jobs/{id}/events");
        let response = subscribe(&app, &path, &token, Some("4")).await;
        assert_eq!(response.status(), 200);
        let mut body = response.into_body().into_data_stream();
        timeout(WAIT, async {
            for (sequence, status, attempts, error) in [
                (5, "queued", 2, Some("provider_unavailable")),
                (6, "running", 3, None),
                (7, "failed", 3, Some("provider_unavailable")),
            ] {
                let frame = body.next().await.unwrap().unwrap();
                let data = parse_event(&frame, id, sequence, status);
                assert_eq!(data["attempts"], attempts);
                assert_eq!(data["cost_credits"], 0);
                assert_eq!(data["error_code"], json!(error));
            }
            assert!(body.next().await.is_none());
        })
        .await
        .unwrap();
        assert_eq!(
            subscribe(&app, &path, &token, Some("7")).await.status(),
            204
        );

        let id = repo.create_job(None, "music", &json!({})).await.unwrap().id;
        assert!(worker.run_once().await.unwrap());
        ready_now(&db, id).await;
        assert!(Worker::new(db, MockProvider).run_once().await.unwrap());
        let job = repo.job(id).await.unwrap();
        assert_eq!(
            (job.status, job.attempts, job.cost_credits),
            (Succeeded, 2, 5)
        );
        assert!(job.error_code.is_none());
    })
    .await;
}

#[tokio::test]
async fn expired_lease_cannot_overwrite_a_new_attempt() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let id = repo.create_job(None, "text", &json!({})).await.unwrap().id;
        let old = ControlledProvider::default();
        let new = ControlledProvider::default();
        let worker = Worker::new(db.clone(), old.clone());
        let recovery = Worker::new(db.clone(), new.clone());
        let finished = Notify::new();
        let original = async {
            assert!(worker.run_once().await.unwrap());
            finished.notify_one();
        };
        let race = async {
            old.entered.notified().await;
            assert!(!recovery.run_once().await.unwrap());
            ready_now(&db, id).await;
            assert!(recovery.run_once().await.unwrap());
            let job = repo.job(id).await.unwrap();
            assert_eq!(job.status, Queued);
            assert_eq!(job.error_code.as_deref(), Some("lease_expired"));
            ready_now(&db, id).await;
            let check = async {
                new.entered.notified().await;
                // A late success now sees 'running' again but a different attempt.
                old.release.notify_one();
                finished.notified().await;
                let job = repo.job(id).await.unwrap();
                assert_eq!(
                    (job.status, job.attempts, job.cost_credits),
                    (Running, 2, 0)
                );
                assert!(job.result.is_none());
                new.release.notify_one();
            };
            let (done, ()) = tokio::join!(recovery.run_once(), check);
            assert!(done.unwrap());
        };
        timeout(WAIT, async { tokio::join!(original, race) })
            .await
            .unwrap();
        let job = repo.job(id).await.unwrap();
        assert_eq!(
            (job.status, job.attempts, job.cost_credits),
            (Succeeded, 2, 1)
        );
        assert_eq!(repo.job_events(id, 0).await.unwrap().len(), 5);
    })
    .await;
}

#[tokio::test]
async fn worker_reads_only_the_prompt_and_does_not_stall_on_legacy_json() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        // PostgreSQL JSONB supports numbers outside serde_json::Value's range.
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "INSERT INTO generation_jobs (user_id, kind, params)
             VALUES ($1, 'lyrics', jsonb_build_object('prompt', 1e400::numeric)),
                    ($1, 'lyrics', jsonb_build_object('prompt', '雨巷', 'metadata', 1e400::numeric))
             RETURNING id",
        )
        .bind(owner)
        .fetch_all(&db)
        .await
        .unwrap();
        let next = repo.create_job(None, "music", &json!({})).await.unwrap();
        let worker = Worker::new(db.clone(), MockProvider);
        for _ in 0..3 {
            assert!(worker.run_once().await.unwrap());
        }
        assert!(!worker.run_once().await.unwrap());
        let events = repo.job_events(ids[0], 0).await.unwrap();
        let last = events.last().unwrap();
        assert_eq!(
            (last.status, last.attempts, last.cost_credits),
            (Failed, 1, 0)
        );
        assert_eq!(last.error_code.as_deref(), Some("invalid_input"));
        let lyrics: String = sqlx::query_scalar(
            "SELECT result->>'lyrics' FROM generation_jobs WHERE id=$1 AND status='succeeded'",
        )
        .bind(ids[1])
        .fetch_one(&db)
        .await
        .unwrap();
        assert!(lyrics.contains("雨巷"));
        assert_eq!(repo.job(next.id).await.unwrap().status, Succeeded);
    })
    .await;
}

#[tokio::test]
async fn worker_rechecks_lease_after_waiting_for_a_row_lock() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let id = repo.create_job(None, "text", &json!({})).await.unwrap().id;
        let provider = ControlledProvider::default();
        let worker = Worker::new(db.clone(), provider.clone());
        let block_completion = async {
            provider.entered.notified().await;
            sqlx::query(
                "UPDATE generation_jobs SET available_at = clock_timestamp() + interval '1 second'
                 WHERE id = $1",
            )
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
            // Hold the row past the deadline without modifying its values.
            let mut lock = db.begin().await.unwrap();
            sqlx::query("SELECT id FROM generation_jobs WHERE id=$1 FOR UPDATE")
                .bind(id)
                .execute(&mut *lock)
                .await
                .unwrap();
            provider.release.notify_one();
            tokio::time::sleep(Duration::from_millis(1100)).await;
            lock.commit().await.unwrap();
        };
        let (done, ()) = timeout(WAIT, async {
            tokio::join!(worker.run_once(), block_completion)
        })
        .await
        .unwrap();
        assert!(done.unwrap());
        let late = repo.job(id).await.unwrap();
        assert_eq!((late.status, late.cost_credits), (Running, 0));
        assert!(late.result.is_none());
        assert_eq!(repo.job_events(id, 0).await.unwrap().len(), 2);
        assert!(worker.run_once().await.unwrap());
        let recovered = repo.job(id).await.unwrap();
        assert_eq!(recovered.status, Queued);
        assert_eq!(recovered.error_code.as_deref(), Some("lease_expired"));
    })
    .await;
}

#[tokio::test]
async fn migration_seeds_history_and_recovers_unfinished_s5_jobs() {
    use sqlx::migrate::Migrate;

    with_schema(|db| async move {
        let migrations = sqlx::migrate!("./migrations");
        let mut conn = db.acquire().await.unwrap();
        conn.ensure_migrations_table().await.unwrap();
        for migration in migrations.iter().take_while(|m| m.version < 6) {
            conn.apply(migration).await.unwrap();
        }
        drop(conn);
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "INSERT INTO generation_jobs(user_id,kind,status,attempts,cost_credits)
             VALUES ($1,'music','succeeded',1,9),($1,'text','running',1,0) RETURNING id",
        )
        .bind(owner)
        .fetch_all(&db)
        .await
        .unwrap();
        migrations.run(&db).await.unwrap();
        let history = repo.job_events(ids[0], 0).await.unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!((history[0].status, history[0].cost_credits), (Succeeded, 9));
        let worker = Worker::new(db.clone(), MockProvider);
        assert!(worker.run_once().await.unwrap());
        assert_eq!(repo.job(ids[1]).await.unwrap().status, Queued);
        ready_now(&db, ids[1]).await;
        assert!(worker.run_once().await.unwrap());
        assert_eq!(repo.job(ids[1]).await.unwrap().status, Succeeded);
        assert_eq!(repo.job(ids[0]).await.unwrap().cost_credits, 9);
        sqlx::query("DELETE FROM users WHERE id=$1")
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM generation_job_events")
                .fetch_one(&db)
                .await
                .unwrap(),
            0
        );
    })
    .await;
}

async fn subscribe(app: &Router, path: &str, token: &str, cursor: Option<&str>) -> Response {
    let mut req = Request::builder()
        .uri(path)
        .header(AUTHORIZATION, format!("Bearer {token}"));
    if let Some(n) = cursor {
        req = req.header("last-event-id", n);
    }
    app.clone()
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

fn parse_event(bytes: &[u8], job: Uuid, sequence: i64, status: &str) -> Value {
    let frame = std::str::from_utf8(bytes).unwrap();
    assert!(frame.ends_with("\n\n"));
    assert!(frame.lines().any(|line| line == "event: job"));
    assert!(frame.lines().any(|line| line == format!("id: {sequence}")));
    let data = frame
        .lines()
        .find_map(|line| line.strip_prefix("data: "))
        .unwrap();
    let event: Value = serde_json::from_str(data).unwrap();
    assert_eq!(event["job_id"], job.to_string());
    assert_eq!(event["sequence"], sequence);
    assert_eq!(event["status"], status);
    for private in ["user_id", "params", "result", "channel_id", "song_id"] {
        assert!(event.get(private).is_none());
    }
    event
}

#[tokio::test]
async fn sse_smoke_live_worker_replay_and_owner_isolation() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let job = repo
            .create_job(None, "music", &json!({"prompt":"小路"}))
            .await
            .unwrap();
        let path = format!("/api/jobs/{}/events", job.id);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let token = issue_token(&state, owner, "access", 600).unwrap();
        let refresh = issue_token(&state, owner, "refresh", 600).unwrap();
        let other = issue_token(&state, user(&db).await, "access", 600).unwrap();
        let app = app_with_state(state);
        for unauthorized in ["", &refresh] {
            request(&app, unauthorized, &path, None, StatusCode::UNAUTHORIZED).await;
        }
        request(&app, &other, &path, None, StatusCode::NOT_FOUND).await;
        request(
            &app,
            &token,
            "/api/jobs/invalid/events",
            None,
            StatusCode::BAD_REQUEST,
        )
        .await;
        for invalid in ["-1", "x", "42"] {
            assert_eq!(
                subscribe(&app, &path, &token, Some(invalid)).await.status(),
                400
            );
        }

        let response = subscribe(&app, &path, &token, None).await;
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()[CONTENT_TYPE], "text/event-stream");
        let mut body = response.into_body().into_data_stream();
        let first = timeout(WAIT, body.next()).await.unwrap().unwrap().unwrap();
        let queued = parse_event(&first, job.id, 1, "queued");
        assert_eq!(queued["attempts"], 0);
        let worker = Worker::new(db, MockProvider);
        let read = async {
            let running = parse_event(&body.next().await.unwrap().unwrap(), job.id, 2, "running");
            assert_eq!(running["attempts"], 1);
            let success = parse_event(&body.next().await.unwrap().unwrap(), job.id, 3, "succeeded");
            assert_eq!(success["cost_credits"], 5);
            assert!(body.next().await.is_none());
        };
        timeout(WAIT, async {
            tokio::select! {
                _ = worker.run() => panic!("worker stopped"),
                _ = read => (),
            }
        })
        .await
        .unwrap();
        let response = subscribe(&app, &path, &token, Some("2")).await;
        let mut replay = response.into_body().into_data_stream();
        timeout(WAIT, async {
            parse_event(
                &replay.next().await.unwrap().unwrap(),
                job.id,
                3,
                "succeeded",
            );
            assert!(replay.next().await.is_none());
        })
        .await
        .unwrap();
        assert_eq!(
            subscribe(&app, &path, &token, Some("3")).await.status(),
            204
        );
    })
    .await;
}

#[test]
fn sse_is_documented_as_an_authenticated_event_stream() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let get = &doc["paths"]["/api/jobs/{id}/events"]["get"];
    let schemas = &doc["components"]["schemas"];
    assert_eq!(
        schemas["PreviewStage"]["enum"],
        json!(["preparing", "rendering", "saving"])
    );
    assert!(!schemas["JobEvent"]["properties"]["stage"].is_null());
    assert_eq!(get["security"], json!([{"bearerAuth":[]}]));
    assert_eq!(
        get["responses"]["200"]["content"]["text/event-stream"]["schema"]["$ref"],
        "#/components/schemas/JobEvent"
    );
}
