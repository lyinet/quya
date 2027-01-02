//! Run real migrations in a new schema per test. The explicit DB mode fails closed.
use std::{env, future::Future, time::Duration};

use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use uuid::Uuid;

mod catalog;
mod channels;
mod credits;
mod drafts;
mod generations;
mod inspirations;
mod jobs;
mod producers;
mod repository;
mod shares;

pub(super) async fn with_database<F, Fut>(test: F)
where
    F: FnOnce(PgPool) -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    with_schema(|db| async move {
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        test(db).await;
    })
    .await;
}

// Upgrade tests need the same isolation and cleanup before the first migration.
async fn with_schema<F, Fut>(test: F)
where
    F: FnOnce(PgPool) -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let url = env::var("QUYA_TEST_DATABASE_URL")
        .or_else(|_| env::var("QUYA_DATABASE_URL"))
        .unwrap_or_else(|_| "postgres://quya@127.0.0.1:5432/quya_dev".to_owned());
    let options = url
        .parse::<PgConnectOptions>()
        .unwrap_or_else(|_| panic!("测试数据库连接配置无效"));
    let admin = PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(options.clone())
        .await;
    let admin = match admin {
        Ok(pool) => pool,
        Err(_)
            if env::var_os("QUYA_RUN_DB_TESTS").is_none()
                && env::var_os("QUYA_TEST_DATABASE_URL").is_none() =>
        {
            eprintln!("跳过 PostgreSQL 测试，设置 QUYA_RUN_DB_TESTS=1 强制执行");
            return;
        }
        Err(_) => panic!("数据库集成测试无法连接数据库"),
    };

    let schema = format!("quya_test_{}", Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&admin)
        .await
        .unwrap();
    let options = options.options([("search_path", schema.as_str())]);
    // A failed assertion must not strand test rows in the development database.
    let outcome = tokio::spawn(async move {
        let db = PgPoolOptions::new()
            .max_connections(5)
            .connect_with(options)
            .await
            .unwrap();
        test(db).await;
    })
    .await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&admin)
        .await
        .unwrap();
    if let Err(err) = outcome {
        std::panic::resume_unwind(err.into_panic());
    }
}

async fn user(db: &PgPool) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, $3, '测试用户')")
        .bind(id)
        .bind(format!("{id}@example.test"))
        .bind(Uuid::new_v4().to_string())
        .execute(db).await.unwrap();
    id
}
