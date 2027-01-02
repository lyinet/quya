use axum::{
    Router,
    body::{Body, to_bytes},
    http::{
        Request, StatusCode,
        header::{AUTHORIZATION, CONTENT_TYPE},
    },
};
use quya_server::{
    domain::NewVersion,
    repository::{Page, Workspace},
};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

use super::{user, with_database};
use crate::{ApiDoc, AppState, OpenApi, app_with_state, issue_token};

pub(super) async fn request(
    app: &Router,
    token: &str,
    path: &str,
    payload: Option<Value>,
    status: StatusCode,
) -> Value {
    let method = if payload.is_some() { "POST" } else { "GET" };
    request_with_method(app, token, method, path, payload, status).await
}

pub(super) async fn request_with_method(
    app: &Router,
    token: &str,
    method: &str,
    path: &str,
    payload: Option<Value>,
    status: StatusCode,
) -> Value {
    let mut req = Request::builder().uri(path).method(method);
    if !token.is_empty() {
        req = req.header(AUTHORIZATION, format!("Bearer {token}"));
    }
    let request = match payload {
        Some(data) => req
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(data.to_string())),
        None => req.body(Body::empty()),
    }
    .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), status, "{method} {path}");
    if status == StatusCode::NO_CONTENT {
        assert!(to_bytes(response.into_body(), 1).await.unwrap().is_empty());
        return Value::Null;
    }
    assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
    let body = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    let value: Value = serde_json::from_slice(&body).unwrap();
    if status.is_client_error() {
        assert!(value["error"]["message"].is_string());
        // Priority tests check the specific conflict for each queue snapshot.
        if status == StatusCode::CONFLICT && path.ends_with("/priority") {
            assert!(matches!(
                value["error"]["code"].as_str(),
                Some("generation_queue_conflict" | "generation_not_reorderable")
            ));
            return value;
        }
        let code = match status {
            StatusCode::BAD_REQUEST => "invalid_request",
            StatusCode::UNAUTHORIZED => "unauthorized",
            StatusCode::NOT_FOUND
                if matches!(
                    path,
                    "/api/provider-profiles/delete" | "/api/provider-profiles/default"
                ) =>
            {
                "profile_copy_not_found"
            }
            StatusCode::NOT_FOUND => "not_found",
            StatusCode::PAYMENT_REQUIRED => "insufficient_credits",
            StatusCode::CONFLICT if path == "/api/generations" => "generation_changed",
            StatusCode::CONFLICT if path.ends_with("/generations/batch") => {
                "generation_queue_conflict"
            }
            StatusCode::CONFLICT
                if path.ends_with("/template") || path.starts_with("/api/project-templates/") =>
            {
                "template_name_taken"
            }
            StatusCode::CONFLICT if path == "/api/provider-profiles/rename" => "profile_name_taken",
            StatusCode::CONFLICT
                if matches!(
                    path,
                    "/api/generations/queue/cancel-all"
                        | "/api/generations/queue/retry-failed"
                        | "/api/generations/queue/pause"
                ) =>
            {
                "generation_queue_conflict"
            }
            StatusCode::CONFLICT if path.ends_with("/cancel") => "generation_not_queued",
            StatusCode::CONFLICT if path.ends_with("/discussion") => "discussion_changed",
            StatusCode::CONFLICT => "draft_changed",
            StatusCode::METHOD_NOT_ALLOWED => "method_not_allowed",
            _ => unreachable!(),
        };
        assert_eq!(value["error"]["code"], code);
    }
    value
}

