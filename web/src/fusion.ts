import type { Language } from './language'
import type { Direction } from './producers'
import type { ReuseChoice, VersionRef, VersionReuse } from './reuse'

export const geneFields = ['genre', 'mood', 'instruments', 'vocals', 'perspective'] as const
type Field = typeof geneFields[number]
type GeneChoice = 'first' | 'second' | 'merge' | 'base'
export type FusionFields = Record<Field, GeneChoice>

export interface GeneFusion {
  source: VersionRef
  fields: FusionFields
}

export const fusionCopy = {
  en: {
    open: 'Fuse genes', close: 'Close fusion', load: 'Loading musical genes…',
    genre: 'Genre', mood: 'Mood', instruments: 'Instruments', vocals: 'Vocals', perspective: 'Perspective',
    merge: 'Merge', base: 'Base draft', preview: 'Fusion preview', create: 'Start fused draft',
    hint: 'Version A becomes the parent when saved to this song. The new draft starts with blank lyrics.',
    sources: 'Choose two different versions with musical genes.',
    selection: 'Choose an available source for each field.',
    longText: 'Merged text exceeds 200 characters. Choose one version for this field.',
    tooMany: 'Merging would give more than 8 instruments. Choose one version.',
    origin: 'Field sources',
  },
  zh: {
    open: '基因融合', close: '关闭融合', load: '正在读取音乐基因…',
    genre: '曲风', mood: '情绪', instruments: '乐器', vocals: '演唱', perspective: '视角',
    merge: '合并', base: '基础草稿', preview: '融合预览', create: '用融合方向新建草稿',
    hint: '保存到同曲时，A 为父版本。新草稿的歌词为空。',
    sources: '请选择两个不同且含有音乐基因的版本。',
    selection: '请为每项字段选择可用的来源。',
    longText: '合并后超过 200 个字符，请为此项选择单个版本。',
    tooMany: '合并后超过 8 件乐器，请为乐器选择单个版本。',
    origin: '各字段来源',
  },
} as const

export function compareGenes(a: VersionReuse['genes'], b: VersionReuse['genes']) {
  return geneFields.map(key => {
    const left = a[key]
    const right = b[key]
    // Compare list entries before formatting. A name may itself contain a comma.
    const same = Array.isArray(left) && Array.isArray(right)
      ? left.length === right.length && left.every((value, index) => value === right[index])
      : left === right
    return { key, left, right, same }
  })
}

// Missing fields on legacy/manual versions only fall back to the open draft
// when neither source can supply them.
export function fieldOptions(first: VersionReuse, second: VersionReuse, key: Field): GeneChoice[] {
  const a = first.genes[key]?.length
  const b = second.genes[key]?.length
  if (a && b) return ['first', 'second', 'merge']
  return [a ? 'first' : b ? 'second' : 'base']
}

export function initialFusion(first: VersionReuse, second: VersionReuse): FusionFields {
  function prefer(key: Field, pick: GeneChoice) {
    const options = fieldOptions(first, second, key)
    return options.includes(pick) ? pick : options[0]
  }
  const fields: FusionFields = {
    genre: prefer('genre', 'first'), mood: prefer('mood', 'second'),
    instruments: prefer('instruments', 'merge'), vocals: prefer('vocals', 'first'),
    perspective: prefer('perspective', 'second'),
  }
  // A partial snapshot may only have a value in the other version's
  // preferred row. Include it in the initial preview wherever possible.
  const picks = Object.values(fields)
  if (!picks.includes('merge')) {
    const missing = !picks.includes('first') ? 'first' : !picks.includes('second') ? 'second' : null
    if (missing) {
      const shared = geneFields.find(key => fieldOptions(first, second, key).includes('merge'))
      if (shared) fields[shared] = picks.filter(pick => pick !== 'base').length === 1 ? 'merge' : missing
    }
  }
  return fields
}

// Match Rust str::trim and eq_ignore_ascii_case, independent of UI language.
function trim(value: string) {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
}

function mergeInstruments(first: string[], second: string[]) {
  const names = new Map<string, string>()
  for (const name of [...first, ...second].map(trim)) {
    const key = name.replace(/[A-Z]/g, c => c.toLowerCase())
    if (!names.has(key)) names.set(key, name)
  }
  return [...names.values()]
}

type Preview =
  | { issue: 'sources' | 'selection' }
  | { issue: 'longText' | 'tooMany', field: Field }
  | { direction: Direction, choice: ReuseChoice }

function snapshotSource({ source, genes }: VersionReuse): VersionRef | null {
  const { version_id, version_number } = source
  if (!version_id || !Number.isInteger(version_number) || version_number < 1
    || !geneFields.some(key => genes[key]?.length)) return null
  return { version_id, version_number }
}

// Rust FusionFields rejects unknown keys. Only own, enumerable choices survive JSON.
function snapshotFields(fields: FusionFields): FusionFields | null {
  if (!fields || typeof fields !== 'object') return null
  const prototype = Object.getPrototypeOf(fields)
  if (prototype !== Object.prototype && prototype !== null) return null
  if (Reflect.ownKeys(fields).length !== geneFields.length
    || !geneFields.every(key => Object.prototype.propertyIsEnumerable.call(fields, key))) return null
  return { ...fields }
}

export function previewFusion(base: Direction, first: VersionReuse, second: VersionReuse, fields: FusionFields): Preview {
  const firstSource = snapshotSource(first)
  const secondSource = snapshotSource(second)
  if (!firstSource || !secondSource || firstSource.version_id === secondSource.version_id
    || firstSource.version_number === secondSource.version_number) {
    return { issue: 'sources' }
  }
  const picks = snapshotFields(fields)
  if (!picks) return { issue: 'selection' }
  const a = first.genes
  const b = second.genes
  const { genre, mood, instruments, vocals, perspective } = base
  const genes = { genre, mood, instruments: [...instruments], vocals, perspective }
  for (const key of geneFields) {
    const pick = picks[key]
    if (!fieldOptions(first, second, key).includes(pick)) return { issue: 'selection' }
    if (pick === 'base') continue
    const selected = pick === 'first' ? a : b
    if (key === 'instruments') {
      genes.instruments = pick === 'merge'
        ? mergeInstruments(a.instruments!, b.instruments!) : [...selected.instruments!]
      if (genes.instruments.length > 8) return { issue: 'tooMany', field: key }
    } else if (pick === 'merge') {
      const left = trim(a[key]!)
      const right = trim(b[key]!)
      genes[key] = left === right ? left : `${left} / ${right}`
      if ([...genes[key]].length > 200) return { issue: 'longText', field: key }
    } else {
      genes[key] = selected[key]!
    }
  }
  return {
    direction: { title: base.title, ...genes },
    choice: { genes: { source: firstSource, genes }, fusion: { source: secondSource, fields: picks }, chorus: null },
  }
}

export function fieldSources(first: VersionRef, fusion: GeneFusion, lang: Language) {
  const copy = fusionCopy[lang]
  const a = `V${first.version_number}`
  const b = `V${fusion.source.version_number}`
  const labels = { first: a, second: b, merge: `${a} + ${b}`, base: copy.base }
  return geneFields.map(key => ({ label: copy[key], source: labels[fusion.fields[key]] }))
}
