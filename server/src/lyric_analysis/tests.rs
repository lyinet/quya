use super::*;

fn analyze(texts: &[&str]) -> Option<LyricAnalysis> {
    AnalyzeLyrics {
        sections: texts.iter().map(|s| s.to_string()).collect(),
    }
    .analyze()
}

#[test]
fn chinese_and_english_groups_share_a_contract_with_the_editor() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("example.json")).unwrap();
    let input = AnalyzeLyrics {
        sections: serde_json::from_value(fixture["sections"].clone()).unwrap(),
    };
    assert_eq!(
        serde_json::to_value(input.analyze().unwrap()).unwrap(),
        fixture["report"]
    );
}

#[test]
fn mixed_scripts_do_not_collide_and_group_order_follows_lyrics() {
    let report = analyze(&["a 山\nplan\n燈盤\nFAN\n霜風\n浅梦\n...\n霓星\n风鈴"]).unwrap();
    let groups: Vec<_> = report.lines.iter().map(|l| l.group.unwrap()).collect();
    assert_eq!(groups, [1, 2, 1, 2, 3, 3, 4, 4]);
    assert_eq!(report.lines[0].characters, 2);
    assert_eq!(report.lines[0].syllables, 2);
    assert_eq!(report.lines[6].line, 8);
}

#[test]
fn normalized_repeats_outrank_near_matches_across_sections() {
    use SuggestionKind::*;
    let report = analyze(&[
        "A blue kite spins\nA gold kite spins",
        "a GOLD kite spins!\nA gold kite still spins\nA gold kite spin",
    ])
    .unwrap();
    let prior: Vec<_> = report
        .suggestions
        .iter()
        .filter_map(|s| s.reference_index.map(|i| (s.line_index, &s.kind, i)))
        .collect();
    assert_eq!(
        prior,
        [
            (1, &NearRepeat, 0),
            (2, &Repeat, 1),
            (3, &NearRepeat, 1),
            (4, &NearRepeat, 1)
        ]
    );
    assert!(one_edit(b"abcd", b"abcde"));
    assert!(one_edit(b"xabcd", b"abcd"));
    assert!(!one_edit(b"abcd", b"axyd"));
    assert!(!one_edit(b"abc", b"abx"));
}

#[test]
fn rhythm_uses_estimated_syllables_and_resists_an_outlier() {
    let even = analyze(&["Paper kite\n三颗星\nCopper white"]).unwrap();
    assert_eq!(even.regularity, Some(100));
    assert_eq!(even.lines[0].group, even.lines[2].group);
    assert_eq!(even.lines[0].group, Some(1));
    let long = analyze(&["雨滴\n泥土\n方格里面有六个点"]).unwrap();
    assert_eq!(long.typical_syllables, 2);
    assert_eq!(long.regularity, Some(75));
    assert!(
        long.suggestions
            .iter()
            .any(|s| s.line_index == 2 && s.kind == SuggestionKind::Shorten)
    );
    let solo = analyze(&["   。。。\nMoon’s orbit! "]).unwrap();
    assert_eq!(solo.lines[0].characters, 10);
    assert_eq!(solo.lines[0].syllables, 3);
    assert_eq!(solo.regularity, None);
    assert!(solo.suggestions.is_empty());
}

#[test]
fn input_boundaries_preserve_empty_sections_but_need_meaningful_text() {
    for texts in [&[][..], &["\r\n", "♫ …"], &["ab\0c"], &["x"; 33]] {
        assert!(analyze(texts).is_none());
    }
    assert!(analyze(&["光"; 32]).is_some());
    assert!(analyze(&[&"光".repeat(4000)]).is_some());
    assert!(analyze(&[&"光".repeat(4001)]).is_none());
    assert!(analyze(&[&"x\n".repeat(MAX_LINES)]).is_some());
    assert!(analyze(&[&"x\n".repeat(MAX_LINES + 1)]).is_none());
}

#[test]
fn silent_past_tense_endings_preserve_the_stem_vowel() {
    let report = analyze(&["Walked\nTalked\nBloomed\nPainted\nRed\nSky\nHigh"]).unwrap();
    let groups: Vec<_> = report.lines.iter().map(|line| line.group).collect();
    assert_eq!(
        groups,
        [Some(1), Some(1), None, None, None, Some(2), Some(2)]
    );
    let lengths: Vec<_> = report.lines.iter().map(|line| line.syllables).collect();
    assert_eq!(lengths, [1, 1, 1, 2, 1, 1, 1]);
}