#[test]
fn openapi_declares_catalog_security_and_payloads() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    assert_eq!(
        doc["components"]["securitySchemes"]["bearerAuth"]["scheme"],
        "bearer"
    );
    for (collection, item, model) in [
        ("/api/inspirations", "/api/inspirations/{id}", "Inspiration"),
        ("/api/projects", "/api/projects/{project_id}", "Project"),
        (
            "/api/projects/{project_id}/songs",
            "/api/songs/{song_id}",
            "Song",
        ),
        (
            "/api/songs/{song_id}/versions",
            "/api/versions/{version_id}",
            "SongVersion",
        ),
    ] {
        for (path, method, status) in [
            (collection, "get", "200"),
            (collection, "post", "201"),
            (item, "get", "200"),
        ] {
            let operation = &doc["paths"][path][method];
            assert_eq!(operation["security"], json!([{"bearerAuth": []}]), "{path}");
            let schema = &operation["responses"][status]["content"]["application/json"]["schema"];
            let reference = if method == "get" && path == collection {
                &schema["items"]["$ref"]
            } else {
                &schema["$ref"]
            };
            assert_eq!(reference, &format!("#/components/schemas/{model}"));
        }
    }
    for (path, method, status) in [
        ("/api/projects/trash", "get", "200"),
        ("/api/projects/{project_id}", "delete", "204"),
        ("/api/projects/{project_id}/restore", "post", "204"),
        ("/api/projects/{project_id}/purge", "delete", "204"),
        ("/api/project-templates/{template_id}", "delete", "204"),
        ("/api/songs/{song_id}/version-tree", "get", "200"),
        ("/api/songs/{song_id}/versions/batch", "post", "200"),
        ("/api/songs/{song_id}/version-search", "post", "200"),
        ("/api/versions/{version_id}/discussion", "get", "200"),
        ("/api/versions/{version_id}/discussion", "post", "200"),
        ("/api/versions/{version_id}/tags", "put", "204"),
        ("/api/versions/{version_id}/milestone", "put", "204"),
        ("/api/songs/{song_id}/release-sheet", "get", "200"),
        (
            "/api/versions/{version_id}/compare/{other_id}",
            "get",
            "200",
        ),
        (
            "/api/versions/{version_id}/lyrics-diff/{other_id}",
            "get",
            "200",
        ),
        ("/api/versions/{version_id}/favorite", "put", "204"),
        ("/api/versions/{version_id}/release", "put", "204"),
        ("/api/versions/{version_id}/rating", "put", "204"),
        ("/api/blind-results/{round_id}", "put", "200"),
        ("/api/blind-results", "get", "200"),
        ("/api/blind-results", "delete", "204"),
    ] {
        let operation = &doc["paths"][path][method];
        assert_eq!(operation["security"], json!([{"bearerAuth": []}]));
        assert!(operation["responses"][status].is_object());
    }
    for (path, method, status, model) in [
        ("/api/project-templates", "get", "200", "ProjectTemplate"),
        (
            "/api/projects/{project_id}/stats",
            "get",
            "200",
            "ProjectStats",
        ),
        (
            "/api/project-templates/{template_id}",
            "get",
            "200",
            "TemplateDetail",
        ),
        (
            "/api/project-templates/{template_id}",
            "patch",
            "200",
            "ProjectTemplate",
        ),
        (
            "/api/projects/{project_id}/template",
            "post",
            "201",
            "ProjectTemplate",
        ),
        ("/api/projects/{project_id}/clone", "post", "201", "Project"),
        (
            "/api/project-templates/{template_id}/projects",
            "post",
            "201",
            "Project",
        ),
    ] {
        let operation = &doc["paths"][path][method];
        assert_eq!(operation["security"], json!([{"bearerAuth": []}]), "{path}");
        let schema = &operation["responses"][status]["content"]["application/json"]["schema"];
        let reference = if path == "/api/project-templates" {
            &schema["items"]["$ref"]
        } else {
            &schema["$ref"]
        };
        assert_eq!(reference, &format!("#/components/schemas/{model}"));
    }
    let schemas = &doc["components"]["schemas"];
    for name in ["VersionNode", "SongVersion", "SetVersionTags"] {
        assert_eq!(
            schemas[name]["properties"]["tags"]["items"]["type"],
            "string"
        );
    }
    assert_eq!(schemas["SetVersionTags"]["required"], json!(["tags"]));
    for name in ["Project", "SongVersion", "VersionNode"] {
        assert_eq!(
            schemas[name]["properties"]["unresolved_count"]["type"],
            "integer"
        );
    }
    assert_eq!(schemas["SetMilestone"]["required"], json!(["milestone"]));
    for name in ["VersionNode", "SongVersion", "SetMilestone"] {
        assert_eq!(schemas[name]["properties"]["milestone"]["type"], "boolean");
    }
    assert_eq!(
        schemas["PurgeProject"]["required"],
        json!(["deleted_at", "confirm"])
    );
    assert_eq!(schemas["RestoreProject"]["required"], json!(["deleted_at"]));
    assert!(schemas["TrashedProject"]["properties"]["deleted_at"].is_object());
    assert_eq!(schemas["VersionSearch"]["required"], json!(["query"]));
    assert_eq!(
        schemas["VersionNode"]["properties"]["change_summary"]["type"],
        "string"
    );
    let pair =
        &doc["paths"]["/api/versions/{version_id}/lyrics-diff/{other_id}"]["get"]["responses"];
    assert_eq!(
        pair["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/LyricPair"
    );
    for side in ["a", "b"] {
        assert_eq!(
            schemas["LyricPair"]["properties"][side]["items"]["type"],
            "string"
        );
    }
    for status in ["400", "401", "404"] {
        assert!(pair[status].is_object());
    }
    let comparison =
        &doc["paths"]["/api/versions/{version_id}/compare/{other_id}"]["get"]["responses"];
    assert_eq!(
        comparison["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/VersionComparison"
    );
    for code in ["400", "401", "404", "409"] {
        assert!(comparison[code].is_object());
    }
    for side in ["a", "b"] {
        assert_eq!(
            schemas["VersionComparison"]["properties"][side]["$ref"],
            "#/components/schemas/ComparedVersion"
        );
    }
    for key in [
        "id",
        "song_id",
        "version_number",
        "lyrics",
        "params",
        "model",
        "cost_credits",
        "created_at",
    ] {
        assert!(schemas["ComparedVersion"]["properties"][key].is_object());
    }
    let sheet = &doc["paths"]["/api/songs/{song_id}/release-sheet"]["get"]["responses"];
    assert_eq!(
        sheet["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ReleaseSheet"
    );
    assert_eq!(
        schemas["ReleaseSheet"]["properties"]["sections"]["items"]["$ref"],
        "#/components/schemas/LyricSection"
    );
    assert_eq!(
        schemas["ReleaseSheet"]["properties"]["genes"]["$ref"],
        "#/components/schemas/Genes"
    );
    let release = &doc["paths"]["/api/versions/{version_id}/release"]["put"];
    assert_eq!(
        release["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/SetRelease"
    );
    for status in ["400", "401", "404"] {
        assert!(release["responses"][status].is_object());
        assert!(sheet[status].is_object());
    }
    assert_eq!(schemas["SetRelease"]["required"], json!(["release"]));
    assert_eq!(
        schemas["SetRelease"]["properties"]["release"]["type"],
        "boolean"
    );
    for schema in ["VersionNode", "SongVersion", "ReleaseSheet"] {
        assert_eq!(
            schemas[schema]["properties"]["is_release"]["type"],
            "boolean"
        );
    }
    for field in ["blind_wins", "blind_total"] {
        for schema in ["VersionNode", "BlindScore", "ReleaseSheet"] {
            assert_eq!(schemas[schema]["properties"][field]["type"], "integer");
        }
    }
    assert_eq!(schemas["SetRating"]["required"], json!(["rating"]));
    for schema in ["SetRating", "VersionNode", "ReleaseSheet"] {
        let rating = &schemas[schema]["properties"]["rating"];
        assert_eq!(rating["minimum"].as_f64(), Some(1.0));
        assert_eq!(rating["maximum"].as_f64(), Some(5.0));
    }
    assert_eq!(
        schemas["NewVersion"]["properties"]["genes"]["type"],
        "object"
    );
}

#[tokio::test]
async fn catalog_create_read_list_validate_and_isolate_users() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let refresh = issue_token(&state, owner, "refresh", 60).unwrap();
        let missing = issue_token(&state, Uuid::new_v4(), "access", 60).unwrap();
        let app = app_with_state(state);
        let projects = "/api/projects";
        for invalid in ["", &refresh, &missing] {
            request(&app, invalid, projects, None, S::UNAUTHORIZED).await;
        }
        for payload in [
            json!({"name":"　"}),
            json!({"name":"曲".repeat(121)}),
            json!({"name":"项目","user_id":other}),
        ] {
            request(&app, &access, projects, Some(payload), S::BAD_REQUEST).await;
        }
        for path in [
            "/api/projects/not-a-uuid",
            "/api/projects?limit=0",
            "/api/projects?limit=101",
            "/api/projects?offset=-1",
        ] {
            request(&app, &access, path, None, S::BAD_REQUEST).await;
        }
        let p = request(
            &app,
            &access,
            projects,
            Some(json!({"name":"  小样  "})),
            S::CREATED,
        )
        .await;
        assert_eq!(p["user_id"], owner.to_string());
        assert_eq!(p["name"], "小样");
        let project = format!("{projects}/{}", p["id"].as_str().unwrap());
        let songs = format!("{project}/songs");
        assert_eq!(request(&app, &access, &project, None, S::OK).await, p);
        assert_eq!(
            request(&app, &access, projects, None, S::OK).await,
            json!([p])
        );
        assert_eq!(
            request(&app, &second, projects, None, S::OK).await,
            json!([])
        );
        request(
            &app,
            &access,
            &songs,
            Some(json!({"title":""})),
            S::BAD_REQUEST,
        )
        .await;
        let s = request(
            &app,
            &access,
            &songs,
            Some(json!({"title":"清晨"})),
            S::CREATED,
        )
        .await;
        assert_eq!(s["project_id"], p["id"]);
        let song = format!("/api/songs/{}", s["id"].as_str().unwrap());
        let versions = format!("{song}/versions");
        // A positional sequence must never be accepted as an object, even with matching types.
        for (path, array) in [
            (projects, json!(["项目", "描述"])),
            (songs.as_str(), json!(["歌名"])),
            (versions.as_str(), json!([null, "初版", {}, {}])),
        ] {
            request(&app, &access, path, Some(array), S::BAD_REQUEST).await;
        }
        assert_eq!(request(&app, &access, &song, None, S::OK).await, s);
        assert_eq!(
            request(&app, &access, &songs, None, S::OK).await,
            json!([s])
        );
        for payload in [
            json!({"params":[]}),
            json!({"genes":null}),
            json!({"cost_credits":3}),
            json!({"favorite":true}),
            json!({"is_release":true}),
            json!({"release":true}),
            json!({"rating":5}),
            json!({"satisfaction":5}),
            json!({"tags":["new"]}),
            json!({"params":{"nested":"\u{0000}"}}),
        ] {
            request(&app, &access, &versions, Some(payload), S::BAD_REQUEST).await;
        }
        request(
            &app,
            &access,
            &versions,
            Some(json!({"parent_version_id":Uuid::new_v4()})),
            S::NOT_FOUND,
        )
        .await;
        let root = request(&app, &access, &versions, Some(json!({})), S::CREATED).await;
        assert_eq!(root["version_number"], 1);
        assert_eq!(root["params"], json!({}));
        assert_eq!(root["genes"], json!({}));
        let payload =
            json!({"parent_version_id":root["id"],"params":{"bpm":90},"genes":{"mood":["平静"]}});
        let v = request(&app, &access, &versions, Some(payload.clone()), S::CREATED).await;
        assert_eq!(v["version_number"], 2);
        assert_eq!(v["song_id"], s["id"]);
        assert_eq!(v["parent_version_id"], root["id"]);
        assert_eq!(v["genes"], payload["genes"]);
        assert_eq!(v["params"], payload["params"]);
        let version = format!("/api/versions/{}", v["id"].as_str().unwrap());
        assert_eq!(request(&app, &access, &version, None, S::OK).await, v);
        let paged = format!("{versions}?limit=1&offset=1");
        assert_eq!(
            request(&app, &access, &paged, None, S::OK).await,
            json!([v])
        );

        let tree = format!("{song}/version-tree");
        let favorite = format!("{version}/favorite");
        let milestone = format!("{version}/milestone");
        let rating = format!("{version}/rating");
        request(&app, "", &tree, None, S::UNAUTHORIZED).await;
        let nodes = request(&app, &access, &tree, None, S::OK).await;
        assert_eq!(nodes[0]["id"], root["id"]);
        assert_eq!(nodes[1]["parent_version_id"], root["id"]);
        assert_eq!(nodes[1]["created_at"], v["created_at"]);
        assert_eq!(nodes[1]["is_draft"], false);
        assert_eq!(nodes[1]["favorite"], false);
        assert_eq!(nodes[1]["milestone"], false);
        assert_eq!(nodes[1].get("rating"), Some(&Value::Null));
        assert!(nodes[1]["status"].is_null() && nodes[1]["mock"].is_null());
        assert!(nodes[1].get("params").is_none() && nodes[1].get("genes").is_none());
        let page = format!("{tree}?limit=1&offset=1");
        assert_eq!(
            request(&app, &access, &page, None, S::OK).await,
            json!([nodes[1]])
        );
        for (auth, body, status) in [
            ("", json!({"milestone":true}), S::UNAUTHORIZED),
            (second.as_str(), json!({"milestone":true}), S::NOT_FOUND),
            (access.as_str(), json!({"milestone":1}), S::BAD_REQUEST),
            (
                access.as_str(),
                json!({"milestone":true,"user_id":owner}),
                S::BAD_REQUEST,
            ),
        ] {
            request_with_method(&app, auth, "PUT", &milestone, Some(body), status).await;
        }
        for marked in [true, true, false] {
            request_with_method(
                &app,
                &access,
                "PUT",
                &milestone,
                Some(json!({"milestone":marked})),
                S::NO_CONTENT,
            )
            .await;
            let saved = request(&app, &access, &tree, None, S::OK).await;
            assert_eq!(saved[1]["milestone"], marked);
            assert_eq!(saved[0]["milestone"], false);
        }
        for (auth, body, status) in [
            ("", json!({"favorite":true}), S::UNAUTHORIZED),
            (second.as_str(), json!({"favorite":true}), S::NOT_FOUND),
            (access.as_str(), json!({"favorite":"true"}), S::BAD_REQUEST),
            (
                access.as_str(),
                json!({"favorite":true,"user_id":owner}),
                S::BAD_REQUEST,
            ),
            (access.as_str(), json!({}), S::BAD_REQUEST),
        ] {
            request_with_method(&app, auth, "PUT", &favorite, Some(body), status).await;
        }
        assert_eq!(request(&app, &access, &version, None, S::OK).await, v);
        for (auth, body, status) in [
            ("", json!({"rating":5}), S::UNAUTHORIZED),
            (second.as_str(), json!({"rating":5}), S::NOT_FOUND),
            (access.as_str(), json!({"rating":0}), S::BAD_REQUEST),
            (access.as_str(), json!({"rating":6}), S::BAD_REQUEST),
            (access.as_str(), json!({"rating":2.5}), S::BAD_REQUEST),
            (access.as_str(), json!({"rating":"4"}), S::BAD_REQUEST),
            (
                access.as_str(),
                json!({"rating":4,"favorite":true}),
                S::BAD_REQUEST,
            ),
            (access.as_str(), json!([5]), S::BAD_REQUEST),
            (access.as_str(), json!({}), S::BAD_REQUEST),
        ] {
            request_with_method(&app, auth, "PUT", &rating, Some(body), status).await;
        }
        assert_eq!(request(&app, &access, &version, None, S::OK).await, v);
        // Interleave writes and retries. Each endpoint changes only its own field.
        for (path, body, score, starred) in [
            (&favorite, json!({"favorite":true}), None, true),
            (&favorite, json!({"favorite":true}), None, true),
            (&rating, json!({"rating":1}), Some(1), true),
            (&rating, json!({"rating":5}), Some(5), true),
            (&rating, json!({"rating":5}), Some(5), true),
            (&favorite, json!({"favorite":false}), Some(5), false),
            (&rating, json!({"rating":null}), None, false),
            (&rating, json!({"rating":null}), None, false),
        ] {
            request_with_method(&app, &access, "PUT", path, Some(body), S::NO_CONTENT).await;
            let list = request(&app, &access, &tree, None, S::OK).await;
            assert_eq!(list[0], nodes[0]);
            assert_eq!(list[1]["favorite"], starred);
            assert_eq!(list[1]["rating"], json!(score));
            let detail = request(&app, &access, &version, None, S::OK).await;
            assert_eq!(detail["satisfaction"], json!(score));
            assert_eq!(detail["favorite"], starred);
        }
        assert_eq!(request(&app, &access, &version, None, S::OK).await, v);
        for path in [&project, &songs, &song, &versions, &version, &tree] {
            request(&app, &second, path, None, S::NOT_FOUND).await;
        }
        request(
            &app,
            &second,
            &songs,
            Some(json!({"title":"跨用户"})),
            S::NOT_FOUND,
        )
        .await;
        request(&app, &second, &versions, Some(json!({})), S::NOT_FOUND).await;
    })
    .await;
}

