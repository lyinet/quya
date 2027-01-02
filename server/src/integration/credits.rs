use quya_server::{
    credits::CreditError,
    repository::{Page, Workspace},
};
use sqlx::PgPool;
use tokio::task::JoinSet;
use uuid::Uuid;

use super::{user, with_database};

async fn make_admin(db: &PgPool) -> Workspace {
    let id = user(db).await;
    sqlx::query("UPDATE users SET is_admin = true WHERE id = $1")
        .bind(id)
        .execute(db)
        .await
        .unwrap();
    Workspace::new(db.clone(), id)
}

// Replay the whole test ledger in commit order. No prefix may overdraw either bucket.
async fn check_account(repo: &Workspace, balance: i64, frozen: i64, count: usize) {
    let account = repo.credit_account().await.unwrap();
    let rows = repo
        .credit_ledger(Page::new(100, 0).unwrap())
        .await
        .unwrap();
    assert_eq!(rows.len(), count);
    let mut totals = (0, 0);
    for row in rows.iter().rev() {
        assert_eq!(row.user_id, account.user_id);
        totals.0 += row.balance_delta;
        totals.1 += row.frozen_delta;
        assert!(totals.0 >= 0 && totals.1 >= 0);
    }
    assert!(rows.windows(2).all(|w| w[0].created_at > w[1].created_at));
    if let Some(last) = rows.first() {
        assert_eq!(last.created_at, account.updated_at);
    }
    assert_eq!(totals, (account.balance, account.frozen));
    assert_eq!(totals, (balance, frozen));
}

#[tokio::test]
async fn retries_return_original_entries_and_reject_changed_requests() {
    use CreditError::*;
    with_database(|db| async move {
        let admin = make_admin(&db).await;
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let other_id = user(&db).await;
        let other = Workspace::new(db.clone(), other_id);
        assert!(matches!(
            repo.admin_top_up(owner, 100, "grant").await,
            Err(NotAdmin)
        ));
        assert!(matches!(
            admin.admin_top_up(Uuid::new_v4(), 1, "grant").await,
            Err(UserNotFound)
        ));
        assert!(matches!(
            repo.freeze(1, "a").await,
            Err(InsufficientBalance)
        ));
        check_account(&repo, 0, 0, 0).await;

        let grant = admin.admin_top_up(owner, 100, "grant").await.unwrap();
        assert!(grant.admin_id.is_some());
        admin.admin_top_up(other_id, 8, "grant").await.unwrap();
        let a = repo.freeze(70, "a").await.unwrap();
        let b = repo.freeze(30, "b").await.unwrap();
        check_account(&repo, 0, 100, 3).await;
        assert!(matches!(
            repo.settle(a.id, 71, "done").await,
            Err(InvalidAmount)
        ));
        assert!(matches!(
            other.refund(a.id, "done").await,
            Err(FreezeNotFound)
        ));
        assert!(matches!(
            repo.refund(grant.id, "done").await,
            Err(FreezeNotFound)
        ));
        let done = repo.settle(a.id, 40, "done").await.unwrap();
        assert_eq!((done.balance_delta, done.frozen_delta), (30, -70));
        check_account(&repo, 30, 30, 4).await;

        assert_eq!(
            admin.admin_top_up(owner, 100, "grant").await.unwrap(),
            grant
        );
        assert_eq!(repo.freeze(70, "a").await.unwrap(), a);
        assert_eq!(repo.settle(a.id, 40, "done").await.unwrap(), done);
        assert!(matches!(
            repo.refund(a.id, "new").await,
            Err(AlreadySettled)
        ));
        for conflict in [
            admin.admin_top_up(owner, 101, "grant").await,
            make_admin(&db)
                .await
                .admin_top_up(owner, 100, "grant")
                .await,
            repo.freeze(100, "grant").await,
            repo.freeze(1, "a").await,
            repo.settle(a.id, 41, "done").await,
            repo.settle(b.id, 40, "done").await,
        ] {
            assert!(matches!(conflict, Err(IdempotencyConflict)));
        }
        sqlx::query("UPDATE users SET is_admin = false WHERE id = $1")
            .bind(grant.admin_id.unwrap())
            .execute(&db)
            .await
            .unwrap();
        for key in ["grant", "after-revocation"] {
            assert!(matches!(
                admin.admin_top_up(owner, 100, key).await,
                Err(NotAdmin)
            ));
        }
        check_account(&repo, 30, 30, 4).await;
        let refund = repo.refund(b.id, "cancel").await.unwrap();
        assert_eq!(refund.kind, "refund");
        assert_eq!(repo.settle(b.id, 0, "cancel").await.unwrap(), refund);
        let c = repo.freeze(60, "c").await.unwrap();
        let full = repo.settle(c.id, 60, "full").await.unwrap();
        assert_eq!((full.balance_delta, full.frozen_delta), (0, -60));
        check_account(&repo, 0, 0, 7).await;
        check_account(&other, 8, 0, 1).await;
    })
    .await;
}

