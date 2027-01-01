import assert from 'node:assert/strict'
import test from 'node:test'
import { destination, draftPayload } from '../src/drafts.ts'
import { fieldOptions, fieldSources, fusionCopy, geneFields, initialFusion, previewFusion } from '../src/fusion.ts'
import { generationPayload, previewNotice } from '../src/generations.ts'
import { language } from '../src/language.ts'
import { chooseReuse, draftNavigationLabels, draftSourceLabels, seedDraft } from '../src/reuse.ts'
import { comparisonReducer, emptyComparison } from '../src/versions.ts'

const base = {
  id: 'open', project_id: 'p', project_name: 'Lab', song_id: 's', song_title: 'Fixture',
  session_id: 'session', version_id: 'one', version_number: 1, revision: 4,
  direction: { title: 'Orbit', genre: 'pop', mood: 'warm', instruments: ['bells'], vocals: 'choir', perspective: 'we' },
  sections: [{ kind: 'verse', text: 'Test verse' }], generation_id: 'old', reuse: { base_draft_id: 'older' },
}
const first = {
  source: { version_id: 'three', version_number: 3 }, revision: 2,
  genes: { genre: 'folk', mood: 'calm', instruments: [' Piano ', '笛子'], vocals: 'solo', perspective: 'I' },
  choruses: [{ section_index: 0, text: 'Test chorus' }],
}
const second = {
  source: { version_id: 'two', version_number: 2 }, revision: null,
  genes: { genre: 'jazz', mood: 'bright', instruments: ['piano', 'bass', '　笛子'], vocals: 'duet', perspective: 'you' },
  choruses: [],
}
const fields = initialFusion(first, second)
const preview = (picks, a = first, b = second) => previewFusion(base.direction, a, b, picks)

test('A remains the first fusion source when B is set first, including the trimmed instrument union', () => {
  const b = comparisonReducer(emptyComparison, { side: 'B', id: 'two' })
  const pair = comparisonReducer(b, { side: 'A', id: 'three' })
  assert.deepEqual(fields, {
    genre: 'first', mood: 'second', instruments: 'merge', vocals: 'first', perspective: 'second',
  })
  const { choice, direction } = preview(fields)
  assert.deepEqual(direction, {
    title: 'Orbit', genre: 'folk', mood: 'bright', instruments: ['Piano', '笛子', 'bass'], vocals: 'solo', perspective: 'you',
  })
  assert.deepEqual([choice.genes.source.version_id, choice.fusion.source.version_id], [pair.A, pair.B])
  assert.deepEqual(preview(fields, second, first).direction.instruments, ['piano', 'bass', '笛子'])
})

test('all 243 combinations of the five fields preview exactly the direction used to start the draft', () => {
  const options = ['first', 'second', 'merge']
  for (let n = 0; n < 3 ** 5; n++) {
    const picks = Object.fromEntries(geneFields.map((key, i) => [key, options[Math.floor(n / 3 ** i) % 3]]))
    const { direction, choice } = preview(picks)
    for (const key of geneFields) {
      const a = first.genes[key]
      const b = second.genes[key]
      const merge = key === 'instruments' ? ['Piano', '笛子', 'bass'] : `${a} / ${b}`
      assert.deepEqual(direction[key], { first: a, second: b, merge }[picks[key]])
    }
    const { source } = seedDraft(base, choice)
    assert.deepEqual(source.direction, direction)
    assert.deepEqual(source.reuse.fusion.fields, picks)
  }
})

test('partial snapshots use only available choices and explicitly record fallback to the base', () => {
  const a = { ...first, genes: { genre: 'folk' } }
  const b = { ...second, genes: { vocals: 'duet', instruments: ['笛子'] } }
  const picks = initialFusion(a, b)
  assert.deepEqual(picks, { genre: 'first', mood: 'base', vocals: 'second', perspective: 'base', instruments: 'second' })
  assert.deepEqual(fieldOptions(a, b, 'genre'), ['first'])
  assert.deepEqual(fieldOptions(a, b, 'mood'), ['base'])
  const { direction, choice } = preview(picks, a, b)
  assert.deepEqual(direction, { ...base.direction, ...a.genes, ...b.genes })
  assert.deepEqual(fieldSources(a.source, choice.fusion, 'en')[1], { label: 'Mood', source: 'Base draft' })
  assert.deepEqual(fieldSources(a.source, choice.fusion, 'zh')[1], { label: '情绪', source: '基础草稿' })
  for (const change of [{ mood: 'merge' }, { vocals: 'first' }, { genre: 'base' }, { genre: 'other' }]) {
    assert.equal(preview({ ...picks, ...change }, a, b).issue, 'selection')
  }
})

