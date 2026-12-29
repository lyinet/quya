use quya_server::{
    domain::{JobStatus, NewVersion},
    repository::{Channels, Page, Workspace},
};
use serde_json::json;
use sqlx::Error;
use tokio::task::JoinSet;
use uuid::Uuid;

use super::{user, with_database};

fn page() -> Page {
    Page::new(50, 0).unwrap()
}

fn version(parent: Option<Uuid>) -> NewVersion {
    NewVersion {
        parent_version_id: parent,
        change_summary: "提高速度".into(),
        params: json!({"bpm": 110, "options": {"instrumental": true}}),
        genes: json!({"styles": ["folk", "pop"]}),
    }
}

fn sql_state(error: Error, expected: &str) {
    assert_eq!(
        error.as_database_error().unwrap().code().as_deref(),
        Some(expected)
    );
}

#[tokio::test]
async fn repository_scopes_projects_songs_and_branches_to_owner() {
    with_database(|db| async move {
        let a = Workspace::new(db.clone(), user(&db).await);
        let b = Workspace::new(db.clone(), user(&db).await);
        let p = a.create_project("第一张专辑", "草稿").await.unwrap();
        assert_eq!(a.project(p.id).await.unwrap().description, "草稿");
        assert!(a.songs(p.id, page()).await.unwrap().is_empty());
        let s1 = a.create_song(p.id, "第一首").await.unwrap();
        let s2 = a.create_song(p.id, "第二首").await.unwrap();
        assert_eq!(a.songs(p.id, page()).await.unwrap().len(), 2);
        let root = a.create_version(s1.id, &version(None)).await.unwrap();
        let child = a
            .create_version(s1.id, &version(Some(root.id)))
            .await
            .unwrap();
        let saved = a.version(child.id).await.unwrap();
        assert_eq!(saved.parent_version_id, Some(root.id));
        assert_eq!(saved.params, version(None).params);
        assert_eq!(saved.genes, version(None).genes);
        assert_eq!(saved.version_number, 2);
        assert!(matches!(
            a.create_version(s2.id, &version(Some(root.id))).await,
            Err(Error::RowNotFound)
        ));
        assert_eq!(a.song(s2.id).await.unwrap().updated_at, s2.updated_at);
        assert_eq!(
            a.create_version(s2.id, &version(None))
                .await
                .unwrap()
                .version_number,
            1
        );

        assert!(b.projects(page()).await.unwrap().is_empty());
        assert!(matches!(b.project(p.id).await, Err(Error::RowNotFound)));
        assert!(matches!(
            b.create_song(p.id, "越权").await,
            Err(Error::RowNotFound)
        ));
        assert!(matches!(
            b.songs(p.id, page()).await,
            Err(Error::RowNotFound)
        ));
        assert!(matches!(b.song(s1.id).await, Err(Error::RowNotFound)));
        assert!(matches!(b.version(root.id).await, Err(Error::RowNotFound)));
        assert!(matches!(
            b.versions(s1.id, page()).await,
            Err(Error::RowNotFound)
        ));
        assert!(matches!(
            b.create_version(s1.id, &version(None)).await,
            Err(Error::RowNotFound)
        ));
    })
    .await;
}

#[tokio::test]
async fn repository_numbers_concurrent_versions_without_gaps() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let p = repo.create_project("并发", "").await.unwrap();
        let song = repo.create_song(p.id, "主题").await.unwrap();
        let root = repo.create_version(song.id, &version(None)).await.unwrap();
        let mut writers = JoinSet::new();
        for _ in 0..12 {
            let repo = repo.clone();
            writers.spawn(async move {
                repo.create_version(song.id, &version(Some(root.id)))
                    .await
                    .unwrap()
            });
        }
        while let Some(result) = writers.join_next().await {
            assert_eq!(result.unwrap().parent_version_id, Some(root.id));
        }
        let versions = repo.versions(song.id, page()).await.unwrap();
        let numbers: Vec<_> = versions.iter().map(|v| v.version_number).collect();
        assert_eq!(numbers, (1..=13).collect::<Vec<_>>());
        let subset = repo
            .versions(song.id, Page::new(2, 9).unwrap())
            .await
            .unwrap();
        assert_eq!(subset[0].version_number, 10);
        assert_eq!(subset[1].version_number, 11);
    })
    .await;
}