#[tokio::test]
async fn project_templates_and_clones_preserve_version_trees_without_jobs_or_credits() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let admin = user(&db).await;
        sqlx::query("UPDATE users SET is_admin = true WHERE id = $1")
            .bind(admin)
            .execute(&db)
            .await
            .unwrap();
        let repo = Workspace::new(db.clone(), owner);
        let admin_repo = Workspace::new(db.clone(), admin);
        admin_repo
            .admin_top_up(owner, 20, "template-fixture")
            .await
            .unwrap();
        let project = repo
            .create_project("Source project", "Original description")
            .await
            .unwrap();
        let song = repo
            .create_song(project.id, "Synthetic song")
            .await
            .unwrap();
        let root = repo
            .create_version(
                song.id,
                &NewVersion {
                    parent_version_id: None,
                    change_summary: "Root".into(),
                    params: json!({"tempo":90}),
                    genes: json!({"mood":"calm"}),
                },
            )
            .await
            .unwrap();
        repo.create_lyrics(
            root.id,
            &json!([{"kind":"verse","text":"Root line"}]),
            &["fixture".into()],
        )
        .await
        .unwrap();
        let child = repo
            .create_version(
                song.id,
                &NewVersion {
                    parent_version_id: Some(root.id),
                    change_summary: "Child".into(),
                    params: json!({"tempo":100}),
                    genes: json!({"mood":"bright"}),
                },
            )
            .await
            .unwrap();
        repo.create_lyrics(
            child.id,
            &json!([{"kind":"chorus","text":"Child hook"}]),
            &[],
        )
        .await
        .unwrap();
        repo.set_version_favorite(child.id, true).await.unwrap();
        repo.set_version_milestone(child.id, true).await.unwrap();
        repo.set_version_tags(child.id, &["hook".into()])
            .await
            .unwrap();
        repo.set_version_release(child.id, true).await.unwrap();
        let job = repo
            .create_job(Some(song.id), "music", &json!({"fixture":true}))
            .await
            .unwrap();
        assert_eq!(job.song_id, Some(song.id));
        let jobs_before: i64 = sqlx::query_scalar("SELECT count(*) FROM generation_jobs")
            .fetch_one(&db)
            .await
            .unwrap();
        let ledger_before = repo
            .credit_ledger(Page::new(100, 0).unwrap())
            .await
            .unwrap()
            .len();

        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let other_access = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let source = format!("/api/projects/{}", project.id);
        let template = request(
            &app,
            &access,
            &format!("{source}/template"),
            Some(json!({"name":"Reusable tree"})),
            S::CREATED,
        )
        .await;
        assert_eq!(template["song_count"], 1);
        assert_eq!(template["version_count"], 2);
        request(
            &app,
            &other_access,
            &format!("{source}/template"),
            Some(json!({"name":"No access"})),
            S::NOT_FOUND,
        )
        .await;
        let templates = request(&app, &access, "/api/project-templates", None, S::OK).await;
        assert_eq!(templates.as_array().unwrap().len(), 1);
        let path = format!(
            "/api/project-templates/{}",
            template["id"].as_str().unwrap()
        );
        let detail = request(&app, &access, &path, None, S::OK).await;
        assert_eq!(detail["template"], template);
        assert_eq!(
            detail["songs"][0]["versions"],
            json!([
                {"version_number":1,"sections":["verse"]},
                {"version_number":2,"sections":["chorus"]}
            ])
        );

        let from_template = request(
            &app,
            &access,
            &format!(
                "/api/project-templates/{}/projects",
                template["id"].as_str().unwrap()
            ),
            Some(json!({"name":"From template","description":"Synthetic copy"})),
            S::CREATED,
        )
        .await;
        let clone = request(
            &app,
            &access,
            &format!("{source}/clone"),
            Some(json!({"name":"Direct clone","description":"Synthetic clone"})),
            S::CREATED,
        )
        .await;
        for copied in [from_template, clone] {
            let songs = repo
                .songs(
                    copied["id"].as_str().unwrap().parse().unwrap(),
                    Page::new(100, 0).unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(songs.len(), 1);
            let versions = repo
                .versions(songs[0].id, Page::new(100, 0).unwrap())
                .await
                .unwrap();
            assert_eq!(versions.len(), 2);
            assert_eq!(versions[1].parent_version_id, Some(versions[0].id));
            assert_eq!(versions[1].generation_job_id, None);
            assert!(versions[1].milestone);
            assert!(!versions[0].milestone);
            assert_eq!(
                repo.lyrics(versions[0].id).await.unwrap().sections,
                json!([{"kind":"verse","text":"Root line"}])
            );
        }
        let jobs_after: i64 = sqlx::query_scalar("SELECT count(*) FROM generation_jobs")
            .fetch_one(&db)
            .await
            .unwrap();
        let ledger_after = repo
            .credit_ledger(Page::new(100, 0).unwrap())
            .await
            .unwrap()
            .len();
        assert_eq!(jobs_after, jobs_before);
        assert_eq!(ledger_after, ledger_before);
    })
    .await;
}