test('the default preview includes both sources even if the only shared field is normally taken from one side', () => {
  const a = { ...first, genes: { mood: 'calm' } }
  const b = { ...second, genes: { mood: 'bright' } }
  assert.equal(initialFusion(a, second).mood, 'first')
  assert.equal(initialFusion(a, b).mood, 'merge')
  assert.equal(preview(initialFusion(a, b), a, b).direction.mood, 'calm / bright')
  const onlyGenre = { ...second, genes: { genre: 'jazz' } }
  assert.equal(initialFusion(first, onlyGenre).genre, 'second')
})

test('every nonempty pair of partial snapshots has a preview with both sources represented', () => {
  function subset(version, mask) {
    const entries = geneFields.flatMap((key, i) => mask & (1 << i) ? [[key, version.genes[key]]] : [])
    return { ...version, genes: Object.fromEntries(entries) }
  }
  for (let left = 1; left < 32; left++) {
    for (let right = 1; right < 32; right++) {
      const a = subset(first, left)
      const b = subset(second, right)
      const picks = initialFusion(a, b)
      const values = Object.values(picks)
      assert.ok(values.includes('merge') || (values.includes('first') && values.includes('second')))
      assert.ok(preview(picks, a, b).direction)
    }
  }
})

test('the same version, absent musical genes or incomplete picks cannot create a fusion', () => {
  assert.equal(preview(fields, first, structuredClone(first)).issue, 'sources')
  for (const source of [{ version_id: '', version_number: 2 }, { version_id: 'two', version_number: 0 },
    { version_id: 'two', version_number: 3 }, { version_id: 'three', version_number: 2 }]) {
    assert.equal(preview(fields, first, { ...second, source }).issue, 'sources')
  }
  assert.equal(preview(fields, { ...first, genes: { title: 'Ignored', instruments: [] } }).issue, 'sources')
  assert.equal(preview(fields, first, { ...second, genes: {} }).issue, 'sources')
  assert.equal(preview({ genre: 'first' }).issue, 'selection')
})

test('fusion requires exactly the five own musical choices that will be sent as JSON', () => {
  for (const key of geneFields) {
    const missing = { ...fields }
    delete missing[key]
    assert.deepEqual(preview(missing), { issue: 'selection' })
    assert.deepEqual(preview({ ...missing, title: 'first' }), { issue: 'selection' })
    const inherited = Object.assign(Object.create({ [key]: fields[key] }), missing)
    assert.deepEqual(preview(inherited), { issue: 'selection' })
    assert.deepEqual(preview(Object.assign(inherited, { title: 'first' })), { issue: 'selection' })
  }
  for (const invalid of [
    null, undefined, { ...fields, title: 'second' },
    Object.assign(Object.create({ title: 'first' }), fields),
    Object.defineProperty({ ...fields }, 'genre', { enumerable: false }),
    Object.defineProperty({ ...fields }, 'title', { value: 'first' }),
    { ...fields, [Symbol('extra')]: 'first' },
  ]) {
    assert.deepEqual(preview(invalid), { issue: 'selection' })
  }
  assert.deepEqual(preview(Object.assign(Object.create(null), fields)), preview(fields))
})

test('draft creation uses the version references and choices captured at preview time', () => {
  const a = structuredClone(first)
  const b = structuredClone(second)
  a.source.title = 'Not a version reference field'
  b.source.revision = 8
  const picks = { ...fields }
  const { direction, choice } = preview(picks, a, b)

  Object.assign(a.source, { version_id: 'four', version_number: 4 })
  Object.assign(b.source, { version_id: 'five', version_number: 5 })
  a.genes.genre = 'rock'
  b.genes.instruments.push('horn')
  Object.assign(picks, { genre: 'second', instruments: 'first', title: 'merge' })

  const { source } = seedDraft(base, choice)
  assert.deepEqual(direction, preview(fields).direction)
  assert.deepEqual(source.direction, direction)
  assert.deepEqual(source.reuse, {
    base_draft_id: base.id, genes: first.source, chorus: null,
    fusion: { source: second.source, fields },
  })
})

test('equal trimmed text appears once, and the 200 character limit counts Unicode code points', () => {
  const picks = { ...fields, genre: 'merge', mood: 'merge' }
  const a = { ...first, genes: { ...first.genes, genre: '　jazz ', mood: '🎶'.repeat(196) } }
  const b = { ...second, genes: { ...second.genes, mood: '风' } }
  const { direction } = preview(picks, a, b)
  assert.equal(direction.genre, 'jazz')
  assert.equal(direction.mood, '🎶'.repeat(196) + ' / 风')
  b.genes.mood += '雨'
  assert.deepEqual(preview(picks, a, b), { issue: 'longText', field: 'mood' })
  assert.equal(preview({ ...picks, mood: 'second' }, a, b).direction.mood, '风雨')
})

