import { alignSections, meters, type AlignedLine, type LyricAlignment } from './alignment'
import { sameEnergy, validSections, type Section } from './drafts'
import { diffItems, sideBySide } from './lyricDiff'
import { sameMelody, validMelody, type MelodyNote } from './melody'

export type DraftNode = { revision: number, parent_revision: number | null, merge_revision?: number, fork: boolean }
export type Side = 'left' | 'right'
export type HeadChange = { action: 'fork' | 'switch', source: number } | {
  action: 'merge'
  source: number
  merge: { right: number, choices: Side[], tracks: Side }
  expected: Pick<DraftSnapshot, 'sections' | 'melody' | 'alignment'>
}
export type DraftSnapshot = {
  draft_id: string
  revision: number
  sections: Section[]
  melody: MelodyNote[]
  alignment: LyricAlignment | null
}

export const historyUrl = (id: string) => '/api/drafts/' + encodeURIComponent(id) + '/history'

export function validNodes(value: unknown): value is DraftNode[] {
  if (!Array.isArray(value) || !value.length) return false
  const seen = new Set<number>()
  return value.every((node, i) => {
    if (!node || !Number.isSafeInteger(node.revision) || node.revision < 1 ||
        typeof node.fork !== 'boolean' || (i && node.revision <= value[i - 1].revision)) return false
    if (i ? !seen.has(node.parent_revision) : node.parent_revision !== null || node.fork) return false
    if (node.merge_revision !== undefined &&
        (!node.fork || !seen.has(node.merge_revision) || node.merge_revision === node.parent_revision)) return false
    seen.add(node.revision)
    return true
  })
}

// Use the same positions as compareDrafts. An absent side means "omit",
// so either keeping or dropping a one-sided section requires a decision.
export function mergeRows(a: DraftSnapshot, b: DraftSnapshot) {
  const sections = Array.from({ length: Math.max(a.sections.length, b.sections.length) }, (_, i) => {
    const left = a.sections[i]
    const right = b.sections[i]
    const conflict = !left || !right || left.kind !== right.kind || left.text !== right.text ||
      (left.chords ?? []).join() !== (right.chords ?? []).join() || !sameEnergy(left, right)
    return { left, right, conflict }
  })
  const x = a.alignment?.settings
  const y = b.alignment?.settings
  const tracksDiffer = !sameMelody(a.melody, b.melody) || x?.meter !== y?.meter ||
    x?.bars_per_line !== y?.bars_per_line
  return { sections, tracksDiffer }
}

export function mergePreview(a: DraftSnapshot, b: DraftSnapshot, choices: (Side | null)[], tracks: Side | null) {
  if (a.draft_id !== b.draft_id || a.revision === b.revision || !tracks ||
      choices.length !== Math.max(a.sections.length, b.sections.length) ||
      !choices.every((side): side is Side => side === 'left' || side === 'right')) return null
  const sources = { left: a, right: b }
  const sections: Section[] = []
  const positions = choices.map((side, i) => {
    const section = sources[side].sections[i]
    return section ? sections.push(section) : null
  })
  const { melody, alignment } = sources[tracks]
  return {
    positions, action: 'merge' as const, source: a.revision, merge: { right: b.revision, choices, tracks },
    expected: { sections, melody, alignment: alignment && alignSections(sections, alignment.settings) },
  }
}

// Visit continuations before forks, even when the user checked out an old
// snapshot and saved on it later. An explicit stack also handles long histories.
export function branchRows(nodes: DraftNode[]) {
  const children = new Map<number | null, DraftNode[]>()
  for (const node of nodes) {
    const list = children.get(node.parent_revision) ?? []
    list.push(node)
    children.set(node.parent_revision, list)
  }
  const rows = []
  const stack = [{ node: nodes[0], depth: 0, branch: nodes[0].revision }]
  while (stack.length) {
    const row = stack.pop()!
    rows.push(row)
    const list = children.get(row.node.revision) ?? []
    const continuation = list.find(n => !n.fork)
    for (const child of list.slice().reverse()) {
      if (child !== continuation) stack.push({ node: child, depth: row.depth + 1, branch: child.revision })
    }
    if (continuation) stack.push({ ...row, node: continuation })
  }
  return rows
}