#[tokio::test]
async fn project_template_management_is_private_and_preserves_snapshots() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let project = repo
            .create_project("Synthetic", "Empty snapshot")
            .await
            .unwrap();
        let first = repo
            .save_project_template(project.id, "First")
            .await
            .unwrap();
        let second = repo
            .save_project_template(project.id, "Second")
            .await
            .unwrap();
        let foreign = Workspace::new(db.clone(), other);
        let other_project = foreign.create_project("Unrelated", "").await.unwrap();
        foreign
            .save_project_template(other_project.id, "First")
            .await
            .unwrap();
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let outsider = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("/api/project-templates/{}", first.id);
        for (method, data) in [
            ("GET", None),
            ("PATCH", Some(json!({"name":"First"}))),
            ("DELETE", None),
        ] {
            request_with_method(&app, &outsider, method, &path, data, S::NOT_FOUND).await;
        }
        request(
            &app,
            &access,
            &format!("/api/projects/{}/template", project.id),
            Some(json!({"name":" FIRST "})),
            S::CONFLICT,
        )
        .await;
        for (value, status) in [
            (" ", S::BAD_REQUEST),
            (" second ", S::CONFLICT),
            (" New ", S::OK),
        ] {
            request_with_method(
                &app,
                &access,
                "PATCH",
                &path,
                Some(json!({"name":value})),
                status,
            )
            .await;
        }
        let detail = request(&app, &access, &path, None, S::OK).await;
        assert_eq!(detail["template"]["name"], "New");
        assert_eq!(detail["songs"], json!([]));
        request_with_method(&app, &access, "DELETE", &path, None, S::NO_CONTENT).await;
        request(&app, &access, &path, None, S::NOT_FOUND).await;
        let list = request(&app, &access, "/api/project-templates", None, S::OK).await;
        assert_eq!(list, json!([second]));
        assert_eq!(repo.project(project.id).await.unwrap().name, "Synthetic");
    })
    .await;
}

