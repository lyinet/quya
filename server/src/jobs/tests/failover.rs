use super::*;
use crate::providers::MockRoute::*;
use std::sync::Mutex;

#[derive(Default)]
struct MemoryStore(Mutex<Vec<(Uuid, i32)>>);

impl ArtifactStore for MemoryStore {
    async fn put(&self, id: Uuid, attempt: i32, bytes: &[u8]) -> std::io::Result<()> {
        assert_eq!(&bytes[..4], b"RIFF");
        self.0.lock().unwrap().push((id, attempt));
        Ok(())
    }
    async fn read(&self, _: Uuid, _: i32) -> std::io::Result<Vec<u8>> {
        unreachable!()
    }
    async fn discard(&self, _: Uuid, _: i32) -> std::io::Result<()> {
        unreachable!()
    }
}

async fn exercise(scenario: &str, expected: &[(MockRoute, Option<&str>, i32)], success: bool) {
    let worker = Worker::with_store(
        PgPool::connect_lazy_with(PgConnectOptions::new()),
        MockProvider,
        MemoryStore::default(),
    );
    let mut job = queued("music");
    let hold = Uuid::new_v4();
    job.freeze_id = Some(hold);
    let mut params = synthetic_preview("balanced");
    params["simulate_recovery"] = json!(scenario);
    job.prompt = Some(params.to_string());
    for (i, &(provider, code, delay)) in expected.iter().enumerate() {
        job.configure_recovery::<MockProvider>();
        assert_eq!(job.advance(Action::Claim), Some(LEASE_SECONDS));
        assert_eq!(job.attempts as usize, i + 1);
        assert_eq!(job.recovery, Some(PreviewRecovery::active(provider)));
        // Explicit scenarios must retain their own sequence even during a drill.
        let trace = Trace {
            standby_for: Some(job.user_id),
            ..Trace::default()
        };
        let action = worker.execute(&mut job, &trace).await.unwrap().unwrap();
        assert_eq!(job.advance(action), Some(delay));
        assert_eq!(job.error_code.as_deref(), code);
        assert_eq!(job.freeze_id, Some(hold));
        let decision = job.recovery.unwrap();
        assert_eq!(decision.provider, provider);
        assert_eq!(decision.max_attempts, 3);
        assert_eq!(decision.retryable, code.map(|c| c != "simulated_failure"));
        assert_eq!(decision.next_provider, expected.get(i + 1).map(|t| t.0));
        assert_eq!(decision.backoff_seconds, delay);
        if code.is_some() {
            assert_eq!(job.cost_credits, 0);
            assert!(job.result.is_none());
            assert!(!trace.stages.lock().unwrap().contains(&Saving));
        }
        if delay > 0 {
            assert_eq!(job.status, Queued);
            assert!(worker.store.0.lock().unwrap().is_empty());
        }
        // Simulate recovering the next claim from a persisted, public event.
        let encoded = serde_json::to_value(decision).unwrap();
        assert_eq!(encoded.as_object().unwrap().len(), 5);
        job.recovery = Some(serde_json::from_value(encoded).unwrap());
    }
    assert_eq!(job.advance(Action::Claim), None);
    let writes = worker.store.0.lock().unwrap();
    if success {
        assert_eq!((job.status, job.cost_credits), (Succeeded, 5));
        assert_eq!(*writes, [(job.id, job.attempts)]);
    } else {
        assert_eq!((job.status, job.cost_credits), (Failed, 0));
        assert!(writes.is_empty());
    }
}

#[tokio::test]
async fn mock_failover_visits_each_provider_and_publishes_once() {
    exercise(
        "failover",
        &[
            (MockA, Some("provider_unavailable"), 1),
            (MockB, Some("provider_rate_limited"), 2),
            (MockC, None, 0),
        ],
        true,
    )
    .await;
}