#[tokio::test]
async fn concurrent_top_ups_freezes_and_finalizations_are_serialized() {
    with_database(|db| async move {
        let admin = make_admin(&db).await;
        let owner = user(&db).await;
        let repo = Workspace::new(db, owner);
        let mut grants = JoinSet::new();
        for _ in 0..12 {
            let actor = admin.clone();
            grants.spawn(async move { actor.admin_top_up(owner, 100, "one").await.unwrap().id });
        }
        let ids = grants.join_all().await;
        assert!(ids.iter().all(|&id| id == ids[0]));
        check_account(&repo, 100, 0, 1).await;

        let mut freezes = JoinSet::new();
        for i in 0..12 {
            let repo = repo.clone();
            freezes.spawn(async move { repo.freeze(40, &format!("hold-{i}")).await });
        }
        let mut held = Vec::new();
        for result in freezes.join_all().await {
            match result {
                Ok(row) => held.push(row.id),
                Err(CreditError::InsufficientBalance) => (),
                other => panic!("unexpected freeze result: {other:?}"),
            }
        }
        assert_eq!(held.len(), 2);
        check_account(&repo, 20, 80, 3).await;

        let mut finals = JoinSet::new();
        for i in 0..12 {
            let repo = repo.clone();
            let id = held[0];
            finals.spawn(async move { repo.settle(id, 25, &format!("finish-{i}")).await });
        }
        let mut winners = 0;
        for result in finals.join_all().await {
            match result {
                Ok(_) => winners += 1,
                Err(CreditError::AlreadySettled) => (),
                other => panic!("unexpected settlement result: {other:?}"),
            }
        }
        assert_eq!(winners, 1);
        check_account(&repo, 35, 40, 4).await;

        let (first, retry) =
            tokio::join!(repo.refund(held[1], "back"), repo.refund(held[1], "back"));
        assert_eq!(first.unwrap(), retry.unwrap());
        check_account(&repo, 75, 0, 5).await;
    })
    .await;
}

#[tokio::test]
async fn concurrent_settlement_and_refund_close_a_freeze_only_once() {
    with_database(|db| async move {
        let admin = make_admin(&db).await;
        for refund_key in ["finish", "cancel"] {
            let owner = user(&db).await;
            let repo = Workspace::new(db.clone(), owner);
            admin.admin_top_up(owner, 100, "grant").await.unwrap();
            let held = repo.freeze(60, "hold").await.unwrap();
            let (charge, refund) = tokio::join!(
                repo.settle(held.id, 25, "finish"),
                repo.refund(held.id, refund_key)
            );
            let (winner, rejected, balance) = match (charge, refund) {
                (Ok(entry), Err(error)) => {
                    assert_eq!(entry.kind, "settle");
                    assert_eq!(repo.settle(held.id, 25, "finish").await.unwrap(), entry);
                    (entry, error, 75)
                }
                (Err(error), Ok(entry)) => {
                    assert_eq!(entry.kind, "refund");
                    assert_eq!(repo.refund(held.id, refund_key).await.unwrap(), entry);
                    (entry, error, 100)
                }
                _ => panic!("exactly one of settlement and refund must succeed"),
            };
            assert_eq!(winner.freeze_id, Some(held.id));
            if refund_key == "finish" {
                assert!(matches!(rejected, CreditError::IdempotencyConflict));
            } else {
                assert!(matches!(rejected, CreditError::AlreadySettled));
            }
            check_account(&repo, balance, 0, 3).await;
        }
    })
    .await;
}

