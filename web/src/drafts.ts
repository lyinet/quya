import type { DraftReuse } from './reuse'
import type { Direction } from './producers'
import type { MelodyNote } from './melody'
import type { LyricAlignment } from './alignment'

export type DraftRoute = '/drafts' | `/drafts/${string}`

export function isDraftRoute(path: unknown): path is DraftRoute {
  return typeof path === 'string' && /^\/drafts(?:\/[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12})?$/.test(path)
}

// A cancelled popstate needs a relative history.go() back to the editor.
// The return trip lands on the same position and must not prompt again.
export function draftHistoryCorrection(current: number, next: number, mayLeave: (() => boolean) | null) {
  if (current === next || !mayLeave || mayLeave()) return 0
  return current - next
}

export const kinds = {
  intro: ['Intro', '前奏', '前奏'],
  verse: ['Verse', '主歌', '主歌'],
  pre_chorus: ['Pre-chorus', '预副歌', '預副歌'],
  chorus: ['Chorus', '副歌', '副歌'],
  bridge: ['Bridge', '桥段', '橋段'],
  outro: ['Outro', '尾声', '尾聲'],
} as const

export const energyLevels = [1, 2, 3, 4, 5] as const
export const densities = ['sparse', 'medium', 'dense'] as const
export const arrangementCues = ['space', 'pulse', 'drive', 'build', 'lift', 'drop', 'layer', 'thin'] as const
export type EnergyPlan = { level: typeof energyLevels[number], density: typeof densities[number] }
export type SectionArrangement = EnergyPlan & { cue: typeof arrangementCues[number] }

export interface Section {
  kind: keyof typeof kinds
  text: string
  chords?: string[]
  energy_plan?: EnergyPlan
  arrangement?: SectionArrangement
}

function validPoint(point: EnergyPlan, fields: number) {
  return !!point && Object.keys(point).length === fields &&
    energyLevels.includes(point.level) && densities.includes(point.density)
}

export function validEnergy({ energy_plan: plan, arrangement }: Section) {
  return (plan === undefined || validPoint(plan, 2)) &&
    (arrangement === undefined || (validPoint(arrangement, 3) && arrangementCues.includes(arrangement.cue)))
}

export function sameArrangement(a?: SectionArrangement, b?: SectionArrangement) {
  return a?.level === b?.level && a?.density === b?.density && a?.cue === b?.cue
}

export function sameEnergy(a: Section, b: Section) {
  return a.energy_plan?.level === b.energy_plan?.level && a.energy_plan?.density === b.energy_plan?.density &&
    sameArrangement(a.arrangement, b.arrangement)
}

export const chordLimit = 64
// Pitch classes above the root. Validation and fit analysis share the same vocabulary.
const qualities: Record<string, number[]> = {
  '': [0, 4, 7], maj: [0, 4, 7], M: [0, 4, 7], m: [0, 3, 7], min: [0, 3, 7],
  '5': [0, 7], '6': [0, 4, 7, 9], m6: [0, 3, 7, 9], '7': [0, 4, 7, 10],
  m7: [0, 3, 7, 10], min7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], M7: [0, 4, 7, 11],
  mMaj7: [0, 3, 7, 11], '9': [0, 4, 7, 10, 2], m9: [0, 3, 7, 10, 2], maj9: [0, 4, 7, 11, 2],
  '11': [0, 4, 7, 10, 2, 5], m11: [0, 3, 7, 10, 2, 5],
  '13': [0, 4, 7, 10, 2, 5, 9], m13: [0, 3, 7, 10, 2, 5, 9], maj13: [0, 4, 7, 11, 2, 5, 9],
  dim: [0, 3, 6], dim7: [0, 3, 6, 9], aug: [0, 4, 8], aug7: [0, 4, 8, 10],
  sus2: [0, 2, 7], sus4: [0, 5, 7], '7sus4': [0, 5, 7, 10],
  add9: [0, 4, 7, 2], madd9: [0, 3, 7, 2], m7b5: [0, 3, 6, 10],
  '7b5': [0, 4, 6, 10], '7#5': [0, 4, 8, 10], '7b9': [0, 4, 7, 10, 1], '7#9': [0, 4, 7, 10, 3],
}
const sharps = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const flats = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

