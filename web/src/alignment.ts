import type { Section } from './drafts'

export const meters = { '2/4': 2, '3/4': 3, '4/4': 4, '6/8': 6 }
export type AlignmentSettings = { meter: keyof typeof meters, bars_per_line: number }
export const defaultAlignment: AlignmentSettings = { meter: '4/4', bars_per_line: 1 }

// In 6/8 each slot is an eighth note. Keep accompaniment and rhythm edits
// on the same tick grid for every time signature.
export function barGrid(meter: AlignmentSettings['meter'], ticksPerBeat: number) {
  const unit = meter === '6/8' ? ticksPerBeat / 2 : ticksPerBeat
  return { unit, length: meters[meter] * unit }
}

export interface AlignedLine {
  section: number
  line: number
  syllables: number
  bars: number[]
  delta: number
  flagged: boolean
}

export interface LyricAlignment {
  settings: AlignmentSettings
  lines: AlignedLine[]
}

// Mirror lyric_analysis/sounds.rs so typing and meter changes need no request.
// A leading y is consonantal. A silent e and some past tense endings add no slot.
const vowel = (c: string) => 'aeiouy'.includes(c)
function groups(word: string) {
  return (word.replace(/^y/, '').match(/[aeiouy]+/g) ?? []).length
}

function syllables(token: string) {
  const word = token.replace(/['’]/g, '').toLowerCase()
  if (word.length === 1 || !/^[a-z]+$/.test(word)) return 1
  if (word.endsWith('ed')) {
    const stem = word.slice(0, -2)
    const count = groups(stem)
    if (count) return count + Number(/[td]$/.test(stem))
  }
  if (word.length > 2 && word.endsWith('e') && !vowel(word[word.length - 2]) &&
      !(word.endsWith('le') && !vowel(word[word.length - 3]))) {
    return Math.max(1, groups(word.slice(0, -1)))
  }
  return Math.max(1, groups(word))
}

// The clinic and bar guide must use the same counts and UTF-16 ranges.
export function lyricTokens(text: string) {
  const matches = text.matchAll(/[a-zA-Z]+(?:['’]+[a-zA-Z]+)*|[\p{Alphabetic}\p{Number}]/gu)
  let total = 0
  return Array.from(matches, match => {
    const start = total
    total += syllables(match[0])
    return { start, end: total, left: match.index, right: match.index + match[0].length }
  })
}

export function alignSections(sections: Section[], settings: AlignmentSettings): LyricAlignment {
  const slots = meters[settings.meter]
  const target = slots * settings.bars_per_line
  const lines: AlignedLine[] = []
  for (const [s, section] of sections.entries()) {
    for (const [l, text] of section.text.split(/\r?\n/).entries()) {
      const count = lyricTokens(text).at(-1)?.end
      if (!count) continue
      const bars = []
      for (let i = 0; i < Math.max(target, count); i += slots) {
        bars.push(Math.max(0, Math.min(slots, count - i)))
      }
      const delta = count - target
      lines.push({ section: s + 1, line: l + 1, syllables: count, bars, delta, flagged: Math.abs(delta) >= 2 })
    }
  }
  return { settings, lines }
}

// Keep words intact across bar boundaries. Offsets use UTF-16 for setSelectionRange.
export function lineGuide(text: string, row: AlignedLine, slots: number) {
  const words = lyricTokens(text)
  const bars = row.bars.map(filled => ({ filled, text: '', continuation: false }))
  const target = row.syllables - row.delta
  let offset = 0
  let bar = 0
  for (const word of words) {
    const position = Math.floor(word.start / slots)
    if (position !== bar) {
      bars[bar].text = text.slice(offset, word.left)
      offset = word.left
      bar = position
    }
    for (let i = position + 1; i * slots < word.end; i++) bars[i].continuation = true
  }
  bars[bar].text = text.slice(offset)
  const end = words.at(-1)!.right
  const start = words.find(word => word.end > target)?.left ?? end
  return { bars, suggestion: row.flagged ? { start, end } : null }
}

export function sameAlignment(expected: LyricAlignment | null, actual?: LyricAlignment | null) {
  if (!expected) return actual == null
  return actual?.settings?.meter === expected.settings.meter &&
    actual.settings.bars_per_line === expected.settings.bars_per_line &&
    Array.isArray(actual.lines) && actual.lines.length === expected.lines.length && expected.lines.every((row, i) => {
      const other = actual.lines[i]
      return other?.section === row.section && other.line === row.line && other.syllables === row.syllables &&
        other.delta === row.delta && other.flagged === row.flagged && Array.isArray(other.bars) &&
        other.bars.length === row.bars.length && row.bars.every((n, j) => other.bars[j] === n)
    })
}