async fn preview_pair(db: &sqlx::PgPool, owner: Uuid) -> (Uuid, Uuid, Uuid) {
    let repo = quya_server::repository::Workspace::new(db.clone(), owner);
    let project = repo.create_project("Synthetic", "").await.unwrap();
    let song = repo.create_song(project.id, "Test song").await.unwrap();
    let ids = [Uuid::new_v4(), Uuid::new_v4()];
    for (index, id) in ids.iter().enumerate() {
        sqlx::query(
            "WITH job AS (
                INSERT INTO generation_jobs (user_id, song_id, kind, status)
                VALUES ($1, $2, 'music', 'succeeded') RETURNING id
             )
             INSERT INTO song_versions (id, song_id, version_number, generation_job_id, audio_url)
             SELECT $3, $2, $4, id, '/synthetic.wav' FROM job",
        )
        .bind(owner)
        .bind(song.id)
        .bind(*id)
        .bind(index as i32 + 1)
        .execute(db)
        .await
        .unwrap();
    }
    (song.id, ids[0], ids[1])
}

#[tokio::test]
async fn version_batch_rechecks_leaves_and_scopes_mixed_results_to_one_owned_song() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let (song, parent, leaf) = preview_pair(&db, owner).await;
        let (_, sibling, _) = preview_pair(&db, owner).await;
        let (_, foreign, _) = preview_pair(&db, other).await;
        let repo = Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let outsider = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("/api/songs/{song}/versions/batch");
        let payload = |action: &str| {
            Some(json!({
                "action":action, "version_ids":[leaf, parent, sibling, foreign]
            }))
        };
        request(&app, &outsider, &path, payload("delete"), S::NOT_FOUND).await;
        for ids in [vec![], vec![parent, parent]] {
            request(
                &app,
                &access,
                &path,
                Some(json!({"action":"delete","version_ids":ids})),
                S::BAD_REQUEST,
            )
            .await;
        }
        for (action, favorite) in [("favorite", true), ("unfavorite", false)] {
            let result = request(&app, &access, &path, payload(action), S::OK).await;
            assert_eq!(result[0]["version_id"], json!(leaf));
            assert_eq!(
                result[0]["status"],
                if favorite { "favorited" } else { "unfavorited" }
            );
            assert_eq!(result[2]["status"], "unavailable");
            assert_eq!(result[3]["status"], "unavailable");
            assert_eq!(repo.version(parent).await.unwrap().favorite, favorite);
            assert_eq!(repo.version(leaf).await.unwrap().favorite, favorite);
            assert!(!repo.version(sibling).await.unwrap().favorite);
        }
        let preview = request(&app, &access, &path, payload("preview_delete"), S::OK).await;
        assert_eq!(preview[1]["status"], "ready");
        // The confirmed parent just acquired a child. Listing the child first
        // must not turn its parent into a deletion candidate in this batch.
        sqlx::query("UPDATE song_versions SET parent_version_id = $1 WHERE id = $2")
            .bind(parent)
            .bind(leaf)
            .execute(&db)
            .await
            .unwrap();
        let result = request(&app, &access, &path, payload("delete"), S::OK).await;
        assert_eq!(
            result,
            json!([
                {"version_id":leaf,"status":"deleted"},
                {"version_id":parent,"status":"has_children"},
                {"version_id":sibling,"status":"unavailable"},
                {"version_id":foreign,"status":"unavailable"}
            ])
        );
        assert!(matches!(
            repo.version(leaf).await,
            Err(sqlx::Error::RowNotFound)
        ));
        assert!(repo.version(parent).await.is_ok());
        assert!(repo.version(sibling).await.is_ok());
        assert!(Workspace::new(db, other).version(foreign).await.is_ok());
    })
    .await;
}

#[tokio::test]
async fn version_search_and_tags_are_private_and_use_saved_text() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let (song, a, b) = preview_pair(&db, owner).await;
        let (other_song, c, _) = preview_pair(&db, owner).await;
        let repo = quya_server::repository::Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let base = format!("/api/songs/{song}");
        let tree = format!("{base}/version-tree");
        let search = format!("{base}/version-search");
        let detail = format!("/api/versions/{a}");
        let tags = format!("{detail}/tags");
        let manual = request(
            &app,
            &access,
            &format!("{base}/versions"),
            Some(json!({"change_summary":"Harbor Mix", "params":{"note":"hidden"}})),
            S::CREATED,
        )
        .await;
        assert_eq!(manual["tags"], json!([]));
        for id in [a, c] {
            repo.create_lyrics(
                id,
                &json!([
                    {"text":"first","annotation":"hidden"},
                    {"text":"Under the MOON 100%_ 星光"},
                    {"text":123}
                ]),
                &["hidden".into()],
            )
            .await
            .unwrap();
        }
        for (auth, status) in [("", S::UNAUTHORIZED), (second.as_str(), S::NOT_FOUND)] {
            request(&app, auth, &search, Some(json!({"query":"moon"})), status).await;
            request_with_method(
                &app,
                auth,
                "PUT",
                &tags,
                Some(json!({"tags":["private"]})),
                status,
            )
            .await;
        }
        for body in [
            json!({}),
            json!({"tags": null}),
            json!({"tags":[" "]}),
            json!({"tags":["\u{feff} \u{feff}"]}),
            json!({"tags":["\u{85}night"]}),
            json!({"tags":[1]}),
            json!({"tags":["a，b"]}),
            json!({"tags":["a\nb"]}),
            json!({"tags":["長".repeat(33)]}),
            json!({"tags":vec!["x"; 13]}),
            json!({"tags":[],"user_id":owner}),
        ] {
            request_with_method(&app, &access, "PUT", &tags, Some(body), S::BAD_REQUEST).await;
        }
        for body in [
            json!({}),
            json!({"query":"  "}),
            json!({"query":"x".repeat(201)}),
            json!({"query":"x","song_id":other_song}),
        ] {
            request(&app, &access, &search, Some(body), S::BAD_REQUEST).await;
        }
        for labels in [
            json!([" night ", "夜", "night"]),
            json!(["\u{feff} night", "夜 \u{feff}", "night"]),
            json!(["night", "夜"]),
        ] {
            request_with_method(
                &app,
                &access,
                "PUT",
                &tags,
                Some(json!({"tags":labels})),
                S::NO_CONTENT,
            )
            .await;
            let nodes = request(&app, &access, &tree, None, S::OK).await;
            assert_eq!(nodes[0]["tags"], json!(["night", "夜"]));
            assert_eq!(nodes[1]["tags"], json!([]));
            assert_eq!(nodes[2]["change_summary"], "Harbor Mix");
            assert!(nodes[0].get("sections").is_none());
            assert_eq!(
                request(&app, &access, &detail, None, S::OK).await["tags"],
                nodes[0]["tags"]
            );
        }
        for (query, expected) in [
            ("  moon  ", json!([a])),
            ("星光", json!([a])),
            ("100%_", json!([a])),
            ("v2", json!([b])),
            ("harbor", json!([manual["id"]])),
            ("V", json!([a, b, manual["id"]])),
            ("hidden", json!([])),
            ("123", json!([])),
            ("%_x", json!([])),
            ("night", json!([])),
        ] {
            assert_eq!(
                request(&app, &access, &search, Some(json!({"query":query})), S::OK).await,
                expected
            );
        }
        request_with_method(
            &app,
            &access,
            "PUT",
            &tags,
            Some(json!({"tags":[]})),
            S::NO_CONTENT,
        )
        .await;
        assert_eq!(
            request(&app, &access, &tree, None, S::OK).await[0]["tags"],
            json!([])
        );
    })
    .await;
}