#[tokio::test]
async fn failed_ledger_insert_rolls_back_and_full_refunds_always_fit() {
    with_database(|db| async move {
        let admin = make_admin(&db).await;
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        admin.admin_top_up(owner, i64::MAX, "max").await.unwrap();
        assert!(matches!(
            admin.admin_top_up(owner, 1, "extra").await,
            Err(CreditError::Overflow)
        ));
        sqlx::query(
            "ALTER TABLE credit_ledger ADD CONSTRAINT fail_freeze CHECK (kind <> 'freeze')",
        )
        .execute(&db)
        .await
        .unwrap();
        assert!(matches!(
            repo.freeze(i64::MAX, "hold").await,
            Err(CreditError::Database(_))
        ));
        check_account(&repo, i64::MAX, 0, 1).await;
        sqlx::query("ALTER TABLE credit_ledger DROP CONSTRAINT fail_freeze")
            .execute(&db)
            .await
            .unwrap();
        let entry = repo.freeze(i64::MAX, "hold").await.unwrap();
        assert!(matches!(
            admin.admin_top_up(owner, 1, "extra").await,
            Err(CreditError::Overflow)
        ));
        check_account(&repo, 0, i64::MAX, 2).await;
        repo.refund(entry.id, "cancel").await.unwrap();
        check_account(&repo, i64::MAX, 0, 3).await;
    })
    .await;
}

#[tokio::test]
async fn missing_frozen_credits_on_refund_take_precedence_over_overflow() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let grant = make_admin(&db)
            .await
            .admin_top_up(owner, i64::MAX, "max")
            .await
            .unwrap();
        let hold = repo.freeze(1, "hold").await.unwrap();
        // Simulate a legacy account with an unrecorded release.
        sqlx::query(
            "UPDATE credit_accounts SET balance = balance + 1, frozen = 0 WHERE user_id = $1",
        )
        .bind(owner)
        .execute(&db)
        .await
        .unwrap();
        let before = repo.credit_account().await.unwrap();
        assert!(matches!(
            repo.refund(hold.id, "cancel").await,
            Err(CreditError::InconsistentBalance)
        ));
        let after = repo.credit_account().await.unwrap();
        assert_eq!((after.balance, after.frozen), (i64::MAX, 0));
        assert_eq!(after.updated_at, before.updated_at);
        let rows = repo.credit_ledger(Page::new(10, 0).unwrap()).await.unwrap();
        assert_eq!(rows, vec![hold, grant]);
    })
    .await;
}

async fn assert_refund_rejected(db: &PgPool, owner: Uuid, id: Uuid, amount: i64, constraint: &str) {
    let err = sqlx::query(
        "INSERT INTO credit_ledger
             (user_id, kind, balance_delta, frozen_delta, freeze_id, idempotency_key)
         VALUES ($1, 'refund', $3, -$3, $2, 'bad')",
    )
    .bind(owner)
    .bind(id)
    .bind(amount)
    .execute(db)
    .await
    .unwrap_err();
    assert_eq!(
        err.as_database_error().unwrap().constraint(),
        Some(constraint)
    );
}

