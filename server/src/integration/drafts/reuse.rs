use super::*;

fn new_path() -> String {
    format!("{LIST}/{}", Uuid::new_v4())
}

fn version_path(version: &Value) -> String {
    format!("/api/versions/{}", version["version_id"].as_str().unwrap())
}

fn reuse_start(base: &Value, source: &Value) -> Value {
    json!({
        "revision":0,
        "start":{
            "session_id":base["session_id"], "direction":base["direction"],
            "project_id":base["project_id"], "song_id":base["song_id"],
            "reuse":{"base_draft_id":base["id"],"genes":null,
                "chorus":{"source":source["source"],"revision":source["revision"],"section_index":1}}
        },
        "sections":[base["sections"][1]]
    })
}

#[tokio::test]
async fn separate_sources_are_snapshotted_and_replay_survives_source_edits() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let auth = issue_token(&state, owner, "access", 60).unwrap();
        let app = app_with_state(state);
        let mut original = start(&app, &auth).await;
        original["sections"].as_array_mut().unwrap().extend([
            json!({"kind":"pre_chorus","text":"Not a chorus"}),
            json!({"kind":"chorus","text":"  Second\n\n虚拟段落  "}),
        ]);
        let base_path = new_path();
        let base = save(&app, &auth, &base_path, &original, S::OK).await;
        assert!(base["reuse"].is_null());
        let source_path = format!("{}/reuse", version_path(&base));
        let source = request(&app, &auth, &source_path, None, S::OK).await;
        assert_eq!(source["genes"]["genre"], base["direction"]["genre"]);
        assert_eq!(source["genes"]["instruments"], base["direction"]["instruments"]);
        assert_eq!(source["choruses"], json!([
            {"section_index":1, "text":"🎶"}, {"section_index":3,"text":"  Second\n\n虚拟段落  "}
        ]));
        // A pre-S12 version can still be reused through its original direction.
        sqlx::query("UPDATE song_versions SET genes = '{}' WHERE id = $1")
            .bind(serde_json::from_value::<Uuid>(base["version_id"].clone()).unwrap())
            .execute(&db).await.unwrap();
        assert_eq!(request(&app, &auth, &source_path, None, S::OK).await, source);
        request(&app, &auth, CHAT, Some(json!({
            "session_id":base["session_id"],"message":"Replace the cards"
        })), S::OK).await;

        let versions = format!("/api/songs/{}/versions", base["song_id"].as_str().unwrap());
        let manual = request(&app, &auth, &versions, Some(json!({
            "genes":{"styles":["folk","pop"],"mood":["calm"],"instruments":["笛子","piano"],"unknown":1},
            "params":{"session_id":"ignored","direction":{"title":"Other","mood":"ignored","vocals":"duet"}}
        })), S::CREATED).await;
        let path = format!("/api/versions/{}/reuse", manual["id"].as_str().unwrap());
        let music = request(&app, &auth, &path, None, S::OK).await;
        assert_eq!(music, json!({
            "source":{"version_id":manual["id"],"version_number":2},
            "genes":{"genre":"folk, pop","mood":"calm","instruments":["笛子","piano"],"vocals":"duet"},
            "revision":null,"choruses":[]
        }));
        let mut input = reuse_start(&base, &source);
        input["start"]["reuse"]["genes"] = music["source"].clone();
        input["start"]["reuse"]["chorus"]["section_index"] = json!(3);
        input["start"]["direction"].as_object_mut().unwrap()
            .extend(music["genes"].as_object().unwrap().clone());
        input["sections"] = json!([{"kind":"verse","text":"New toy"},base["sections"][3]]);
        let dest = new_path();
        // A valid gene source can still have no lyrics. The other chorus
        // and the trimmed text are not substitutes for the chosen section.
        for (pointer, value) in [
            ("/start/reuse/chorus/source", music["source"].clone()),
            ("/start/reuse/chorus/section_index", json!(1)),
            ("/sections/1/text", json!("Second\n\n虚拟段落")),
        ] {
            let mut invalid = input.clone();
            *invalid.pointer_mut(pointer).unwrap() = value;
            save(&app, &auth, &dest, &invalid, S::BAD_REQUEST).await;
        }
        let saved = save(&app, &auth, &dest, &input, S::OK).await;
        assert_ne!(saved["id"], base["id"]);
        assert_ne!(saved["version_id"], base["version_id"]);
        assert_ne!(saved["version_id"], manual["id"]);
        assert_eq!(saved["revision"], 1);
        assert_eq!(saved["version_number"], 3);
        assert_eq!(saved["reuse"], input["start"]["reuse"]);
        assert_eq!(saved["direction"], input["start"]["direction"]);
        assert_eq!(saved["sections"], input["sections"]);
        assert_eq!(saved["direction"]["title"], base["direction"]["title"]);
        assert!(saved["generation_id"].is_null());
        let version = request(&app, &auth, &version_path(&saved), None, S::OK).await;
        assert_eq!(version["parent_version_id"], manual["id"]);
        assert_eq!(version["params"]["reuse"], saved["reuse"]);
        assert_eq!(version["genes"]["mood"], "calm");
        assert_eq!(version["genes"]["perspective"], base["direction"]["perspective"]);
        assert!(version["genes"].get("title").is_none());
        assert_eq!(request(&app, &auth, &base_path, None, S::OK).await, base);

        let edit = json!({"revision":1,"sections":[{"kind":"bridge","text":"Later"}]});
        save(&app, &auth, &base_path, &edit, S::OK).await;
        assert_eq!(request(&app, &auth, &dest, None, S::OK).await, saved);
        assert_eq!(save(&app, &auth, &dest, &input, S::OK).await, saved);
        save(&app, &auth, &new_path(), &input, S::CONFLICT).await;
        let mut other = input.clone();
        other["start"]["reuse"]["chorus"] = Value::Null;
        save(&app, &auth, &dest, &other, S::CONFLICT).await;
        let mut swapped = input.clone();
        swapped["start"]["reuse"]["genes"] = source["source"].clone();
        save(&app, &auth, &dest, &swapped, S::CONFLICT).await;
        let edited = save(&app, &auth, &dest, &edit, S::OK).await;
        assert_eq!(edited["reuse"], saved["reuse"]);
        assert_eq!(request(&app, &auth, &dest, None, S::OK).await, edited);

        // Gene-only creation in another song must not create an invalid cross-song parent.
        other["start"].as_object_mut().unwrap().remove("song_id");
        other["start"]["song_title"] = json!("Independent");
        other["sections"] = edit["sections"].clone();
        let new_song = save(&app, &auth, &new_path(), &other, S::OK).await;
        assert_ne!(new_song["song_id"], base["song_id"]);
        assert_eq!(new_song["reuse"], other["start"]["reuse"]);
        let root = request(&app, &auth, &version_path(&new_song), None, S::OK).await;
        assert!(root["parent_version_id"].is_null());
        assert_eq!(request(&app, &auth, &versions, None, S::OK).await.as_array().unwrap().len(), 3);
    }).await;
}

