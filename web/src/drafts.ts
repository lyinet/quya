import type { DraftReuse } from './reuse'
import type { Direction } from './producers'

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

export interface Section {
  kind: keyof typeof kinds
  text: string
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
  project_id: string
  song_id: string
  version_id: string
  generation_id: string | null
  reuse: DraftReuse | null
  sections: Section[]
}

export const sectionLimit = 32

export function validSections(sections: Section[]) {
  return sections.length > 0 && sections.length <= sectionLimit && sections.every(({ kind, text }) =>
    Object.hasOwn(kinds, kind) && !!text.trim() && !text.includes('\0') && [...text].length <= 4000)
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

export function duplicateSection(sections: Section[], index: number): Section[] {
  if (sections.length >= sectionLimit || !Number.isInteger(index) || !sections[index]) return sections
  const result = sections.slice()
  result.splice(index + 1, 0, { ...sections[index] })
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
  let chorus = ''
  let repeats = 0
  const arranged = structureTemplates[template].map(kind => {
    const index = remaining.findIndex(section => section.kind === kind)
    if (index !== -1) {
      const [match] = remaining.splice(index, 1)
      if (kind === 'chorus' && match.text.trim()) chorus = match.text
      return match
    }
    if (kind === 'chorus' && chorus) {
      repeats++
      return { kind, text: chorus }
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