#[tokio::test]
async fn upgrade_from_s3_preserves_history_but_only_real_holds_can_be_released() {
    use sqlx::migrate::Migrate;

    super::with_schema(|db| async move {
        let migrations = sqlx::migrate!("./migrations");
        let mut conn = db.acquire().await.unwrap();
        conn.ensure_migrations_table().await.unwrap();
        for migration in migrations.iter().take_while(|m| m.version <= 2) {
            conn.apply(migration).await.unwrap();
        }
        drop(conn);
        let owner = user(&db).await;
        sqlx::query("INSERT INTO credit_accounts (user_id, balance, frozen) VALUES ($1, 89, 20)")
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        // S3 allowed arbitrary movements, even an unbalanced row named 'freeze'.
        sqlx::query(
            "INSERT INTO credit_ledger (user_id, kind, balance_delta, frozen_delta, idempotency_key)
             VALUES ($1, 'adjustment', 100, 5, 'legacy'),
                    ($1, 'freeze', -1, 5, 'unbalanced'),
                    ($1, 'freeze', -10, 10, 'valid')",
        )
        .bind(owner)
        .execute(&db)
        .await
        .unwrap();
        migrations.run(&db).await.unwrap();
        let repo = Workspace::new(db.clone(), owner);
        let history = repo.credit_ledger(Page::new(10, 0).unwrap()).await.unwrap();
        assert_eq!(history.len(), 3);
        assert!(
            history
                .iter()
                .all(|row| row.admin_id.is_none() && row.freeze_id.is_none())
        );
        for key in ["legacy", "unbalanced"] {
            let row = history
                .iter()
                .find(|row| row.idempotency_key == key)
                .unwrap();
            assert_refund_rejected(&db, owner, row.id, 5, "credit_ledger_freeze_fk").await;
            assert!(matches!(
                repo.refund(row.id, "close").await,
                Err(CreditError::FreezeNotFound)
            ));
        }
        assert!(matches!(
            repo.freeze(5, "unbalanced").await,
            Err(CreditError::IdempotencyConflict)
        ));
        let valid = repo.freeze(10, "valid").await.unwrap();
        assert!(history.contains(&valid));
        repo.refund(valid.id, "close").await.unwrap();
        let account = repo.credit_account().await.unwrap();
        assert_eq!((account.balance, account.frozen), (99, 10));
        let rows = repo.credit_ledger(Page::new(10, 0).unwrap()).await.unwrap();
        assert_eq!(&rows[1..], history);
    })
    .await;
}

#[tokio::test]
async fn migration_rejects_mismatched_or_duplicate_freeze_references() {
    with_database(|db| async move {
        let admin = make_admin(&db).await;
        let a = user(&db).await;
        let b = user(&db).await;
        let repo = Workspace::new(db.clone(), a);
        let grant = admin.admin_top_up(a, 10, "first").await.unwrap();
        admin.admin_top_up(b, 10, "first").await.unwrap();
        let freeze = repo.freeze(10, "hold").await.unwrap();
        for (owner, id, amount) in [(b, freeze.id, 10), (a, grant.id, 10), (a, freeze.id, 9)] {
            assert_refund_rejected(&db, owner, id, amount, "credit_ledger_freeze_fk").await;
        }
        repo.settle(freeze.id, 10, "close").await.unwrap();
        assert_refund_rejected(&db, a, freeze.id, 10, "credit_ledger_one_settlement").await;
        check_account(&repo, 0, 0, 3).await;
    })
    .await;
}

const BALANCE: &str = "/api/credits/balance";
const LEDGER: &str = "/api/credits/ledger";

#[test]
fn credit_openapi_describes_only_authenticated_reads_and_public_fields() {
    use crate::{ApiDoc, OpenApi};
    use serde_json::json;
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    for path in [BALANCE, LEDGER] {
        let item = &doc["paths"][path];
        assert!(item.get("post").is_none());
        let get = &item["get"];
        assert_eq!(get["security"], json!([{"bearerAuth": []}]));
        assert!(get["responses"]["401"].is_object());
        let schema = &get["responses"]["200"]["content"]["application/json"]["schema"];
        if path == BALANCE {
            assert_eq!(schema["$ref"], "#/components/schemas/CreditAccount");
        } else {
            assert_eq!(
                schema["items"]["$ref"],
                "#/components/schemas/CreditLedgerEntry"
            );
            assert_eq!(get["parameters"].as_array().unwrap().len(), 2);
        }
    }
    let props = &doc["components"]["schemas"]["CreditLedgerEntry"]["properties"];
    assert!(props["freeze_id"].is_object());
    for field in [
        "admin_id",
        "idempotency_key",
        "held_amount",
        "released_amount",
    ] {
        assert!(props.get(field).is_none());
    }
}

