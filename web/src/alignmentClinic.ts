import { barGrid, defaultAlignment, lyricTokens, type AlignmentSettings } from './alignment'
import { mergeAdjacent, moveStress, splitNote, type ClinicFix, type LineWindow } from './clinicRepairs'
import type { Section } from './drafts'
import { ticksPerBeat, trackEnd, validMelody, type MelodyNote } from './melody'

export type ClinicIssue = {
  kind: 'missing' | 'extra' | 'accent' | 'hold' | 'short' | 'spill' | 'outside'
  fix?: ClinicFix
  note?: number
  tick?: number
  duration?: number
  word?: string
}

export type ClinicLine = LineWindow & {
  section: number
  line: number
  text: string
  syllables: number
  attacks: number
  sounding: number
  issues: ClinicIssue[]
}

// Approximate the first lexical stress of each phrase, plus explicit English
// emphasis. Do not infer a pronunciation or give each Chinese character stress.
const weak = new Set('a an the and or but of for at on in to from with is are am was were i we you it my your 的 了 吗 嗎 呢 啊 吧 和 与 與'.split(' '))

export function clinicWords(text: string) {
  let seek = true
  let end = 0
  return lyricTokens(text).map(token => {
    const word = text.slice(token.left, token.right)
    if (/[.,!?;:，。！？；：、…]/u.test(text.slice(end, token.left))) seek = true
    const stress = (seek && !weak.has(word.toLowerCase())) || /^[A-Z]{2,}$/.test(word)
    end = token.right
    if (stress) seek = false
    return { ...token, word, stress }
  })
}

function checkLine(notes: MelodyNote[], first: number, last: number, line: ClinicLine,
  words: ReturnType<typeof clinicWords>, hold: number) {
  const { start, end, attacks, syllables, issues } = line
  if (start >= trackEnd) {
    issues.push({ kind: 'outside' })
    return
  }
  const local = notes.slice(first, last)
  function split(note: MelodyNote) {
    // Only the final missing attack gives us an unambiguous syllable index.
    const added = local.indexOf(note) + 1
    const stressed = syllables === attacks + 1 && words.some(word => word.start === added && word.stress)
    return splitNote(note, line, notes.length, hold, stressed)
  }
  const longest = local.filter(note => note.end <= end)
    .sort((a, b) => (b.end - b.start) - (a.end - a.start))[0]
  if (attacks < syllables) {
    issues.push({ kind: 'missing', fix: longest && split(longest) })
  } else if (attacks > syllables) {
    issues.push({ kind: 'extra', fix: mergeAdjacent(local, line) })
  }
  // Match words to attacks in reading order. When counts differ a later
  // syllable could correspond to several notes, so defer stress corrections.
  let cursor = 0
  for (let i = first; i < last; i++) {
    const note = notes[i]
    const duration = note.end - note.start
    line.sounding += Math.min(end, note.end) - note.start
    while (cursor < words.length && words[cursor].end <= i - first) cursor++
    const token = attacks === syllables ? words[cursor] : undefined
    const detail = { note: i + 1, tick: note.start, duration, word: token?.word }
    if (note.end > end) {
      issues.push({ kind: 'spill', ...detail })
      continue
    }
    if (token?.stress && token.start === i - first && note.start % line.pulse) {
      issues.push({ kind: 'accent', ...detail, fix: moveStress(notes, i, line) })
    }
    if (duration >= hold) {
      // When a syllable is missing, splitting the hold also creates an attack.
      // With matching counts, only shorten the sustain and preserve the onset.
      const fix: ClinicFix | undefined = attacks < syllables ? split(note)
        : attacks === syllables ? { kind: 'shorten', before: [note], after: [{ ...note, end: note.start + line.unit }] }
        : undefined
      issues.push({ kind: 'hold', ...detail, fix })
    } else if (duration < line.unit / 2) {
      issues.push({ kind: 'short', ...detail })
    }
  }
}

export function alignmentClinic(sections: Section[], notes: MelodyNote[], settings: AlignmentSettings = defaultAlignment) {
  if (!validMelody(notes)) return null
  const { meter, bars_per_line } = settings
  const { unit, length } = barGrid(meter, ticksPerBeat)
  const span = length * bars_per_line
  // 4/4 accents beats 1 and 3, compound 6/8 accents slots 1 and 4.
  const pulse = meter === '4/4' || meter === '6/8' ? length / 2 : length
  const hold = unit * (meter === '6/8' ? 3 : 2)
  let start = 0
  let next = 0
  const groups = sections.map(({ kind, text }, s) => {
    const lines: ClinicLine[] = []
    let attacks = 0
    let syllables = 0
    let sounding = 0
    let issues = 0
    for (const [l, source] of text.split(/\r?\n/).entries()) {
      const words = clinicWords(source)
      const count = words.at(-1)?.end
      if (!count) continue
      const end = start + span
      // A sustain has one attack but contributes time in every window it spans.
      const first = next
      const carry = Math.max(0, Math.min(notes[first - 1]?.end ?? 0, end) - start)
      while (next < notes.length && notes[next].start < end) next++
      const line: ClinicLine = { section: s + 1, line: l + 1, text: source, syllables: count,
        attacks: next - first, sounding: carry, start, end, unit, pulse, issues: [] }
      checkLine(notes, first, next, line, words, hold)
      attacks += line.attacks
      syllables += count
      sounding += line.sounding
      issues += line.issues.length
      lines.push(line)
      start = end
    }
    return { section: s + 1, kind, lines, syllables, attacks, sounding, issues, ticks: span * lines.length }
  })
  return { groups, hold, pulse, unit, trailing: notes.length - next, issues: groups.reduce((n, g) => n + g.issues, 0) }
}