function validAlignment(a: LyricAlignment | null) {
  if (a === null) return true
  return !!a?.settings && Object.hasOwn(meters, a.settings.meter) &&
    [1, 2, 3, 4].includes(a.settings.bars_per_line) && Array.isArray(a.lines) &&
    a.lines.every(l => l && Number.isSafeInteger(l.section) && l.section > 0 && Number.isSafeInteger(l.line) &&
      l.line > 0 && Number.isSafeInteger(l.syllables) && Number.isSafeInteger(l.delta) &&
      typeof l.flagged === 'boolean' && Array.isArray(l.bars) && l.bars.every(Number.isSafeInteger))
}

export function validSnapshot(value: unknown, id: string, revision: number): value is DraftSnapshot {
  const s = value as Partial<DraftSnapshot> | null
  return s?.draft_id === id && s.revision === revision && Array.isArray(s.sections) &&
    s.sections.every(section => typeof section?.text === 'string') && validSections(s.sections) &&
    validMelody(s.melody) && s.alignment !== undefined && validAlignment(s.alignment)
}

type Change<T> = { before?: T, after?: T, section?: number, left?: number, right?: number }
type TextChange = Change<string> & { field: 'kind' | 'line' | 'chord' | 'meter' | 'bars_per_line' }

function sequence<T>(a: T[], b: T[], key: (item: T) => string, section?: number): Change<T>[] {
  const changes: Change<T>[] = []
  for (const { left, right } of sideBySide(diffItems(a.map(key), b.map(key)))) {
    if (left?.kind === 'unchanged') continue
    changes.push({
      section, left: left?.a, right: right?.b,
      before: left?.a ? a[left.a - 1] : undefined, after: right?.b ? b[right.b - 1] : undefined,
    })
  }
  return changes
}

function alignmentRows(a: LyricAlignment | null, b: LyricAlignment | null) {
  const rows = new Map<string, Change<AlignedLine>>()
  for (const line of a?.lines ?? []) {
    rows.set(line.section + '.' + line.line, { section: line.section, left: line.line, before: line })
  }
  for (const line of b?.lines ?? []) {
    const key = line.section + '.' + line.line
    rows.set(key, { ...rows.get(key), section: line.section, right: line.line, after: line })
  }
  return [...rows.values()].filter(({ before: x, after: y }) => !x || !y ||
    x.delta !== y.delta || x.syllables !== y.syllables || x.flagged !== y.flagged ||
    x.bars.join() !== y.bars.join())
}

export function compareDrafts(a: DraftSnapshot, b: DraftSnapshot) {
  const lyrics: TextChange[] = []
  const chords: TextChange[] = []
  const settings: TextChange[] = []
  for (let i = 0; i < Math.max(a.sections.length, b.sections.length); i++) {
    const x = a.sections[i]
    const y = b.sections[i]
    const section = i + 1
    if (x?.kind !== y?.kind) lyrics.push({ section, field: 'kind', before: x?.kind, after: y?.kind })
    for (const row of sequence(x?.text.split(/\r?\n/) ?? [], y?.text.split(/\r?\n/) ?? [], v => v, section)) {
      lyrics.push({ ...row, field: 'line' })
    }
    for (const row of sequence(x?.chords ?? [], y?.chords ?? [], v => v, section)) {
      chords.push({ ...row, field: 'chord' })
    }
  }
  const melody = sequence(a.melody, b.melody, n => [n.pitch, n.start, n.end].join())
  for (const field of ['meter', 'bars_per_line'] as const) {
    const before = a.alignment?.settings[field]?.toString()
    const after = b.alignment?.settings[field]?.toString()
    if (before !== after) settings.push({ field, before, after })
  }
  return { lyrics, chords, melody, settings, lines: alignmentRows(a.alignment, b.alignment) }
}