#[tokio::test]
async fn chorus_only_rejects_inaccessible_or_forged_sources_before_writing() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let base = save(&app, &a, &new_path(), &start(&app, &a).await, S::OK).await;
        let path = format!("{}/reuse", version_path(&base));
        request(&app, "", &path, None, S::UNAUTHORIZED).await;
        request(&app, &b, &path, None, S::NOT_FOUND).await;
        let source = request(&app, &a, &path, None, S::OK).await;
        let input = reuse_start(&base, &source);
        let dest = new_path();
        save(&app, &b, &dest, &input, S::NOT_FOUND).await;
        let foreign = save(&app, &b, &new_path(), &start(&app, &b).await, S::OK).await;
        let other_ref = json!({"version_id":foreign["version_id"],"version_number":1});
        for (pointer, value, status) in [
            ("/start/reuse/genes", other_ref.clone(), S::NOT_FOUND),
            (
                "/start/reuse/chorus/source",
                other_ref.clone(),
                S::NOT_FOUND,
            ),
            (
                "/start/reuse/base_draft_id",
                foreign["id"].clone(),
                S::NOT_FOUND,
            ),
            ("/start/reuse/chorus", Value::Null, S::BAD_REQUEST),
            ("/start/session_id", json!(Uuid::new_v4()), S::BAD_REQUEST),
            (
                "/start/reuse/chorus/section_index",
                json!(0),
                S::BAD_REQUEST,
            ),
            (
                "/start/reuse/chorus/section_index",
                json!(32),
                S::BAD_REQUEST,
            ),
            (
                "/start/reuse/chorus/source/version_number",
                json!(9),
                S::BAD_REQUEST,
            ),
            ("/start/reuse/chorus/revision", json!(0), S::BAD_REQUEST),
            ("/start/reuse/chorus/revision", json!(2), S::CONFLICT),
            ("/start/direction/genre", json!("fake"), S::CONFLICT),
            ("/sections/0/kind", json!("pre_chorus"), S::BAD_REQUEST),
            ("/sections/0/text", json!("mismatch"), S::BAD_REQUEST),
        ] {
            let mut invalid = input.clone();
            *invalid.pointer_mut(pointer).unwrap() = value;
            save(&app, &a, &dest, &invalid, status).await;
        }
        // An accessible version from a different song cannot be misattributed
        // to this base. The destination may still be a different song.
        let another = save(&app, &a, &new_path(), &start(&app, &a).await, S::OK).await;
        let mut different_song = input.clone();
        different_song["start"]["reuse"]["chorus"]["source"]["version_id"] =
            another["version_id"].clone();
        save(&app, &a, &dest, &different_song, S::BAD_REQUEST).await;

        let mut mixed = input.clone();
        mixed["start"]["reuse"]["genes"] = source["source"].clone();
        mixed["start"]["reuse"]["chorus"]["source"]["version_id"] = another["version_id"].clone();
        save(&app, &a, &dest, &mixed, S::BAD_REQUEST).await;
        mixed["start"]["reuse"]["chorus"]["source"] = other_ref;
        save(&app, &a, &dest, &mixed, S::NOT_FOUND).await;
        let mut wrong_song = input.clone();
        wrong_song["start"]["reuse"]["genes"] =
            different_song["start"]["reuse"]["chorus"]["source"].clone();
        save(&app, &a, &dest, &wrong_song, S::BAD_REQUEST).await;
        let mut wrong_destination = input.clone();
        wrong_destination["start"]["project_id"] = foreign["project_id"].clone();
        wrong_destination["start"]["song_id"] = foreign["song_id"].clone();
        save(&app, &a, &dest, &wrong_destination, S::NOT_FOUND).await;
        request(&app, &a, &dest, None, S::NOT_FOUND).await;
        let copied = save(&app, &a, &dest, &input, S::OK).await;
        assert_eq!(copied["version_number"], 2);
        assert_eq!(copied["direction"], base["direction"]);
        assert_eq!(copied["reuse"], input["start"]["reuse"]);
        assert_eq!(copied["sections"], input["sections"]);
        assert_eq!(save(&app, &a, &dest, &input, S::OK).await, copied);
        let version = request(&app, &a, &version_path(&copied), None, S::OK).await;
        assert_eq!(version["parent_version_id"], base["version_id"]);
        let mut both = input.clone();
        both["start"]["reuse"]["genes"] = source["source"].clone();
        let combined = save(&app, &a, &new_path(), &both, S::OK).await;
        assert_eq!(combined["version_number"], 3);
        assert_eq!(combined["reuse"], both["start"]["reuse"]);

        // A title or an empty instrument list is not a musical source.
        let versions = format!("/api/songs/{}/versions", base["song_id"].as_str().unwrap());
        let empty = request(
            &app,
            &a,
            &versions,
            Some(json!({"genes":{"title":"Ignored","instruments":[]}})),
            S::CREATED,
        )
        .await;
        let empty_path = format!("/api/versions/{}/reuse", empty["id"].as_str().unwrap());
        let unavailable = request(&app, &a, &empty_path, None, S::OK).await;
        assert_eq!(unavailable["genes"], json!({}));
        both["start"]["reuse"]["genes"] = unavailable["source"].clone();
        save(&app, &a, &new_path(), &both, S::BAD_REQUEST).await;
    })
    .await;
}

