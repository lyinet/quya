//! Approximate written endings. No audio or language service is involved.
use std::{collections::HashMap, sync::LazyLock};

static FINALS: LazyLock<HashMap<char, &'static str>> = LazyLock::new(|| {
    include_str!("finals.txt")
        .lines()
        .flat_map(|row| {
            let (family, chars) = row.split_once(' ').expect("generated rhyme family");
            chars.chars().map(move |c| (c, family))
        })
        .collect()
});

// One token per Han character or digit, one per English word. Keep original
// spelling for highlighting while ignoring punctuation around the ending.
pub(super) fn tokens(mut text: &str) -> Vec<&str> {
    let mut result = Vec::new();
    while let Some(c) = text.chars().next() {
        let mut end = c.len_utf8();
        if c.is_ascii_alphabetic() {
            for (offset, next) in text.char_indices().skip(1) {
                if next.is_ascii_alphabetic() {
                    end = offset + 1;
                } else if !matches!(next, '\'' | '’') {
                    break;
                }
            }
        }
        if c.is_alphanumeric() {
            result.push(&text[..end]);
        }
        text = &text[end..];
    }
    result
}

fn vowel(c: u8) -> bool {
    matches!(c, b'a' | b'e' | b'i' | b'o' | b'u' | b'y')
}

fn vowel_starts(word: &str) -> impl Iterator<Item = usize> + '_ {
    let bytes = word.as_bytes();
    (0..bytes.len()).filter(move |&i| {
        vowel(bytes[i])
            && !(i == 0 && bytes[i] == b'y')
            && (i == 0 || !vowel(bytes[i - 1]) || (i == 1 && bytes[0] == b'y'))
    })
}

// Accented vowels and lexical stress are outside this spelling heuristic.
fn silent_e(word: &str) -> bool {
    let b = word.as_bytes();
    b.len() > 2
        && word.ends_with('e')
        && !vowel(b[b.len() - 2])
        && !(word.ends_with("le") && !vowel(b[b.len() - 3]))
}

// Anchor the rhyme on the preceding vowel for inflected words. The suffix
// in "painted" adds a syllable, the one in "walked" does not. Keep the only
// vowel in short words like "red".
fn english_stem(word: &str) -> (&str, usize) {
    if let Some(stem) = word.strip_suffix("ed")
        && vowel_starts(stem).next().is_some()
    {
        return (stem, usize::from(stem.ends_with(['t', 'd'])));
    }
    if let Some(stem) = word.strip_suffix('e')
        && silent_e(word)
        && vowel_starts(stem).next().is_some()
    {
        return (stem, 0);
    }
    (word, 0)
}

pub(super) fn syllables(token: &str) -> usize {
    if !token.is_ascii() {
        return 1;
    }
    let (stem, extra) = english_stem(token);
    vowel_starts(stem).count().max(1) + extra
}

pub(super) fn rhyme(token: &str) -> Option<String> {
    if !token.is_ascii() {
        return FINALS.get(&token.chars().next()?).map(|s| s.to_string());
    }
    // Merge a few common spelling variants before taking the final vowel
    // cluster plus its coda. Keep the silent e in the displayed spelling.
    let family = match token {
        "you" | "too" | "do" | "through" | "two" | "who" => "oo",
        "me" | "he" | "we" | "be" | "she" => "ee",
        "my" | "by" | "i" | "eye" => "y",
        "move" | "prove" => "oove",
        "one" | "done" | "none" | "son" | "won" => "un",
        _ => {
            let (stem, _) = english_stem(token);
            let start = vowel_starts(stem).last()?;
            match &token[start..] {
                "ite" => "ight",
                "ime" | "yme" => "ime",
                "ue" | "ew" => "oo",
                "ea" => "ee",
                "ay" | "ey" => "ay",
                "igh" | "ie" => "y",
                ending => ending,
            }
        }
    };
    Some(family.to_string())
}
