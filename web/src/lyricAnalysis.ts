import type { Section } from './drafts'

export const analysisPath = '/api/drafts/analyze'

interface SourceLine {
  section: number
  line: number
  text: string
}

export interface AnalyzedLine extends Omit<SourceLine, 'text'> {
  characters: number
  syllables: number
  ending: string
  rhyme: string | null
  group: number | null
}

type SuggestionKind = 'repeat' | 'near_repeat' | 'shorten' | 'extend' | 'unpaired'
interface Suggestion {
  kind: SuggestionKind
  line_index: number
  reference_index: number | null
}

export interface LyricAnalysis {
  lines: AnalyzedLine[]
  typical_syllables: number
  regularity: number | null
  suggestions: Suggestion[]
}

const meaningful = /[\p{Alphabetic}\p{Number}]/u

export function lyricSnapshot(sections: Section[]) {
  const texts = sections.map(section => section.text)
  const lines: SourceLine[] = []
  if (!texts.length || texts.length > 32 || texts.some(text => text.includes('\0') || [...text].length > 4000)) return
  for (const [section, text] of texts.entries()) {
    for (const [line, raw] of text.split(/\r?\n/).entries()) {
      if (meaningful.test(raw)) lines.push({ section: section + 1, line: line + 1, text: raw })
      if (lines.length > 512) return
    }
  }
  return { texts, lines }
}

function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= 4000
}

// Check the report against the submitted snapshot before slicing text or
// dereferencing suggestion indices. Preserve blank lines in source positions.
export function validAnalysis(value: unknown, source: SourceLine[]): value is LyricAnalysis {
  const report = value as LyricAnalysis
  if (!report || !Array.isArray(report.lines) || !Array.isArray(report.suggestions) ||
      !source.length || report.lines.length !== source.length || !positive(report.typical_syllables)) return false
  const score = report.regularity
  if (source.length === 1 ? score !== null :
    score === null || !Number.isInteger(score) || score < 0 || score > 100) return false
  const groups = new Map<number, { rhyme: string, count: number }>()
  for (const [i, row] of report.lines.entries()) {
    const original = source[i]
    if (!row || row.section !== original.section || row.line !== original.line ||
      !positive(row.characters) || !positive(row.syllables) || row.syllables > row.characters ||
      typeof row.ending !== 'string' || !meaningful.test(row.ending) ||
      !(row.rhyme === null || (typeof row.rhyme === 'string' && row.rhyme))) return false
    const start = original.text.lastIndexOf(row.ending)
    if (start < 0 || meaningful.test(original.text.slice(start + row.ending.length))) return false
    if (row.group !== null) {
      if (!positive(row.group) || row.group > source.length || !row.rhyme) return false
      const group = groups.get(row.group) ?? { rhyme: row.rhyme, count: 0 }
      if (group.rhyme !== row.rhyme) return false
      group.count++
      groups.set(row.group, group)
    }
  }
  if (Array.from(groups.values()).some(group => group.count < 2)) return false
  return report.suggestions.every(item => {
    if (!item || !Number.isInteger(item.line_index) || !source[item.line_index]) return false
    const prior = item.reference_index
    if (item.kind === 'repeat' || item.kind === 'near_repeat') {
      return prior !== null && Number.isInteger(prior) && prior >= 0 && prior < item.line_index
    }
    return prior === null && ['extend', 'shorten', 'unpaired'].includes(item.kind)
  })
}