#[tokio::test]
async fn release_is_unique_per_song_idempotent_and_private() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let (song, a, b) = preview_pair(&db, owner).await;
        let (_, c, _) = preview_pair(&db, owner).await;
        let (_, x, _) = preview_pair(&db, other).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let tree = format!("/api/songs/{song}/version-tree");
        let versions = format!("/api/songs/{song}/versions");
        let path = |id: Uuid| format!("/api/versions/{id}/release");
        let manual = request(&app, &access, &versions, Some(json!({})), S::CREATED).await;
        assert_eq!(manual["is_release"], false);
        let m: Uuid = serde_json::from_value(manual["id"].clone()).unwrap();
        for body in [
            json!({}),
            json!([true]),
            json!({"release":null}),
            json!({"release":1}),
            json!({"release":"true"}),
            json!({"release":true,"user_id":owner}),
        ] {
            request_with_method(&app, &access, "PUT", &path(a), Some(body), S::BAD_REQUEST).await;
        }
        for (auth, id, release, status) in [
            ("", a, true, S::UNAUTHORIZED),
            (access.as_str(), Uuid::new_v4(), true, S::NOT_FOUND),
            (second.as_str(), a, true, S::NOT_FOUND),
            (access.as_str(), c, true, S::NO_CONTENT),
            (second.as_str(), x, true, S::NO_CONTENT),
            (access.as_str(), x, false, S::NOT_FOUND),
        ] {
            request_with_method(
                &app,
                auth,
                "PUT",
                &path(id),
                Some(json!({"release":release})),
                status,
            )
            .await;
        }
        request(&app, &second, &tree, None, S::NOT_FOUND).await;
        for (id, release, expected) in [
            (b, false, None),
            (a, true, Some(a)),
            (a, true, Some(a)),
            (b, true, Some(b)),
            (a, false, Some(b)),
            (m, true, Some(m)),
            (m, false, None),
            (m, false, None),
        ] {
            request_with_method(
                &app,
                &access,
                "PUT",
                &path(id),
                Some(json!({"release":release})),
                S::NO_CONTENT,
            )
            .await;
            for url in [&tree, &versions] {
                let list = request(&app, &access, url, None, S::OK).await;
                assert_eq!(list.as_array().unwrap().len(), 3);
                for (index, version) in [a, b, m].into_iter().enumerate() {
                    assert_eq!(list[index]["id"], json!(version));
                    assert_eq!(list[index]["is_release"], expected == Some(version));
                }
            }
        }
        for (auth, id) in [(&access, c), (&second, x)] {
            let detail = request(&app, auth, &format!("/api/versions/{id}"), None, S::OK).await;
            assert_eq!(detail["is_release"], true);
        }

        // The database must protect the invariant even outside the API.
        let err = sqlx::query("UPDATE song_versions SET is_release = TRUE WHERE song_id = $1")
            .bind(song)
            .execute(&db)
            .await
            .unwrap_err();
        assert_eq!(
            err.as_database_error().unwrap().code().as_deref(),
            Some("23505")
        );
    })
    .await;
}

#[tokio::test]
async fn lyric_pair_is_read_only_and_scoped_to_one_owned_song() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let (_, a, b) = preview_pair(&db, owner).await;
        let (_, c, _) = preview_pair(&db, owner).await;
        let (_, foreign, _) = preview_pair(&db, other).await;
        let repo = quya_server::repository::Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = |x: Uuid, y: Uuid| format!("/api/versions/{x}/lyrics-diff/{y}");
        let url = path(a, b);
        request(&app, "", &url, None, S::UNAUTHORIZED).await;
        request(&app, &second, &url, None, S::NOT_FOUND).await;
        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            request_with_method(&app, &access, method, &url, None, S::METHOD_NOT_ALLOWED).await;
        }
        for outside in [c, foreign, Uuid::new_v4()] {
            request(&app, &access, &path(a, outside), None, S::NOT_FOUND).await;
            request(&app, &access, &path(outside, b), None, S::NOT_FOUND).await;
        }
        request(
            &app,
            &access,
            &format!("/api/versions/{a}/lyrics-diff/bad"),
            None,
            S::BAD_REQUEST,
        )
        .await;
        assert_eq!(
            request(&app, &access, &url, None, S::OK).await,
            json!({"a": [], "b": []})
        );
        let sections = json!([
            {"kind":"verse", "text":"one\r\n二", "annotation":"omit"},
            {"kind":"bridge", "text":"<tag> & 三"},
            {"kind":"chorus", "text":"four"}
        ]);
        repo.create_lyrics(a, &sections, &["omit".to_owned()])
            .await
            .unwrap();
        let text = json!(["one\r\n二", "<tag> & 三", "four"]);
        assert_eq!(
            request(&app, &access, &url, None, S::OK).await,
            json!({"a": text, "b": []})
        );
        repo.create_lyrics(b, &json!([{"kind":"intro","text":"new"}]), &[])
            .await
            .unwrap();
        assert_eq!(
            request(&app, &access, &path(b, a), None, S::OK).await,
            json!({"a": ["new"], "b": text})
        );
        assert_eq!(repo.lyrics(a).await.unwrap().sections, sections);
        let compare = |x: Uuid, y: Uuid| format!("/api/versions/{x}/compare/{y}");
        request(&app, "", &compare(a, b), None, S::UNAUTHORIZED).await;
        request(&app, &second, &compare(a, b), None, S::NOT_FOUND).await;
        for outside in [foreign, Uuid::new_v4()] {
            request(&app, &access, &compare(a, outside), None, S::NOT_FOUND).await;
            request(&app, &access, &compare(outside, b), None, S::NOT_FOUND).await;
        }
        let same = request(&app, &access, &compare(a, a), None, S::BAD_REQUEST).await;
        assert_eq!(same["error"]["code"], "same_version");
        let cross = request(&app, &access, &compare(c, b), None, S::CONFLICT).await;
        assert_eq!(cross["error"]["code"], "different_songs");
        let result = request(&app, &access, &compare(b, a), None, S::OK).await;
        assert_eq!(result["a"]["id"], json!(b));
        assert_eq!(result["a"]["lyrics"], json!(["new"]));
        assert_eq!(result["b"]["lyrics"], text);
        assert_eq!(
            result["b"]["cost_credits"],
            repo.version(a).await.unwrap().cost_credits
        );
    })
    .await;
}

