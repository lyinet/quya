import assert from 'node:assert/strict'
import test from 'node:test'
import { destination, draftPayload, moveSection, nextSection, validSections } from '../src/drafts.ts'
import { language } from '../src/language.ts'
import { chooseReuse, draftSourceLabels, reuseCopy, seedDraft } from '../src/reuse.ts'

const base = {
  id: 'base', project_id: 'p', project_name: 'Lab', song_id: 's', song_title: 'Signal',
  session_id: 'session', version_id: 'one', version_number: 1, revision: 8,
  direction: { title: 'Toy', genre: 'pop', mood: 'bright', instruments: ['bells'], vocals: 'duet', perspective: 'we' },
  sections: [{ kind: 'verse', text: 'Source verse' }], generation_id: 'old-job',
  reuse: { base_draft_id: 'previous' },
}
const version = {
  source: { version_id: 'two', version_number: 2 },
  genes: { genre: 'folk', instruments: ['piano', '笛子'], mood: 'calm' },
  revision: null, choruses: [],
}
const lyrics = {
  source: { version_id: 'three', version_number: 3 },
  genes: { vocals: 'solo' }, revision: 4,
  choruses: [{ section_index: 0, text: 'First fixture' }, { section_index: 4, text: '  Test 2\n\n测试 🎶  ' }],
}

test('inherit available genes over the open direction without copying lyrics, a job or older ancestry', () => {
  const original = structuredClone(base)
  const seed = seedDraft(base, chooseReuse(version, version, null))
  assert.deepEqual(seed.source, {
    session_id: 'session', direction: { ...base.direction, ...version.genes },
    reuse: { base_draft_id: 'base', genes: version.source, chorus: null },
  })
  assert.equal(seed.section, undefined)
  assert.deepEqual(seed.project, { id: 'p', name: 'Lab' })
  assert.deepEqual(seed.song, { id: 's', title: 'Signal' })
  assert.notEqual(seed.source.direction, base.direction)
  assert.deepEqual(base, original)
})

test('chorus alone uses the original section index, including index zero, and keeps the open direction', () => {
  const seed = seedDraft(base, chooseReuse(null, lyrics, 0))
  assert.deepEqual(seed.source.direction, base.direction)
  assert.deepEqual(seed.source.reuse, {
    base_draft_id: 'base', genes: null, chorus: { source: lyrics.source, revision: 4, section_index: 0 },
  })
  assert.deepEqual(seed.section, { kind: 'chorus', text: 'First fixture' })
  assert.ok(validSections([seed.section]))
  assert.deepEqual(draftSourceLabels(seed.source.reuse, 'en'), {
    genes: null, chorus: 'Chorus · V3 · Section 1 · Revision 4',
  })
})

test('the draft owns its musical fields and references, and ignores non-musical data', () => {
  const manual = structuredClone(version)
  manual.genes = { ...manual.genes, title: 'Other', session_id: 'other', unknown: 42 }
  const seed = seedDraft(base, chooseReuse(manual, lyrics, 4))
  assert.deepEqual(seed.source.direction, { ...base.direction, ...version.genes })
  assert.equal(seed.source.session_id, base.session_id)
  seed.source.direction.instruments.push('drum')
  seed.source.reuse.genes.version_number = 10
  seed.source.reuse.chorus.source.version_number = 11
  assert.deepEqual(manual.genes.instruments, ['piano', '笛子'])
  assert.equal(manual.source.version_number, 2)
  assert.equal(lyrics.source.version_number, 3)
  const chorusOnly = seedDraft(base, chooseReuse(null, lyrics, 0))
  assert.notEqual(chorusOnly.source.direction.instruments, base.direction.instruments)
})

test('independent sources survive a section move and a new destination, later edits send no start', () => {
  const seed = seedDraft(base, chooseReuse(version, lyrics, 4))
  const sections = moveSection([seed.section, { kind: 'verse', text: 'New fixture' }], 0, 1)
  const first = draftPayload(sections, 0, { ...seed.source, ...destination('p', '', '', ' Second ') })
  assert.equal(first.start.song_title, 'Second')
  assert.equal(first.start.direction.vocals, 'duet')
  assert.deepEqual(first.start.reuse, {
    base_draft_id: 'base', genes: version.source,
    chorus: { source: lyrics.source, revision: 4, section_index: 4 },
  })
  assert.equal(first.sections[1], seed.section)
  assert.deepEqual(first.sections[1], { kind: 'chorus', text: '  Test 2\n\n测试 🎶  ' })
  const edited = [{ kind: 'chorus', text: 'Revision two' }]
  assert.deepEqual(draftPayload(edited, 1), { revision: 1, sections: edited })
  assert.equal(lyrics.choruses[1].text, '  Test 2\n\n测试 🎶  ')
})

test('same-version reuse works and invalid or missing selections cannot start a draft', () => {
  const both = chooseReuse(lyrics, lyrics, 4)
  assert.deepEqual(both.genes.source, both.chorus.source)
  assert.equal(chooseReuse(null, lyrics, null), null)
  assert.equal(chooseReuse({ ...version, genes: {} }, lyrics, null), null)
  assert.equal(chooseReuse({ ...version, genes: { title: 'Ignored', instruments: [] } }, lyrics, null), null)
  assert.equal(chooseReuse(version, lyrics, 1), null)
  assert.equal(chooseReuse(null, { ...lyrics, revision: null }, 0), null)
  assert.equal(chooseReuse(version, { ...lyrics, revision: 0 }, 0), null)
  assert.equal(chooseReuse(null, version, 0), null)
})

test('reopening a rewritten draft shows both saved sources in either language without fetching lyrics', () => {
  const seed = seedDraft(base, chooseReuse(version, lyrics, 4))
  const reopened = JSON.parse(JSON.stringify({
    ...base, ...seed.source, id: 'new', revision: 2, sections: [{ kind: 'verse', text: 'Changed' }],
  }))
  assert.deepEqual(draftSourceLabels(reopened.reuse, language(null)), {
    genes: 'Genes · V2', chorus: 'Chorus · V3 · Section 5 · Revision 4',
  })
  assert.deepEqual(draftSourceLabels(reopened.reuse, 'zh'), {
    genes: '基因 · V2', chorus: '副歌 · V3 · 段落 5 · 修订 4',
  })
  const next = seedDraft(reopened, chooseReuse(version, version, null))
  assert.deepEqual(next.source.reuse, { base_draft_id: 'new', genes: version.source, chorus: null })
  assert.deepEqual(draftSourceLabels(next.source.reuse, 'en'), { genes: 'Genes · V2', chorus: null })
})

test('reuse controls and provenance have complete English and Simplified Chinese copy', () => {
  assert.equal(reuseCopy[language(null)].create, 'Start new draft')
  assert.equal(reuseCopy[language('zh')].inherit, '继承基因')
  assert.deepEqual(Object.keys(reuseCopy.en).sort(), Object.keys(reuseCopy.zh).sort())
  for (const key of Object.keys(reuseCopy.en)) {
    assert.match(reuseCopy.en[key], /[A-Za-z]/)
    assert.match(reuseCopy.zh[key], /[\p{Script=Han}]/u)
  }
})

test('adding a section after a copied chorus suggests a verse, starting with a verse still suggests a chorus', () => {
  const seed = seedDraft(base, chooseReuse(null, lyrics, 0))
  assert.deepEqual(nextSection([seed.section]), { kind: 'verse', text: '' })
  assert.deepEqual(nextSection(base.sections), { kind: 'chorus', text: '' })
  assert.equal(nextSection([...base.sections, seed.section]).kind, 'verse')
})