// The root and optional slash bass move together. Accidentals in a quality stay put.
function parseChord(value: unknown) {
  if (typeof value !== 'string') return null
  const match = /^([A-G][#b♯♭]?)([^/]*)(?:\/([A-G][#b♯♭]?))?$/.exec(value)
  return match && Object.hasOwn(qualities, match[2]) ? match : null
}

function pitchClass(note: string) {
  const offset = !note[1] ? 0 : '#♯'.includes(note[1]) ? 1 : -1
  return (sharps.indexOf(note[0]) + offset + 12) % 12
}

export function chordParts(chord: string) {
  const parts = parseChord(chord)
  if (!parts) throw new RangeError('Invalid chord')
  const [, root, quality, bass] = parts
  return { root, quality, bass, bassPitch: pitchClass(bass ?? root) }
}

export function chordTones(chord: string) {
  const { root, quality, bass } = chordParts(chord)
  const tones = new Set(qualities[quality].map(n => (n + pitchClass(root)) % 12))
  if (bass) tones.add(pitchClass(bass))
  return tones
}

// Enharmonic spelling and quality aliases do not change the accompaniment.
// Keep root and bass distinct even when two chords share the same pitch set.
export function sameHarmony(a: string, b: string) {
  const left = parseChord(a)
  const right = parseChord(b)
  if (!left || !right) return false
  const [, rootA, qualityA, bassA = rootA] = left
  const [, rootB, qualityB, bassB = rootB] = right
  const x = qualities[qualityA]
  const y = qualities[qualityB]
  return pitchClass(rootA) === pitchClass(rootB) && pitchClass(bassA) === pitchClass(bassB) &&
    x.length === y.length && x.every(interval => y.includes(interval))
}

export function validChords(chords: unknown) {
  return Array.isArray(chords) && chords.length <= chordLimit && chords.every(c => parseChord(c))
}

export function transposeChord(chord: string, semitones: number) {
  const parts = parseChord(chord)
  if (!parts || !Number.isSafeInteger(semitones)) throw new RangeError('Invalid chord or interval')
  const step = semitones % 12
  if (!step) return chord
  const shift = (note: string) => {
    const pitch = (pitchClass(note) + step + 12) % 12
    return (step > 0 ? sharps : flats)[pitch]
  }
  const [, root, quality, bass] = parts
  return shift(root) + quality + (bass ? '/' + shift(bass) : '')
}

export function transposeSections(sections: Section[], step: number) {
  return sections.map(s => s.chords?.length
    ? { ...s, chords: s.chords.map(chord => transposeChord(chord, step)) } : s)
}

export interface Source {
  session_id: string
  direction: Direction
  reuse?: DraftReuse | null
}

export interface DraftSummary {
  id: string
  project_name: string
  song_title: string
  version_number: number
}

export interface Draft extends DraftSummary, Source {
  revision: number
  head_revision?: number
  project_id: string
  song_id: string
  version_id: string
  generation_id: string | null
  reuse: DraftReuse | null
  sections: Section[]
  review_counts?: { sections: number[], orphaned: number }
  melody?: MelodyNote[]
  alignment?: LyricAlignment | null
}

export const sectionLimit = 32

export function validSections(sections: Section[]) {
  return sections.length > 0 && sections.length <= sectionLimit && sections.every(section => {
    const { kind, text, chords } = section
    return Object.hasOwn(kinds, kind) && !!text.trim() && !text.includes('\0') && [...text].length <= 4000 &&
      (chords === undefined || validChords(chords)) && validEnergy(section)
  })
}

export function nextSection(sections: Section[]): Section {
  const addChorus = sections.length === 1 && sections[0].kind !== 'chorus'
  return { kind: addChorus ? 'chorus' : 'verse', text: '' }
}

export function moveSection<T>(items: T[], index: number, step: -1 | 1): T[] {
  if (!Number.isInteger(index) || index < 0 || index >= items.length ||
      index + step < 0 || index + step >= items.length) return items
  const result = items.slice()
  const [moving] = result.splice(index, 1)
  result.splice(index + step, 0, moving)
  return result
}

function copySection(section: Section): Section {
  return section.chords ? { ...section, chords: section.chords.slice() } : { ...section }
}

export function duplicateSection(sections: Section[], index: number): Section[] {
  if (sections.length >= sectionLimit || !Number.isInteger(index) || !sections[index]) return sections
  const result = sections.slice()
  result.splice(index + 1, 0, copySection(sections[index]))
  return result
}

export const structureTemplates = {
  alternating: ['verse', 'chorus', 'verse', 'chorus'],
  pop: ['verse', 'pre_chorus', 'chorus', 'verse', 'pre_chorus', 'chorus', 'bridge', 'chorus'],
  aaba: ['verse', 'verse', 'bridge', 'verse'],
} as const satisfies Record<string, readonly Section['kind'][]>
export type StructureTemplate = keyof typeof structureTemplates

// Keep original objects, including the read-only chorus of a reused draft.
// Never overwrite an authored slot, even if the author left it blank.
export function planStructure(sections: Section[], template: StructureTemplate) {
  const remaining = sections.slice()
  let chorus: Section | undefined
  let repeats = 0
  const arranged = structureTemplates[template].map(kind => {
    const index = remaining.findIndex(section => section.kind === kind)
    if (index !== -1) {
      const [match] = remaining.splice(index, 1)
      if (kind === 'chorus' && match.text.trim()) chorus = match
      return match
    }
    if (kind === 'chorus' && chorus) {
      repeats++
      return copySection(chorus)
    }
    return { kind, text: '' }
  })
  const result = [...arranged, ...remaining]
  const count = result.length
  const unchanged = count === sections.length && result.every((s, i) => s === sections[i])
  return {
    count, repeats, extra: remaining.length, unchanged,
    sections: count <= sectionLimit ? result : null,
  }
}

export function destination(project: string, name: string, song: string, title: string) {
  if (!project) return { project_name: name.trim(), song_title: title.trim() }
  return song ? { project_id: project, song_id: song } : { project_id: project, song_title: title.trim() }
}

export function draftPayload(sections: Section[], revision: number, start?: Source & ReturnType<typeof destination>) {
  return start ? { revision, sections, start } : { revision, sections }
}