#[tokio::test]
async fn release_sheet_uses_only_the_owned_release_snapshot() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let (song, a, b) = preview_pair(&db, owner).await;
        let (another_song, c, _) = preview_pair(&db, owner).await;
        let repo = quya_server::repository::Workspace::new(db.clone(), owner);
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("/api/songs/{song}/release-sheet");
        repo.set_version_release(c, true).await.unwrap();
        request(&app, &access, &path, None, S::NOT_FOUND).await;
        let lyrics = json!([
            {"kind":"verse", "text":"Line one\nLine two"},
            {"kind":"chorus", "text":"The hook"},
            {"kind":"outro", "text":"End"}
        ]);
        repo.create_lyrics(a, &json!([{"kind":"verse","text":"Other version"}]), &[])
            .await
            .unwrap();
        let mut snapshot = lyrics.clone();
        snapshot[0]["annotation"] = json!("omit");
        snapshot
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":"verse"}));
        repo.create_lyrics(b, &snapshot, &[]).await.unwrap();
        sqlx::query("UPDATE song_versions SET genes = $2, params = $3 WHERE id = $1")
            .bind(b)
            .bind(json!({"genre":"pop","extra":"omit"}))
            .bind(json!({"direction":{"genre":"folk","mood":"bright"},"other":"omit"}))
            .execute(&db)
            .await
            .unwrap();
        repo.set_version_rating(b, Some(4)).await.unwrap();
        repo.record_blind_result(Uuid::new_v4(), b, a)
            .await
            .unwrap();
        repo.set_version_release(b, true).await.unwrap();
        request(&app, "", &path, None, S::UNAUTHORIZED).await;
        request(&app, &second, &path, None, S::NOT_FOUND).await;
        request(
            &app,
            &access,
            "/api/songs/invalid/release-sheet",
            None,
            S::BAD_REQUEST,
        )
        .await;
        let sheet = request(&app, &access, &path, None, S::OK).await;
        assert_eq!(
            sheet,
            json!({
                "song_title":"Test song", "version_id":b, "version_number":2, "is_release":true,
                "sections":lyrics, "genes":{"genre":"pop","mood":"bright"},
                "rating":4, "blind_wins":1, "blind_total":1
            })
        );
        let manual = request(
            &app,
            &access,
            &format!("/api/songs/{song}/versions"),
            Some(json!({})),
            S::CREATED,
        )
        .await;
        let id = serde_json::from_value(manual["id"].clone()).unwrap();
        repo.set_version_release(id, true).await.unwrap();
        let empty = request(&app, &access, &path, None, S::OK).await;
        assert_eq!(
            empty,
            json!({
                "song_title":"Test song", "version_id":id, "version_number":3, "is_release":true,
                "sections":[], "genes":{}, "rating":null, "blind_wins":0, "blind_total":0
            })
        );
        repo.set_version_release(id, false).await.unwrap();
        request(&app, &access, &path, None, S::NOT_FOUND).await;
        request(
            &app,
            &access,
            &format!("/api/songs/{another_song}/release-sheet"),
            None,
            S::OK,
        )
        .await;
    })
    .await;
}

#[tokio::test]
async fn blind_results_are_idempotent_and_private() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let (song, a, b) = preview_pair(&db, owner).await;
        let (_, c, _) = preview_pair(&db, owner).await;
        let (_, x, y) = preview_pair(&db, other).await;
        let state = AppState::new(db, Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let second = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let history = "/api/blind-results";
        let tree = format!("/api/songs/{song}/version-tree");
        let round = Uuid::new_v4();
        let path = format!("{history}/{round}");
        let pick = json!({"winner_id": b, "loser_id": a});
        let reverse = json!({"winner_id": a, "loser_id": b});
        let manual = request(
            &app,
            &access,
            &format!("/api/songs/{song}/versions"),
            Some(json!({})),
            S::CREATED,
        )
        .await;
        request(&app, "", history, None, S::UNAUTHORIZED).await;
        request_with_method(&app, "", "DELETE", history, None, S::UNAUTHORIZED).await;
        for (auth, body, status) in [
            ("", pick.clone(), S::UNAUTHORIZED),
            (second.as_str(), pick.clone(), S::NOT_FOUND),
            (
                access.as_str(),
                json!({"winner_id": a, "loser_id": a}),
                S::BAD_REQUEST,
            ),
            (
                access.as_str(),
                json!({"winner_id": a, "loser_id": b, "user_id": other}),
                S::BAD_REQUEST,
            ),
            (
                access.as_str(),
                json!({"winner_id": a, "loser_id": x}),
                S::NOT_FOUND,
            ),
            (
                access.as_str(),
                json!({"winner_id": c, "loser_id": b}),
                S::NOT_FOUND,
            ),
            (
                access.as_str(),
                json!({"winner_id": a, "loser_id": manual["id"]}),
                S::NOT_FOUND,
            ),
        ] {
            request_with_method(&app, auth, "PUT", &path, Some(body), status).await;
        }
        assert_eq!(
            request(&app, &access, history, None, S::OK).await,
            json!([])
        );
        for _ in 0..2 {
            let scores =
                request_with_method(&app, &access, "PUT", &path, Some(pick.clone()), S::OK).await;
            let scores = scores.as_array().unwrap();
            assert_eq!(scores.len(), 2);
            assert!(scores.contains(&json!({"version_id":b, "blind_wins":1, "blind_total":1})));
            assert!(scores.contains(&json!({"version_id":a, "blind_wins":0, "blind_total":1})));
        }
        request_with_method(
            &app,
            &access,
            "PUT",
            &path,
            Some(reverse.clone()),
            S::NOT_FOUND,
        )
        .await;
        let rows = request(&app, &access, history, None, S::OK).await;
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["round_id"], json!(round));
        assert_eq!(rows[0]["song_title"], "Test song");
        assert_eq!(rows[0]["winner_number"], 2);
        assert_eq!(rows[0]["loser_number"], 1);
        assert!(rows[0]["played_at"].is_string());
        assert_eq!(
            request(&app, &second, history, None, S::OK).await,
            json!([])
        );
        request_with_method(
            &app,
            &second,
            "PUT",
            &path,
            Some(json!({"winner_id":x,"loser_id":y})),
            S::OK,
        )
        .await;
        for _ in 0..20 {
            let next = format!("{history}/{}", Uuid::new_v4());
            request_with_method(&app, &access, "PUT", &next, Some(reverse.clone()), S::OK).await;
        }
        let recent = request(&app, &access, history, None, S::OK).await;
        assert_eq!(recent.as_array().unwrap().len(), 20);
        assert!(
            recent
                .as_array()
                .unwrap()
                .iter()
                .all(|item| item["winner_number"] == 1)
        );
        let nodes = request(&app, &access, &tree, None, S::OK).await;
        assert_eq!(nodes[0]["blind_wins"], 20);
        assert_eq!(nodes[1]["blind_wins"], 1);
        assert_eq!(nodes[0]["blind_total"], 21);
        assert_eq!(nodes[1]["blind_total"], 21);
        assert_eq!(nodes[2]["blind_total"], 0);
        assert_eq!(nodes[0]["favorite"], false);
        assert!(nodes[0]["rating"].is_null());
        for _ in 0..2 {
            request_with_method(&app, &access, "DELETE", history, None, S::NO_CONTENT).await;
        }
        assert_eq!(
            request(&app, &access, history, None, S::OK).await,
            json!([])
        );
        let reset = request(&app, &access, &tree, None, S::OK).await;
        assert_eq!(reset[0]["blind_wins"], 0);
        assert_eq!(reset[1]["blind_total"], 0);
        let untouched = request(&app, &second, history, None, S::OK).await;
        assert_eq!(untouched[0]["winner_id"], json!(x));
    })
    .await;
}

