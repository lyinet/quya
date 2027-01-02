use super::*;
use serde_json::json;

fn fixture() -> VersionDiscussion {
    VersionDiscussion {
        version_id: Uuid::new_v4(),
        revision: 0,
        lyric_revision: 7,
        sections: vec!["Intro".into(), "Echo\r\n\r\n🌙 合成行\r\n".into()],
        threads: vec![],
    }
}

fn change(d: &mut VersionDiscussion, action: Value) -> Result<(), DiscussionError> {
    d.apply(serde_json::from_value(json!({"revision": d.revision, "change": action})).unwrap())
}

#[test]
fn private_threads_round_trip_with_replies_and_count_only_open_roots() {
    let mut d = fixture();
    change(&mut d, json!({"kind":"add","body":"  mix  "})).unwrap();
    change(
        &mut d,
        json!({"kind":"add","body":"line", "line":{"section":2,"line":3,"lyric_revision":7}}),
    )
    .unwrap();
    assert_eq!(d.threads[0].comment.body, "mix");
    assert!(d.threads[0].anchor.is_none());
    let id = d.threads[1].comment.id;
    change(
        &mut d,
        json!({"kind":"reply","thread_id":id,"body":"reply"}),
    )
    .unwrap();
    let reply = d.threads[1].replies[0].id;
    assert_eq!(d.unresolved_count(), 2);
    change(&mut d, json!({"kind":"edit","id":id,"body":"主帖"})).unwrap();
    change(&mut d, json!({"kind":"edit","id":reply,"body":"回覆"})).unwrap();
    change(
        &mut d,
        json!({"kind":"resolve","thread_id":id,"resolved":true}),
    )
    .unwrap();
    assert_eq!(d.unresolved_count(), 1);
    let stored = serde_json::to_value(&d.threads).unwrap();
    d.threads = serde_json::from_value(stored).unwrap();
    d.sections.reverse();
    d.lyric_revision += 1;
    let thread = &d.threads[1];
    assert_eq!(thread.comment.body, "主帖");
    assert!(thread.comment.edited && thread.replies[0].edited);
    assert_eq!(thread.replies[0].body, "回覆");
    let anchor = thread.anchor.as_ref().unwrap();
    assert_eq!(anchor.position.lyric_revision, 7);
    assert_eq!(anchor.quote, "🌙 合成行");
    change(&mut d, json!({"kind":"delete","id":reply})).unwrap();
    assert!(d.threads[1].replies.is_empty());
    assert_eq!(d.unresolved_count(), 1);
    change(
        &mut d,
        json!({"kind":"resolve","thread_id":id,"resolved":false}),
    )
    .unwrap();
    assert_eq!(d.unresolved_count(), 2);
    change(&mut d, json!({"kind":"reply","thread_id":id,"body":"abc"})).unwrap();
    change(&mut d, json!({"kind":"delete","id":id})).unwrap();
    assert_eq!(d.threads.len(), 1);
    assert_eq!(d.unresolved_count(), 1);
    assert_eq!(d.revision, 10);
}

#[test]
fn invalid_targets_stale_edits_and_forged_fields_cannot_modify_stored_threads() {
    let mut d = fixture();
    let first = json!({"kind":"add","body":"test"});
    change(&mut d, first.clone()).unwrap();
    let before = serde_json::to_value(&d).unwrap();
    let stale = serde_json::from_value(json!({"revision":0,"change":first})).unwrap();
    assert!(matches!(d.apply(stale), Err(DiscussionError::Changed)));
    for (section, line) in [(0, 1), (3, 1), (1, 0), (2, 2), (2, 5)] {
        assert!(matches!(
            change(
                &mut d,
                json!({"kind":"add","body":"x","line":{
            "section":section,"line":line,"lyric_revision":7}})
            ),
            Err(DiscussionError::Invalid)
        ));
    }
    assert!(matches!(
        change(
            &mut d,
            json!({"kind":"add","body":"x","line":{
        "section":2,"line":1,"lyric_revision":6}})
        ),
        Err(DiscussionError::Changed)
    ));
    for action in [
        json!({"kind":"edit","id":d.threads[0].comment.id,"body":" \u{feff}　"}),
        json!({"kind":"delete","id":Uuid::new_v4()}),
        json!({"kind":"reply","thread_id":Uuid::new_v4(),"body":"x"}),
        json!({"kind":"add","body":"a\0b"}),
        json!({"kind":"add","body":"🌙".repeat(2001)}),
    ] {
        assert!(matches!(
            change(&mut d, action),
            Err(DiscussionError::Invalid)
        ));
    }
    for action in [
        json!({"kind":"add","body":"x","resolved":true}),
        json!({"kind":"add","body":"x","line":{"section":1,"line":1,"lyric_revision":7,"quote":"fake"}}),
        json!({"kind":"resolve","thread_id":Uuid::new_v4(),"resolved":1}),
    ] {
        assert!(
            serde_json::from_value::<DiscussionChange>(json!({"revision":1,"change":action}))
                .is_err()
        );
    }
    assert_eq!(serde_json::to_value(&d).unwrap(), before);
}

#[test]
fn message_limit_allows_recovery_and_whole_version_without_lyrics() {
    let mut d = fixture();
    d.sections.clear();
    d.lyric_revision = 0;
    change(&mut d, json!({"kind":"add","body":"🌙".repeat(2000)})).unwrap();
    let id = d.threads[0].comment.id;
    for _ in 1..MAX_MESSAGES {
        change(&mut d, json!({"kind":"reply","thread_id":id,"body":"ok"})).unwrap();
    }
    assert!(matches!(
        change(&mut d, json!({"kind":"add","body":"x"})),
        Err(DiscussionError::Full)
    ));
    assert_eq!(d.unresolved_count(), 1);
    change(&mut d, json!({"kind":"delete","id":id})).unwrap();
    assert_eq!(d.unresolved_count(), 0);
    change(&mut d, json!({"kind":"add","body":"new"})).unwrap();
    assert_eq!(d.unresolved_count(), 1);
}