#[tokio::test]
async fn repository_round_trips_lyrics_genes_inspirations_jobs_and_channels() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let other = Workspace::new(db.clone(), user(&db).await);
        let p = repo.create_project("专辑", "").await.unwrap();
        let song = repo.create_song(p.id, "序").await.unwrap();
        let v = repo.create_version(song.id, &version(None)).await.unwrap();
        let sections = json!([{"type":"verse", "lines":[{"locked":true}]}]);
        let words = ["重复词".to_owned()];
        repo.create_lyrics(v.id, &sections, &words).await.unwrap();
        let lyrics = repo.lyrics(v.id).await.unwrap();
        assert_eq!(lyrics.sections, sections);
        assert_eq!(lyrics.forbidden_words, words);
        assert!(matches!(other.lyrics(v.id).await, Err(Error::RowNotFound)));
        assert!(matches!(
            other.create_lyrics(v.id, &sections, &[]).await,
            Err(Error::RowNotFound)
        ));

        let gene = repo
            .create_music_gene(Some(song.id), "风格", &v.genes)
            .await
            .unwrap();
        assert_eq!(repo.music_gene(gene.id).await.unwrap().genes, v.genes);
        assert!(matches!(
            other.music_gene(gene.id).await,
            Err(Error::RowNotFound)
        ));
        assert!(matches!(
            other
                .create_music_gene(Some(song.id), "风格", &v.genes)
                .await,
            Err(Error::RowNotFound)
        ));
        let idea = repo
            .create_inspiration("text", "日出", &["清晨".into()])
            .await
            .unwrap();
        assert_eq!(repo.inspiration(idea.id).await.unwrap().tags, ["清晨"]);
        assert!(matches!(
            other.inspiration(idea.id).await,
            Err(Error::RowNotFound)
        ));

        let job = repo
            .create_job(Some(song.id), "music", &v.params)
            .await
            .unwrap();
        assert_eq!(job.status, JobStatus::Queued);
        assert_eq!(repo.job(job.id).await.unwrap().params, v.params);
        assert!(matches!(other.job(job.id).await, Err(Error::RowNotFound)));
        assert!(matches!(
            other.create_job(Some(song.id), "music", &v.params).await,
            Err(Error::RowNotFound)
        ));
        let channels = Channels(db);
        let ch = channels
            .create("test", "https://example.test")
            .await
            .unwrap();
        assert!(!channels.get(ch.id).await.unwrap().enabled);
        let limits = json!({"max_seconds":90});
        channels
            .add_capability(ch.id, "model", "music", &limits)
            .await
            .unwrap();
        let caps = channels.capabilities(ch.id).await.unwrap();
        assert_eq!(caps[0].params, limits);
        sql_state(
            channels
                .add_capability(ch.id, "model", "music", &limits)
                .await
                .unwrap_err(),
            "23505",
        );
    })
    .await;
}

#[tokio::test]
async fn repository_credit_accounts_are_unique_and_ledger_is_scoped() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let account = repo.credit_account().await.unwrap();
        assert_eq!((account.balance, account.frozen), (0, 0));
        assert_eq!(
            repo.credit_account().await.unwrap().updated_at,
            account.updated_at
        );
        sqlx::query("UPDATE users SET is_admin = true WHERE id = $1")
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        repo.admin_top_up(owner, 10, "first").await.unwrap();
        assert_eq!(repo.credit_account().await.unwrap().balance, 10);
        // Bypass the service only to verify the unique constraint itself.
        sql_state(
            sqlx::query(
                "INSERT INTO credit_ledger (user_id, admin_id, kind, balance_delta, idempotency_key)
                 VALUES ($1, $1, 'top_up', 10, 'first')",
            )
            .bind(owner)
            .execute(&db)
            .await
            .unwrap_err(),
            "23505",
        );
        assert_eq!(
            repo.credit_ledger(page()).await.unwrap()[0].balance_delta,
            10
        );
        let other = Workspace::new(db.clone(), user(&db).await);
        assert!(other.credit_ledger(page()).await.unwrap().is_empty());
        sql_state(
            sqlx::query("UPDATE credit_accounts SET frozen = -1 WHERE user_id = $1")
                .bind(owner)
                .execute(&db)
                .await
                .unwrap_err(),
            "23514",
        );
    })
    .await;
}