#[tokio::test]
async fn credit_reads_require_access_isolate_users_and_paginate() {
    use super::catalog::request;
    use crate::{AppState, app_with_state, issue_token};
    use axum::http::StatusCode as S;
    use serde_json::json;

    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let refresh = issue_token(&state, owner, "refresh", 60).unwrap();
        let app = app_with_state(state);
        for path in [BALANCE, LEDGER] {
            for token in ["", &refresh] {
                request(&app, token, path, None, S::UNAUTHORIZED).await;
            }
            request(&app, &access, path, Some(json!({})), S::METHOD_NOT_ALLOWED).await;
        }
        for query in [
            "limit=0",
            "limit=101",
            "offset=-1",
            "user_id=other",
            "limit=1&limit=2",
        ] {
            request(
                &app,
                &access,
                &format!("{LEDGER}?{query}"),
                None,
                S::BAD_REQUEST,
            )
            .await;
        }
        let empty = request(&app, &access, BALANCE, None, S::OK).await;
        assert_eq!(empty["user_id"], json!(owner));
        assert_eq!(empty["balance"], 0);
        assert_eq!(empty["frozen"], 0);
        assert!(empty["updated_at"].is_string());
        assert_eq!(request(&app, &access, LEDGER, None, S::OK).await, json!([]));

        make_admin(&db)
            .await
            .admin_top_up(owner, 50, "first")
            .await
            .unwrap();
        let held = repo.freeze(20, "freeze").await.unwrap();
        let balance = request(&app, &access, BALANCE, None, S::OK).await;
        assert_eq!(balance["balance"], 30);
        assert_eq!(balance["frozen"], 20);
        repo.settle(held.id, 12, "charge").await.unwrap();
        let rows = request(&app, &access, LEDGER, None, S::OK).await;
        assert_eq!(rows.as_array().unwrap().len(), 3);
        assert_eq!(rows[0]["kind"], "settle");
        assert_eq!(rows[0]["freeze_id"], json!(held.id));
        assert_eq!(rows[0]["balance_delta"], 8);
        assert_eq!(rows[0]["frozen_delta"], -20);
        assert_eq!(rows[2]["kind"], "top_up");
        for row in rows.as_array().unwrap() {
            assert!(row.get("admin_id").is_none());
            assert!(row.get("idempotency_key").is_none());
            assert!(row.get("held_amount").is_none());
            assert!(row.get("released_amount").is_none());
            assert!(row["created_at"].is_string());
        }
        let page = request(
            &app,
            &access,
            &format!("{LEDGER}?limit=1&offset=1"),
            None,
            S::OK,
        )
        .await;
        assert_eq!(page, json!([rows[1]]));
        assert_eq!(page[0]["id"], json!(held.id));
        assert_eq!(request(&app, &second, LEDGER, None, S::OK).await, json!([]));
        let other_balance = request(
            &app,
            &second,
            &format!("{BALANCE}?user_id={owner}"),
            None,
            S::OK,
        )
        .await;
        assert_eq!(other_balance["user_id"], json!(other));
        assert_eq!(other_balance["balance"], 0);
    })
    .await;
}

const AUDIT: &str = "/api/credits/audit";