test('instrument overflow blocks creation without truncation and can be resolved by selecting one source', () => {
  const instruments = ['a', 'b', 'c', 'd', 'e', 'f', 'PIANO']
  const b = { ...second, genes: { ...second.genes, instruments } }
  assert.equal(preview(fields, first, b).direction.instruments.length, 8)
  instruments.push('g')
  assert.deepEqual(preview(fields, first, b), { issue: 'tooMany', field: 'instruments' })
  const result = preview({ ...fields, instruments: 'second' }, first, b)
  assert.deepEqual(result.direction.instruments, instruments)
  assert.notEqual(result.direction.instruments, instruments)
})

test('a fresh draft copies no job, earlier ancestry, chorus, arbitrary params or mutable references', () => {
  const a = structuredClone(first)
  Object.assign(a.genes, { title: 'Other', session_id: 'ignored', params: {} })
  const picks = { ...fields }
  const seed = seedDraft(base, preview(picks, a).choice)
  const payload = draftPayload([{ kind: 'verse', text: 'Fresh' }], 0,
    { ...seed.source, ...destination(seed.project.id, '', seed.song.id, '') })
  assert.deepEqual(payload.start, {
    session_id: 'session', project_id: 'p', song_id: 's', direction: preview(fields).direction,
    reuse: { base_draft_id: 'open', genes: first.source, chorus: null, fusion: { source: second.source, fields } },
  })
  assert.equal(seed.section, undefined)
  seed.source.direction.instruments.push('horn')
  seed.source.reuse.genes.version_number++
  seed.source.reuse.fusion.source.version_number++
  seed.source.reuse.fusion.fields.genre = 'merge'
  assert.deepEqual(a.genes.instruments, [' Piano ', '笛子'])
  assert.equal(a.source.version_number, 3)
  assert.equal(second.source.version_number, 2)
  assert.equal(picks.genre, 'first')
  assert.deepEqual(base.direction.instruments, ['bells'])
})

test('fusing V3 then V2 keeps V1 as the base for both navigation buttons', () => {
  const { reuse } = seedDraft(base, preview(fields).choice).source
  assert.equal(reuse.base_draft_id, base.id)
  assert.deepEqual(reuse.genes, first.source)
  assert.deepEqual(reuse.fusion.source, second.source)
  assert.deepEqual(draftNavigationLabels(reuse, language(null)), {
    back: 'Back to base draft', open: 'Open base draft',
  })
  assert.deepEqual(draftNavigationLabels(reuse, 'zh'), {
    back: '返回基础草稿', open: '打开基础草稿',
  })
})

test('inheritance and chorus reuse keep their source draft buttons in both languages', () => {
  const choices = [chooseReuse(second, first, null), chooseReuse(null, first, 0), chooseReuse(second, first, 0)]
  for (const choice of choices) {
    const { reuse } = seedDraft(base, choice).source
    assert.deepEqual(draftNavigationLabels(reuse, language(null)), {
      back: 'Back to source draft', open: 'Open source draft',
    })
    assert.deepEqual(draftNavigationLabels(reuse, 'zh'), {
      back: '返回来源草稿', open: '打开来源草稿',
    })
  }
})

test('reopening after an edit shows both references and field choices offline, then submits the new revision', () => {
  const { source } = seedDraft(base, preview(fields).choice)
  const edit = draftPayload([{ kind: 'verse', text: 'Edited' }], 1)
  assert.equal('start' in edit, false)
  const draft = JSON.parse(JSON.stringify({ ...source, id: 'child', revision: 2, sections: edit.sections }))
  const { genes, fusion } = draft.reuse
  assert.equal(draftSourceLabels(draft.reuse, language(null)).genes, 'Genes · V3 + V2')
  assert.equal(draftSourceLabels(draft.reuse, 'zh').genes, '基因 · V3 + V2')
  assert.deepEqual(fieldSources(genes, fusion, 'en').map(item => item.source), ['V3', 'V2', 'V3 + V2', 'V3', 'V2'])
  assert.deepEqual(fieldSources(genes, fusion, 'zh')[2], { label: '乐器', source: 'V3 + V2' })
  assert.deepEqual(generationPayload(draft), { draft_id: 'child', revision: 2, provider_profile: 'balanced' })
  assert.match(previewNotice({ mock: true, mock_reason: 'missing_key' }).mode, /Simulated provider · No provider key is configured/)
})

test('all fusion controls, field names and errors default to English and include Simplified Chinese', () => {
  assert.equal(fusionCopy[language(null)].open, 'Fuse genes')
  assert.equal(fusionCopy[language('zh')].open, '基因融合')
  assert.deepEqual(Object.keys(fusionCopy.en).sort(), Object.keys(fusionCopy.zh).sort())
  for (const key of Object.keys(fusionCopy.en)) {
    assert.match(fusionCopy.en[key], /[A-Za-z]/)
    assert.match(fusionCopy.zh[key], /\p{Script=Han}/u)
  }
})