#[tokio::test]
async fn migrations_enforce_owner_parent_and_json_constraints_without_repository() {
    with_database(|db| async move {
        // A second migration pass on an existing schema must be a no-op.
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let repo = Workspace::new(db.clone(), user(&db).await);
        let project = repo.create_project("专辑", "").await.unwrap();
        let song = repo.create_song(project.id, "序").await.unwrap();
        let other_song = repo.create_song(project.id, "终").await.unwrap();
        let root = repo.create_version(song.id, &version(None)).await.unwrap();
        sql_state(sqlx::query("INSERT INTO songs (user_id, project_id, title) VALUES ($1, $2, '跨用户')")
            .bind(user(&db).await).bind(project.id).execute(&db).await.unwrap_err(), "23503");
        sql_state(sqlx::query("INSERT INTO song_versions (song_id, version_number, parent_version_id) VALUES ($1, 1, $2)")
            .bind(other_song.id).bind(root.id).execute(&db).await.unwrap_err(), "23503");
        sql_state(sqlx::query("UPDATE song_versions SET genes = '[]' WHERE id = $1")
            .bind(root.id).execute(&db).await.unwrap_err(), "23514");
        sql_state(sqlx::query("UPDATE song_versions SET params = 'null' WHERE id = $1")
            .bind(root.id).execute(&db).await.unwrap_err(), "23514");
        sql_state(sqlx::query("INSERT INTO song_versions (song_id, version_number) VALUES ($1, 1)")
            .bind(song.id).execute(&db).await.unwrap_err(), "23505");
    }).await;
}

#[tokio::test]
async fn failed_version_insert_rolls_back_song_timestamp_and_number() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let project = repo.create_project("回滚验证", "").await.unwrap();
        let song = repo.create_song(project.id, "初稿").await.unwrap();
        let root = repo.create_version(song.id, &version(None)).await.unwrap();
        let before = repo.song(song.id).await.unwrap();

        // Bypass HTTP validation to fail the INSERT after the song row was updated.
        let mut invalid = version(Some(root.id));
        invalid.params = json!([]);
        sql_state(
            repo.create_version(song.id, &invalid).await.unwrap_err(),
            "23514",
        );
        assert_eq!(
            repo.song(song.id).await.unwrap().updated_at,
            before.updated_at
        );
        let remaining = repo.versions(song.id, page()).await.unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, root.id);

        let retry = repo
            .create_version(song.id, &version(Some(root.id)))
            .await
            .unwrap();
        assert_eq!(retry.version_number, 2);
        assert_eq!(retry.parent_version_id, Some(root.id));
    })
    .await;
}

#[tokio::test]
async fn version_rejects_another_songs_job_even_for_the_same_owner() {
    with_database(|db| async move {
        let repo = Workspace::new(db.clone(), user(&db).await);
        let project = repo.create_project("任务归属", "").await.unwrap();
        let song = repo.create_song(project.id, "第一首").await.unwrap();
        let other = repo.create_song(project.id, "第二首").await.unwrap();
        let job = repo
            .create_job(Some(song.id), "music", &json!({}))
            .await
            .unwrap();
        let insert = "INSERT INTO song_versions (song_id, version_number, generation_job_id)
                      VALUES ($1, 1, $2) RETURNING id";

        sql_state(
            sqlx::query(insert)
                .bind(other.id)
                .bind(job.id)
                .execute(&db)
                .await
                .unwrap_err(),
            "23503",
        );
        assert!(repo.versions(other.id, page()).await.unwrap().is_empty());

        let id: Uuid = sqlx::query_scalar(insert)
            .bind(song.id)
            .bind(job.id)
            .fetch_one(&db)
            .await
            .unwrap();
        let saved = repo.version(id).await.unwrap();
        assert_eq!(saved.song_id, song.id);
        assert_eq!(saved.generation_job_id, Some(job.id));
    })
    .await;
}