#[tokio::test]
async fn audit_contract_is_read_only_authenticated_and_hides_private_fields() {
    use super::catalog::request;
    use crate::{ApiDoc, AppState, OpenApi, app_with_state};
    use axum::http::StatusCode as S;
    use serde_json::json;

    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let endpoint = &doc["paths"][AUDIT];
    let get = &endpoint["get"];
    assert_eq!(get["security"], json!([{"bearerAuth": []}]));
    assert!(endpoint.get("post").is_none());
    assert_eq!(
        get["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/CreditAudit"
    );
    let params = get["parameters"].as_array().unwrap();
    assert_eq!(params.len(), 4);
    for key in ["project_id", "job_id", "limit", "offset"] {
        assert!(params.iter().any(|item| item["name"] == key));
    }
    let fields = &doc["components"]["schemas"]["AuditEntry"]["properties"];
    assert_eq!(fields["balance_delta"]["type"], "string");
    assert_eq!(fields["frozen_delta"]["type"], "string");
    for key in ["user_id", "admin_id", "idempotency_key", "params", "result"] {
        assert!(fields.get(key).is_none());
    }
    let app = app_with_state(AppState::unconfigured());
    request(&app, "", AUDIT, None, S::UNAUTHORIZED).await;
    request(
        &app,
        "",
        &format!("{AUDIT}?job_id=bad"),
        None,
        S::UNAUTHORIZED,
    )
    .await;
}

#[tokio::test]
async fn audit_scopes_preview_pairs_without_narrowing_account_reconciliation() {
    use super::{
        catalog::{request, request_with_method},
        drafts::{save, start},
    };
    use crate::{AppState, app_with_state, issue_token};
    use axum::http::StatusCode as S;
    use serde_json::json;

    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let empty = request(&app, &a, AUDIT, None, S::OK).await;
        assert_eq!(empty["entries"], json!([]));
        assert_eq!(empty["account"]["balance"], "0");
        for query in [
            "limit=0",
            "limit=101",
            "offset=-1",
            "user_id=other",
            "job_id=no",
            "project_id=no",
            "offset=1&offset=2",
        ] {
            request(&app, &a, &format!("{AUDIT}?{query}"), None, S::BAD_REQUEST).await;
        }
        make_admin(&db)
            .await
            .admin_top_up(owner, 50, "initial")
            .await
            .unwrap();
        let repo = Workspace::new(db.clone(), owner);
        let hold = repo.freeze(20, "hold").await.unwrap();
        repo.settle(hold.id, 12, "partial").await.unwrap();
        let draft = Uuid::new_v4();
        save(
            &app,
            &a,
            &format!("/api/drafts/{draft}"),
            &start(&app, &a).await,
            S::OK,
        )
        .await;
        let queued = request(
            &app,
            &a,
            "/api/generations",
            Some(json!({"draft_id":draft,"revision":1})),
            S::ACCEPTED,
        )
        .await;
        let job = queued["id"].as_str().unwrap();
        let open = request(&app, &a, AUDIT, None, S::OK).await;
        assert_eq!(
            open["account"],
            json!({"balance":"33","frozen":"5","ledger_balance":"33","ledger_frozen":"5"})
        );
        let project = open["projects"][0]["id"].as_str().unwrap();
        request_with_method(
            &app,
            &a,
            "POST",
            &format!("/api/generations/{job}/cancel"),
            None,
            S::OK,
        )
        .await;
        let all = request(&app, &a, AUDIT, None, S::OK).await;
        assert_eq!(
            all["totals"],
            json!({"entries":5,"added":"50","reserved":"25","charged":"12","returned":"13"})
        );
        assert_eq!(
            all["account"],
            json!({"balance":"38","frozen":"0","ledger_balance":"38","ledger_frozen":"0"})
        );
        let path = format!("{AUDIT}?project_id={project}&job_id={job}&limit=1");
        let subset = request(&app, &a, &path, None, S::OK).await;
        assert_eq!(subset["account"], all["account"]);
        assert_eq!(
            subset["totals"],
            json!({"entries":2,"added":"0","reserved":"5","charged":"0","returned":"5"})
        );
        assert_eq!(subset["entries"].as_array().unwrap().len(), 1);
        assert_eq!(subset["entries"][0]["job_id"], job);
        let foreign = request(&app, &b, &path, None, S::OK).await;
        assert_eq!(foreign["entries"], json!([]));
        assert_eq!(foreign["projects"], json!([]));
        sqlx::query("UPDATE projects SET deleted_at=now() WHERE user_id=$1")
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        let hidden = request(&app, &a, &path, None, S::OK).await;
        assert_eq!(hidden["entries"], json!([]));
        let account = request(&app, &a, AUDIT, None, S::OK).await;
        assert_eq!(account["totals"], all["totals"]);
        assert!(
            account["entries"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["job_id"].is_null())
        );
    })
    .await;
}
