import type { Draft, Section, Source } from './drafts'
import type { GeneFusion } from './fusion'
import type { Language } from './language'
import type { Direction } from './producers'

export interface VersionRef {
  version_id: string
  version_number: number
}

export interface DraftReuse {
  base_draft_id: string
  genes: VersionRef | null
  fusion?: GeneFusion
  chorus: { source: VersionRef, revision: number, section_index: number } | null
}

export interface VersionReuse {
  source: VersionRef
  genes: Partial<Omit<Direction, 'title'>>
  audio_url?: string
  revision: number | null
  choruses: { section_index: number, text: string }[]
}

export interface ReuseChoice {
  genes: Pick<VersionReuse, 'source' | 'genes'> | null
  fusion?: GeneFusion
  chorus: DraftReuse['chorus']
  section?: Section
}

export interface DraftSeed {
  source: Source & { reuse: DraftReuse }
  project: { id: string, name: string }
  song: { id: string, title: string }
  section?: Section
}

export function hasMusicalFields({ genre, mood, instruments, vocals, perspective }: VersionReuse['genes']) {
  return Boolean(genre || mood || instruments?.length || vocals || perspective)
}

export function chooseReuse(genes: VersionReuse | null, lyrics: VersionReuse, index: number | null): ReuseChoice | null {
  if (genes && !hasMusicalFields(genes.genes)) return null
  if (index === null) return genes ? { genes, chorus: null } : null
  const item = lyrics.choruses.find(c => c.section_index === index)
  if (!item || lyrics.revision === null || lyrics.revision < 1) return null
  return {
    genes,
    chorus: { source: lyrics.source, revision: lyrics.revision, section_index: index },
    section: { kind: 'chorus', text: item.text },
  }
}

// Use the editor's own session and title. Never send the source's full params,
// other lyrics, job metadata or an earlier draft's ancestry as part of start.
export function seedDraft(base: Draft, choice: ReuseChoice): DraftSeed {
  const fields = { ...base.direction, ...choice.genes?.genes }
  // Keep the same five-field boundary as the server, even for legacy data.
  return structuredClone({
    source: {
      session_id: base.session_id,
      direction: {
        title: base.direction.title, genre: fields.genre, mood: fields.mood,
        instruments: fields.instruments, vocals: fields.vocals, perspective: fields.perspective,
      },
      reuse: {
        base_draft_id: base.id, genes: choice.genes?.source ?? null, chorus: choice.chorus,
        ...(choice.fusion && { fusion: choice.fusion }),
      },
    },
    project: { id: base.project_id, name: base.project_name },
    song: { id: base.song_id, title: base.song_title },
    section: choice.section,
  })
}

export const reuseCopy = {
  en: {
    open: 'Reuse', close: 'Close', load: 'Loading genes and choruses…',
    inherit: 'Inherit genes', noGenes: 'This version has no musical genes to inherit.',
    fallback: 'Other fields stay as they are in the open draft.', keep: 'Keep the open draft’s direction.',
    chorusSource: 'Chorus version', chorus: 'Chorus', section: 'Section',
    none: 'No chorus', noChorus: 'This version has no chorus.',
    create: 'Start new draft', saveFirst: 'Save your edits before starting another draft.',
    locked: 'Save once to edit the copied chorus.', back: 'Back to source draft',
    sources: 'Draft sources', genes: 'Genes', revision: 'Revision', original: 'Open source draft',
    backBase: 'Back to base draft', openBase: 'Open base draft',
  },
  zh: {
    open: '复用', close: '关闭', load: '正在读取基因和副歌…',
    inherit: '继承基因', noGenes: '此版本没有可继承的音乐基因。',
    fallback: '其余字段沿用当前打开的草稿。', keep: '保留当前打开草稿的方向。',
    chorusSource: '副歌来源版本', chorus: '副歌', section: '段落',
    none: '不复用副歌', noChorus: '此版本没有副歌。',
    create: '新建草稿', saveFirst: '请先保存当前修改，再新建草稿。',
    locked: '首次保存后即可编辑复用的副歌。', back: '返回来源草稿',
    sources: '草稿来源', genes: '基因', revision: '修订', original: '打开来源草稿',
    backBase: '返回基础草稿', openBase: '打开基础草稿',
  },
} as const

export function draftNavigationLabels({ fusion }: DraftReuse, lang: Language) {
  const copy = reuseCopy[lang]
  return fusion
    ? { back: copy.backBase, open: copy.openBase }
    : { back: copy.back, open: copy.original }
}

// Reopening only needs the stored references, even after the originals change.
export function draftSourceLabels({ genes, fusion, chorus }: DraftReuse, lang: Language) {
  const copy = reuseCopy[lang]
  const second = fusion ? ` + V${fusion.source.version_number}` : ''
  return {
    genes: genes && `${copy.genes} · V${genes.version_number}${second}`,
    chorus: chorus && `${copy.chorus} · V${chorus.source.version_number} · ${copy.section} ${chorus.section_index + 1} · ${copy.revision} ${chorus.revision}`,
  }
}