#[tokio::test]
async fn project_export_requires_a_session_and_documents_binary_output() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let endpoint = &doc["paths"]["/api/projects/{project_id}/export"]["get"];
    assert_eq!(endpoint["security"], json!([{"bearerAuth": []}]));
    assert!(endpoint["responses"]["200"]["content"]["application/x-tar"].is_object());
    for status in ["400", "401", "404", "500"] {
        assert!(endpoint["responses"][status].is_object());
    }
    let app = app_with_state(AppState::unconfigured());
    let path = format!("/api/projects/{}/export", Uuid::nil());
    request(&app, "", &path, None, StatusCode::UNAUTHORIZED).await;
}

#[tokio::test]
async fn project_backup_requires_a_session_and_documents_binary_output() {
    let doc = serde_json::to_value(ApiDoc::openapi()).unwrap();
    let endpoint = &doc["paths"]["/api/projects/{project_id}/backup"]["get"];
    assert_eq!(endpoint["security"], json!([{"bearerAuth": []}]));
    assert!(endpoint["responses"]["200"]["content"]["application/x-tar"].is_object());
    for status in ["400", "401", "404", "500"] {
        assert!(endpoint["responses"][status].is_object());
    }
    let app = app_with_state(AppState::unconfigured());
    let path = format!("/api/projects/{}/backup", Uuid::nil());
    request(&app, "", &path, None, StatusCode::UNAUTHORIZED).await;
}

#[tokio::test]
async fn project_archive_is_private_read_only_and_excludes_trashed_projects() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let project = repo.create_project("Synthetic", "Fixture").await.unwrap();
        let song = repo.create_song(project.id, "Tide").await.unwrap();
        let version = repo
            .create_version(
                song.id,
                &NewVersion {
                    parent_version_id: None,
                    change_summary: "One".into(),
                    params: json!({}),
                    genes: json!({}),
                },
            )
            .await
            .unwrap();
        repo.create_lyrics(
            version.id,
            &json!([{"kind":"verse","text":"Synthetic tide"}]),
            &[],
        )
        .await
        .unwrap();
        repo.create_job(
            Some(song.id),
            "music",
            &json!({"test_field":"unlisted-data"}),
        )
        .await
        .unwrap();
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("/api/projects/{}/export", project.id);
        request(&app, &b, &path, None, StatusCode::NOT_FOUND).await;
        let before = repo.project_stats(project.id).await.unwrap();
        let req = Request::builder()
            .uri(&path)
            .header(AUTHORIZATION, format!("Bearer {a}"))
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "private, no-store");
        assert_eq!(response.headers()[CONTENT_TYPE], "application/x-tar");
        assert_eq!(
            response.headers()["content-disposition"],
            format!("attachment; filename=\"quya-project-{}.tar\"", project.id)
        );
        let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        let body = String::from_utf8_lossy(&bytes);
        assert!(body.contains("Synthetic tide") && body.contains("generations.json"));
        assert!(!body.contains("unlisted-data"));
        assert_eq!(
            json!(before),
            json!(repo.project_stats(project.id).await.unwrap())
        );
        sqlx::query("UPDATE projects SET deleted_at=now() WHERE id=$1")
            .bind(project.id)
            .execute(&db)
            .await
            .unwrap();
        request(&app, &a, &path, None, StatusCode::NOT_FOUND).await;
    })
    .await;
}

#[tokio::test]
async fn discussion_requires_a_session_before_read_or_change() {
    let app = app_with_state(AppState::unconfigured());
    let path = format!("/api/versions/{}/discussion", Uuid::nil());
    for input in [None, Some(json!({}))] {
        request(&app, "", &path, input, StatusCode::UNAUTHORIZED).await;
    }
}

#[tokio::test]
async fn private_version_threads_survive_reload_and_match_catalog_counts() {
    use StatusCode as S;
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let repo = Workspace::new(db.clone(), owner);
        let project = repo.create_project("Synthetic", "").await.unwrap();
        let song = repo.create_song(project.id, "Mock").await.unwrap();
        let version = repo.create_version(song.id, &serde_json::from_value(json!({})).unwrap()).await.unwrap();
        sqlx::query("INSERT INTO lyrics (version_id, sections) VALUES ($1, $2)")
            .bind(version.id)
            .bind(json!([{"kind":"verse","text":"Alpha\n\nBeta","annotation":"omit"}]))
            .execute(&db).await.unwrap();
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let access = issue_token(&state, owner, "access", 60).unwrap();
        let foreign = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = format!("/api/versions/{}/discussion", version.id);
        let post = json!({"revision":0,"change":{"kind":"add","body":"Note","line":{
            "section":1,"line":3,"lyric_revision":1}}});
        for input in [None, Some(post.clone())] {
            request(&app, &foreign, &path, input, S::NOT_FOUND).await;
        }
        let saved = request(&app, &access, &path, Some(post.clone()), S::OK).await;
        assert_eq!(saved["sections"], json!(["Alpha\n\nBeta"]));
        assert_eq!(saved["threads"][0]["anchor"]["quote"], "Beta");
        assert_eq!(request(&app, &access, &path, None, S::OK).await, saved);
        request(&app, &access, &path, Some(post), S::CONFLICT).await;
        let id = &saved["threads"][0]["comment"]["id"];
        let reply = json!({"revision":1,"change":{"kind":"reply","thread_id":id,"body":"Reply"}});
        request(&app, &access, &path, Some(reply), S::OK).await;
        let page = || Page::new(10, 0).unwrap();
        for (revision, resolved, count) in [(2, true, 0), (3, false, 1)] {
            let resolve = json!({"revision":revision,"change":{"kind":"resolve","thread_id":id,"resolved":resolved}});
            request(&app, &access, &path, Some(resolve), S::OK).await;
            assert_eq!(repo.projects(page()).await.unwrap()[0].unresolved_count, count);
            assert_eq!(repo.versions(song.id, page()).await.unwrap()[0].unresolved_count, count as i32);
            assert_eq!(repo.version_tree(song.id, page()).await.unwrap()[0].unresolved_count, count as i32);
        }
        sqlx::query("UPDATE projects SET deleted_at=now() WHERE id=$1").bind(project.id).execute(&db).await.unwrap();
        let delete = json!({"revision":4,"change":{"kind":"delete","id":id}});
        for input in [None, Some(delete.clone())] {
            request(&app, &access, &path, input, S::NOT_FOUND).await;
        }
        sqlx::query("UPDATE projects SET deleted_at=NULL WHERE id=$1").bind(project.id).execute(&db).await.unwrap();
        let result = request(&app, &access, &path, Some(delete), S::OK).await;
        assert_eq!(result["threads"], json!([]));
        assert_eq!(repo.project(project.id).await.unwrap().unresolved_count, 0);
    }).await;
}