#[tokio::test]
async fn exhausted_and_permanent_failures_stop_without_artifacts() {
    exercise(
        "exhaust",
        &[
            (MockA, Some("provider_unavailable"), 1),
            (MockB, Some("provider_rate_limited"), 2),
            (MockC, Some("provider_timeout"), 0),
        ],
        false,
    )
    .await;
    exercise("reject", &[(MockA, Some("simulated_failure"), 0)], false).await;
}

#[tokio::test]
async fn pending_reconciles_on_the_same_provider() {
    exercise(
        "retry_once",
        &[(MockA, Some("provider_pending"), 1), (MockA, None, 0)],
        true,
    )
    .await;
}

#[test]
fn recovery_policy_keeps_local_faults_on_the_current_route() {
    for (reason, next, delay) in [
        (Failure::LeaseExpired, Some(MockB), 2),
        (Failure::Storage, Some(MockB), 2),
        (Failure::Provider(ProviderError::Timeout), Some(MockC), 2),
        (Failure::Provider(ProviderError::Authentication), None, 0),
        (Failure::Provider(ProviderError::InvalidInput), None, 0),
    ] {
        let mut job = queued("music");
        job.attempts = 2;
        job.status = Running;
        job.recovery = Some(PreviewRecovery::active(MockB));
        assert_eq!(job.advance(Action::Fail(reason)), Some(delay));
        assert_eq!(job.recovery.unwrap().next_provider, next);
        job.configure_recovery::<MockProvider>();
        assert!(
            job.recovery.is_none(),
            "a non-preview job cannot switch routes"
        );
    }
}

#[tokio::test]
async fn provider_drill_switch_after_claim_preserves_running_preview_and_single_hold() {
    use crate::providers::{DrillAction, DrillRecord};
    let store =
        LocalArtifacts::new(std::env::temp_dir().join(format!("quya-drill-{}", Uuid::new_v4())));
    let worker = Worker::with_store(
        PgPool::connect_lazy_with(PgConnectOptions::new()),
        MockProvider,
        store.clone(),
    );
    let owner = Uuid::new_v4();
    let mut record = DrillRecord::run(None, DrillAction::Check).await.unwrap();
    for (action, user, expected) in [
        (DrillAction::Timeout, owner, MockB),
        (DrillAction::Check, Uuid::new_v4(), MockA),
        (DrillAction::Undo, owner, MockA),
        (DrillAction::Http503, owner, MockB),
    ] {
        let mut job = queued("music");
        let (id, hold) = (job.id, Uuid::new_v4());
        job.user_id = user;
        job.freeze_id = Some(hold);
        let input = synthetic_preview("fast").to_string();
        job.prompt = Some(input.clone());
        job.configure_recovery::<MockProvider>();
        assert_eq!(job.advance(Action::Claim), Some(LEASE_SECONDS));
        assert_eq!(job.status, Running);
        record = DrillRecord::run(Some(&record), action).await.unwrap();
        let trace = Trace {
            standby_for: (record.active == MockB).then_some(owner),
            ..Trace::default()
        };
        let outcome = worker.execute(&mut job, &trace).await.unwrap().unwrap();
        assert_eq!(
            trace.stages.into_inner().unwrap(),
            [Preparing, Rendering, Saving]
        );
        assert_eq!(job.advance(outcome), Some(0));
        assert_eq!(job.advance(complete()), None);
        assert_eq!((job.id, job.freeze_id, job.attempts), (id, Some(hold), 1));
        assert_eq!((job.status, job.cost_credits), (Succeeded, 5));
        assert_eq!(job.recovery.unwrap().provider, expected);
        assert_eq!(job.prompt.as_ref().unwrap(), &input);
        let request = preview_request(id, &input).unwrap().0;
        let local = crate::providers::LocalMusicProvider {
            route: expected,
            variation: None,
            scenario: None,
            attempt: 1,
        };
        let bytes = store.read(id, 1).await.unwrap();
        assert!(
            bytes
                == local
                    .generate_music(&request.prompt)
                    .await
                    .unwrap()
                    .output
                    .bytes
        );
        store.discard(id, 1).await.unwrap();
    }
}