#[tokio::test]
async fn fusion_validates_two_owned_versions_and_preserves_the_exact_choices() {
    with_database(|db| async move {
        let owner = user(&db).await;
        let other = user(&db).await;
        let state = AppState::new(db.clone(), Uuid::new_v4().to_string());
        let a = issue_token(&state, owner, "access", 60).unwrap();
        let b = issue_token(&state, other, "access", 60).unwrap();
        let app = app_with_state(state);
        let path = new_path();
        let base = save(&app, &a, &path, &start(&app, &a).await, S::OK).await;
        let foreign = save(&app, &b, &new_path(), &start(&app, &b).await, S::OK).await;
        let other_song = save(&app, &a, &new_path(), &start(&app, &a).await, S::OK).await;
        let versions = format!("/api/songs/{}/versions", base["song_id"].as_str().unwrap());
        let second = request(&app, &a, &versions, Some(json!({
            "genes":{"genre":"jazz","mood":"bright","instruments":["piano","bass","　笛子"],"vocals":"duet"}
        })), S::CREATED).await;
        let first = request(&app, &a, &versions, Some(json!({
            "genes":{"style":"folk","mood":"calm","instruments":[" Piano ","笛子"],"vocals":"solo"},
            "params":{"direction":{"title":"Ignore this"}}
        })), S::CREATED).await;
        let fields = json!({"genre":"first","mood":"second","instruments":"merge",
                            "vocals":"merge","perspective":"base"});
        let input = json!({
            "revision":0,
            "start":{
                "project_id":base["project_id"],"song_id":base["song_id"],"session_id":base["session_id"],
                "direction":{"title":base["direction"]["title"],"genre":"folk","mood":"bright",
                    "instruments":["Piano","笛子","bass"],"vocals":"solo / duet",
                    "perspective":base["direction"]["perspective"]},
                "reuse":{"base_draft_id":base["id"],"genes":{"version_id":first["id"],"version_number":3},
                    "chorus":null,"fusion":{"source":{"version_id":second["id"],"version_number":2},"fields":fields}}
            },
            "sections":[{"kind":"verse","text":"New test verse"}]
        });
        let dest = new_path();
        for (pointer, value, status) in [
            ("/start/reuse/genes", Value::Null, S::BAD_REQUEST),
            ("/start/reuse/genes/version_id", foreign["version_id"].clone(), S::NOT_FOUND),
            ("/start/reuse/fusion/source/version_id", foreign["version_id"].clone(), S::NOT_FOUND),
            ("/start/reuse/fusion/source", json!({"version_id":other_song["version_id"],"version_number":1}), S::BAD_REQUEST),
            ("/start/reuse/fusion/source", input["start"]["reuse"]["genes"].clone(), S::BAD_REQUEST),
            ("/start/reuse/fusion/source/version_number", json!(5), S::BAD_REQUEST),
            ("/start/reuse/chorus", json!({
                "source":{"version_id":base["version_id"],"version_number":1},
                "section_index":1,"revision":1
            }), S::BAD_REQUEST),
            ("/start/reuse/fusion/fields/mood", json!("unknown"), S::BAD_REQUEST),
            ("/start/reuse/fusion/fields/genre", json!("base"), S::BAD_REQUEST),
            ("/start/reuse/fusion/fields/perspective", json!("merge"), S::BAD_REQUEST),
            ("/start/reuse/fusion/fields", json!({"genre":"first"}), S::BAD_REQUEST),
            ("/start/direction/instruments", json!(["Piano","bass"]), S::CONFLICT),
            ("/start/direction/title", json!("Forged"), S::CONFLICT),
        ] {
            let mut invalid = input.clone();
            *invalid.pointer_mut(pointer).unwrap() = value;
            save(&app, &a, &dest, &invalid, status).await;
        }
        let mut extra = input.clone();
        extra["start"]["reuse"]["fusion"]["fields"]["title"] = json!("second");
        save(&app, &a, &dest, &extra, S::BAD_REQUEST).await;
        request(&app, &a, &dest, None, S::NOT_FOUND).await;
        let saved = save(&app, &a, &dest, &input, S::OK).await;
        assert_eq!(saved["version_number"], 4);
        assert_eq!(saved["direction"], input["start"]["direction"]);
        assert_eq!(saved["reuse"], input["start"]["reuse"]);
        assert_eq!(save(&app, &a, &dest, &input, S::OK).await, saved);
        let version = request(&app, &a, &version_path(&saved), None, S::OK).await;
        assert_eq!(version["parent_version_id"], first["id"]);
        assert_eq!(version["params"]["reuse"], saved["reuse"]);
        assert_eq!(version["genes"]["instruments"], saved["direction"]["instruments"]);
        assert_eq!(request(&app, &a, &path, None, S::OK).await, base);
        let mut changed = input.clone();
        changed["start"]["reuse"]["fusion"]["fields"]["mood"] = json!("first");
        save(&app, &a, &dest, &changed, S::CONFLICT).await;
        let edit = json!({"revision":1,"sections":[{"kind":"verse","text":"Updated fixture"}]});
        save(&app, &a, &dest, &edit, S::OK).await;
        let reopened = request(&app, &a, &dest, None, S::OK).await;
        assert_eq!(reopened["revision"], 2);
        assert_eq!(reopened["reuse"], saved["reuse"]);
        assert_eq!(reopened["direction"], saved["direction"]);
        request(&app, &b, &dest, None, S::NOT_FOUND).await;

        let mut separate = input;
        separate["start"].as_object_mut().unwrap().remove("song_id");
        separate["start"]["song_title"] = json!("Another fixture");
        let copy = save(&app, &a, &new_path(), &separate, S::OK).await;
        let root = request(&app, &a, &version_path(&copy), None, S::OK).await;
        assert!(root["parent_version_id"].is_null());
        assert_eq!(copy["reuse"], saved["reuse"]);
    }).await;
}
