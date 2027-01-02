use super::*;
use serde_json::json;

#[test]
fn independent_random_secrets_only_have_sha256_lookup_keys() {
    let a = generate_token();
    let b = generate_token();
    assert!(a != b && a.len() == 64 && b.len() == 64);
    let hash = token_hash(&a).unwrap();
    assert!(hash.len() == 32 && hash == digest(&SHA256, a.as_bytes()).as_ref());
    assert!(hash != token_hash(&b).unwrap());
    assert!(hash != hex::decode(a).unwrap());
    for invalid in [
        "",
        "invalid",
        &"X".repeat(64),
        &"0".repeat(63),
        &"0".repeat(65),
    ] {
        assert!(token_hash(invalid).is_err());
    }
}

#[test]
fn duration_is_bounded_and_the_client_cannot_choose_an_owner() {
    for n in [1, 3600, 2592000] {
        assert!(serde_json::from_value::<ShareDuration>(json!({"expires_in_seconds":n})).is_ok());
    }
    for invalid in [
        json!({}),
        json!({"expires_in_seconds":0}),
        json!({"expires_in_seconds":-1}),
        json!({"expires_in_seconds":2592001}),
        json!({"expires_in_seconds":2,"user_id":"fixture"}),
    ] {
        assert!(serde_json::from_value::<ShareDuration>(invalid).is_err());
    }
}

#[test]
fn shared_lyrics_only_expose_whitelisted_creative_fields() {
    let sections = shared_sections(Some(json!([
        {"kind":"verse","text":"Demo","chords":["C/E"],"annotation":"private","account":"owner"},
        {"kind":"chorus","text":"Echo","chords":["metadata"]},
        {"kind":"unknown","text":"hidden"}, 1, null, [], {}
    ])));
    let body = SharedLyrics {
        project_name: "Fixture".into(),
        expires_in_ms: 3000,
        versions: vec![SharedVersion {
            song_title: "Song".into(),
            version_number: 4,
            is_release: false,
            revision: Some(2),
            sections,
        }],
    };
    assert_eq!(
        json!(body),
        json!({"project_name":"Fixture","expires_in_ms":3000,
        "versions":[{"song_title":"Song","version_number":4,"is_release":false,"revision":2,
            "sections":[{"kind":"verse","text":"Demo","chords":["C/E"]},{"kind":"chorus","text":"Echo"}]}]})
    );
}
