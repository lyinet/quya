//! Read-only analysis of an editor snapshot, including unsaved sections.
mod sounds;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use utoipa::ToSchema;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AnalyzeLyrics {
    /// Section texts in editor order. Empty sections preserve numbering.
    #[schema(min_items = 1, max_items = 32)]
    pub sections: Vec<String>,
}

#[derive(Serialize, ToSchema)]
pub struct LyricAnalysis {
    lines: Vec<AnalyzedLine>,
    typical_syllables: usize,
    /// Similarity to the median, 0–100. Null for a single line.
    regularity: Option<u8>,
    suggestions: Vec<LyricSuggestion>,
}

#[derive(Serialize, ToSchema)]
struct AnalyzedLine {
    /// One-based section and physical line in the source text.
    section: usize,
    line: usize,
    characters: usize,
    syllables: usize,
    ending: String,
    rhyme: Option<String>,
    /// Numbered by first appearance, only for shared endings.
    group: Option<usize>,
}

#[derive(Serialize, ToSchema, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
enum SuggestionKind {
    Repeat,
    NearRepeat,
    Shorten,
    Extend,
    Unpaired,
}

#[derive(Serialize, ToSchema)]
struct LyricSuggestion {
    kind: SuggestionKind,
    /// Zero-based indices into the returned lines, never into raw sections.
    line_index: usize,
    reference_index: Option<usize>,
}

const MAX_LINES: usize = 512;

fn normalize(word: &str) -> String {
    word.replace(['\'', '’'], "").to_ascii_lowercase()
}

// The draft grid needs counts only, without the pairwise rhyme and repeat analysis.
pub(crate) fn syllable_count(text: &str) -> usize {
    sounds::tokens(text)
        .into_iter()
        .map(|word| sounds::syllables(&normalize(word)))
        .sum()
}

// At most one insertion, deletion or substitution. Avoid treating a single
// shared word or a tiny refrain as a near match.
fn one_edit<T: Eq>(a: &[T], b: &[T]) -> bool {
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    if short.len() < 4 || long.len() - short.len() > 1 {
        return false;
    }
    let equal_length = short.len() == long.len();
    match short.iter().zip(long).position(|(a, b)| a != b) {
        Some(i) => short[i + usize::from(equal_length)..] == long[i + 1..],
        None => !equal_length,
    }
}

struct Phrase {
    words: Vec<String>,
    letters: Vec<char>,
}

impl AnalyzeLyrics {
    pub fn analyze(&self) -> Option<LyricAnalysis> {
        if !(1..=32).contains(&self.sections.len()) {
            return None;
        }
        let mut lines = Vec::new();
        let mut phrases: Vec<Phrase> = Vec::new();
        let mut suggestions = Vec::new();
        for (s, section) in self.sections.iter().enumerate() {
            if section.contains('\0') || section.chars().count() > 4000 {
                return None;
            }
            for (n, text) in section.lines().enumerate() {
                let tokens = sounds::tokens(text);
                let Some(&ending) = tokens.last() else {
                    continue;
                };
                let index = lines.len();
                // Bound pairwise near-match checks and the size of the report.
                if index == MAX_LINES {
                    return None;
                }
                let words: Vec<_> = tokens.iter().map(|word| normalize(word)).collect();
                let letters: Vec<_> = words.iter().flat_map(|word| word.chars()).collect();
                let mut near = None;
                let mut exact = None;
                for (i, earlier) in phrases.iter().enumerate() {
                    if earlier.words == words {
                        exact = Some(i);
                        break;
                    }
                    if near.is_none()
                        && (one_edit(&earlier.words, &words)
                            || one_edit(&earlier.letters, &letters))
                    {
                        near = Some(i);
                    }
                }
                if let Some(reference) = exact.or(near) {
                    suggestions.push(LyricSuggestion {
                        kind: if exact.is_some() {
                            SuggestionKind::Repeat
                        } else {
                            SuggestionKind::NearRepeat
                        },
                        line_index: index,
                        reference_index: Some(reference),
                    });
                }
                lines.push(AnalyzedLine {
                    section: s + 1,
                    line: n + 1,
                    characters: letters.len(),
                    syllables: words.iter().map(|w| sounds::syllables(w)).sum(),
                    ending: ending.to_string(),
                    rhyme: sounds::rhyme(words.last()?),
                    group: None,
                });
                phrases.push(Phrase { words, letters });
            }
        }
        if lines.is_empty() {
            return None;
        }
        assign_groups(&mut lines);
        let mut lengths: Vec<_> = lines.iter().map(|l| l.syllables).collect();
        lengths.sort_unstable();
        let count = lengths.len();
        let typical = (lengths[(count - 1) / 2] + lengths[count / 2]).div_ceil(2);
        let mut similarity = 0.0;
        for (index, line) in lines.iter().enumerate() {
            let units = line.syllables;
            similarity += units.min(typical) as f64 / units.max(typical) as f64;
            let difference = units.abs_diff(typical);
            if difference >= 2 && difference * 4 >= typical {
                suggestions.push(LyricSuggestion {
                    kind: if units > typical {
                        SuggestionKind::Shorten
                    } else {
                        SuggestionKind::Extend
                    },
                    line_index: index,
                    reference_index: None,
                });
            }
            if count > 1 && line.rhyme.is_some() && line.group.is_none() {
                suggestions.push(LyricSuggestion {
                    kind: SuggestionKind::Unpaired,
                    line_index: index,
                    reference_index: None,
                });
            }
        }
        Some(LyricAnalysis {
            lines,
            typical_syllables: typical,
            regularity: (count > 1).then(|| (100.0 * similarity / count as f64).round() as u8),
            suggestions,
        })
    }
}

fn assign_groups(lines: &mut [AnalyzedLine]) {
    let mut families = HashMap::new();
    for line in lines.iter() {
        if let Some(rhyme) = &line.rhyme {
            // Mandarin syllables and English suffixes can have identical spellings.
            let key = (line.ending.is_ascii(), rhyme.clone());
            let (count, _) = families.entry(key).or_insert((0, None));
            *count += 1;
        }
    }
    let mut next = 0;
    for line in lines {
        if let Some(rhyme) = &line.rhyme {
            let (count, group) = families
                .get_mut(&(line.ending.is_ascii(), rhyme.clone()))
                .unwrap();
            if *count >= 2 {
                line.group = Some(*group.get_or_insert_with(|| {
                    next += 1;
                    next
                }));
            }
        }
    }
}

#[cfg(test)]
mod tests;
