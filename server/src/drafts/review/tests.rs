use super::*;
use crate::drafts::SaveDraft;
use serde_json::{Value, json};

fn sections() -> Vec<LyricSection> {
    serde_json::from_value(json!([{"kind":"verse","text":"Dawn"},{"kind":"chorus","text":"Echo"}]))
        .unwrap()
}

fn empty() -> SectionReview {
    SectionReview {
        draft_id: Uuid::nil(),
        revision: 7,
        version: 0,
        threads: vec![],
    }
}

fn apply(review: &mut SectionReview, change: Value) -> Result<(), DiscussionError> {
    let command = json!({"revision":review.revision, "version":review.version,"change":change});
    review.apply(&sections(), serde_json::from_value(command).unwrap())
}

#[test]
fn section_review_round_trip_reply_resolve_reopen_and_detach() {
    let mut review = empty();
    let mut receipts = vec![json!(review)];
    apply(
        &mut review,
        json!({"kind":"add","section":2,"body":"  Lift this phrase  "}),
    )
    .unwrap();
    let id = review.threads[0].comment.id;
    receipts.push(json!(review));
    assert_eq!(
        receipts[1]["threads"][0]["comment"]["body"],
        "Lift this phrase"
    );
    assert_eq!(receipts[1]["threads"][0]["quote"], "Echo");
    for change in [
        json!({"kind":"reply","thread_id":id,"body":"Try a harmony"}),
        json!({"kind":"resolve","thread_id":id,"resolved":true}),
        json!({"kind":"resolve","thread_id":id,"resolved":false}),
        json!({"kind":"add","section":2,"body":"Keep the last beat"}),
    ] {
        apply(&mut review, change).unwrap();
        let stored = serde_json::to_vec(&review.threads).unwrap();
        review.threads = serde_json::from_slice(&stored).unwrap();
        receipts.push(json!(review));
    }
    assert_eq!(receipts[3]["threads"][0]["resolved"], true);
    assert_eq!(receipts[4]["threads"][0]["resolved"], false);
    assert_eq!(review.threads[0].replies.len(), 1);
    assert_eq!(review.counts(2).sections, [0, 2]);
    let second = review.threads[1].comment.id;
    apply(
        &mut review,
        json!({"kind":"resolve","thread_id":second,"resolved":true}),
    )
    .unwrap();
    receipts.push(json!(review));
    review.relocate(&[Some(2), Some(1)]);
    review.revision += 1;
    assert_eq!(review.counts(2).sections, [2, 0]);
    receipts.push(json!(review));
    review.relocate(&[Some(2)]);
    review.revision += 1;
    assert_eq!(review.counts(1).sections, [0]);
    assert_eq!(review.counts(1).orphaned, 2);
    receipts.push(json!(review));
    assert_eq!(receipts[8]["threads"][0]["section"], Value::Null);
    assert_eq!(
        receipts[8]["threads"][0]["replies"][0]["body"],
        "Try a harmony"
    );
    assert_eq!(receipts[8]["threads"][0]["original_section"], 2);
    assert_eq!(receipts[8]["threads"][0]["source_revision"], 7);
    apply(
        &mut review,
        json!({"kind":"resolve","thread_id":id,"resolved":true}),
    )
    .unwrap();
    receipts.push(json!(review));
    review.relocate(&[Some(1), None]);
    assert_eq!(review.counts(2).orphaned, 2);
    if std::env::var_os("QUYA_WRITE_REVIEW_FIXTURE").is_some() {
        std::fs::write(
            std::env::temp_dir().join("section-review-fixture.json"),
            serde_json::to_vec(&receipts).unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn section_review_never_gives_a_copy_or_ambiguous_history_the_original_thread() {
    let mut review = empty();
    apply(
        &mut review,
        json!({"kind":"add","section":2,"body":"Original"}),
    )
    .unwrap();
    review.relocate(&[None, Some(2), Some(1)]);
    assert_eq!(review.counts(3).sections, [0, 1, 0]);
    review.relocate(&[Some(1), Some(3)]);
    assert_eq!(review.counts(2).orphaned, 1);
    assert_eq!(review.counts(2).sections, [0, 0]);
    let old = sections();
    let mut next = sections();
    next.reverse();
    next[0].chords.push("C".into());
    assert_eq!(matching_origins(&old, &next), [Some(2), Some(1)]);
    next.push(sections().pop().unwrap());
    assert_eq!(matching_origins(&old, &next), [None, Some(1), None]);
    assert_eq!(matching_origins(&next, &old), [Some(2), None]);
    for origins in [json!([1, 1]), json!([0, 2]), json!([1]), json!([33, 1])] {
        let save: SaveDraft =
            serde_json::from_value(json!({"revision":7,"sections":old,"section_origins":origins}))
                .unwrap();
        assert!(!save.valid());
    }
    let save: SaveDraft =
        serde_json::from_value(json!({"revision":7,"sections":old,"section_origins":[2,null]}))
            .unwrap();
    assert!(save.valid());
}

#[test]
fn section_review_rejects_forged_quotes_stale_commands_and_closed_replies() {
    let mut review = empty();
    let add = json!({"kind":"add","section":1,"body":"Fixture"});
    apply(&mut review, add.clone()).unwrap();
    let id = review.threads[0].comment.id;
    let resolve = json!({"kind":"resolve","thread_id":id,"resolved":true});
    apply(&mut review, resolve.clone()).unwrap();
    let before = json!(review);
    for (revision, version) in [(6, 2), (7, 1), (8, 2)] {
        let command =
            serde_json::from_value(json!({"revision":revision,"version":version,"change":add}))
                .unwrap();
        assert!(matches!(
            review.apply(&sections(), command),
            Err(DiscussionError::Changed)
        ));
    }
    for invalid in [
        resolve,
        json!({"kind":"add","section":0,"body":"x"}),
        json!({"kind":"add","section":3,"body":"x"}),
        json!({"kind":"add","section":1,"body":" "}),
        json!({"kind":"add","section":2,"body":"景".repeat(2001)}),
        json!({"kind":"reply","thread_id":id,"body":"closed"}),
        json!({"kind":"resolve","thread_id":Uuid::nil(),"resolved":false}),
    ] {
        assert!(apply(&mut review, invalid).is_err());
    }
    assert!(
        serde_json::from_value::<ReviewChange>(json!({"revision":7,"version":2,
        "change":{"kind":"add","body":"x","section":1,"quote":"forged"}}))
        .is_err()
    );
    assert_eq!(before, json!(review));
}
