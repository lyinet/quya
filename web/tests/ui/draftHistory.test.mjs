import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act, DraftEditor, h, mount, RequestError } from './render.mjs'
import { alignSections } from '../../src/alignment.ts'
import { draftHistoryCopy } from '../../src/draftHistoryCopy.ts'
import { chordFitCopy } from '../../src/chordFitCopy.ts'

const require = createRequire(import.meta.url)
const { branchRows, compareDrafts, validNodes, validSnapshot } = require('../../src/draftHistory.ts')
const first = {
  draft_id: 'draft', revision: 1,
  sections: [{ kind: 'verse', text: '星光\n山', chords: ['C', 'G'] }],
  melody: [{ pitch: 60, start: 0, end: 4 }, { pitch: 67, start: 8, end: 12 }],
}
const second = {
  draft_id: 'draft', revision: 2,
  sections: [{ kind: 'chorus', text: '星光\n河流', chords: ['C', 'Dm', 'G'] }],
  melody: [{ pitch: 62, start: 0, end: 3 }, { pitch: 64, start: 4, end: 6 }, first.melody[1]],
}
first.alignment = alignSections(first.sections, { meter: '4/4', bars_per_line: 1 })
second.alignment = alignSections(second.sections, { meter: '3/4', bars_per_line: 2 })
const third = { ...first, revision: 3, melody: [], alignment: null }
const node = (revision, parent_revision, fork = false) => ({ revision, parent_revision, fork })
const tree = [node(1, null), node(2, 1), node(3, 1, true)]

test('draft history orders continuations and nested branches and rejects invalid trees and snapshots', () => {
  const nodes = [...tree, node(4, 3), node(6, 1), node(7, 2), node(8, 3, true)]
  assert.ok(validNodes(nodes))
  assert.deepEqual(branchRows(nodes).map(r => [r.node.revision, r.depth, r.branch]), [
    [1, 0, 1], [2, 0, 1], [7, 0, 1], [3, 1, 3], [4, 1, 3], [8, 2, 8], [6, 1, 6],
  ])
  for (const invalid of [[], null, [node(1, 1)], [node(1, null, true)], [...tree, node(4, 9)],
    [...tree, node(2, 1)]]) assert.equal(validNodes(invalid), false)
  assert.ok(validSnapshot(first, 'draft', 1))
  for (const bad of [second, null, { ...first, draft_id: 'other' }, { ...first, melody: [{}] },
    { ...first, alignment: {} }, { ...first, sections: [null] }]) assert.equal(validSnapshot(bad, 'draft', 1), false)
})

test('draft history compares all four tracks by item with insertions, removals, null alignment and unchanged tails', () => {
  const diff = compareDrafts(first, second)
  assert.deepEqual(diff.lyrics, [
    { field: 'kind', section: 1, before: 'verse', after: 'chorus' },
    { field: 'line', section: 1, left: 2, right: 2, before: '山', after: '河流' },
  ])
  assert.deepEqual(diff.chords, [
    { field: 'chord', section: 1, left: undefined, right: 2, before: undefined, after: 'Dm' },
  ])
  assert.deepEqual(diff.melody, [
    { left: 1, right: 1, section: undefined, before: first.melody[0], after: second.melody[0] },
    { left: undefined, right: 2, section: undefined, before: undefined, after: second.melody[1] },
  ])
  assert.deepEqual(diff.settings, [
    { field: 'meter', before: '4/4', after: '3/4' },
    { field: 'bars_per_line', before: '1', after: '2' },
  ])
  assert.deepEqual(diff.lines, [1, 2].map(n => ({
    section: 1, left: n, right: n, before: first.alignment.lines[n - 1], after: second.alignment.lines[n - 1],
  })))
  const reverse = compareDrafts(second, first)
  assert.deepEqual(reverse.chords.map(r => [r.left, r.before, r.after]), [[2, 'Dm', undefined]])
  const removed = compareDrafts(first, third)
  assert.deepEqual(removed.melody.map(r => r.before), first.melody)
  assert.deepEqual(removed.lines.map(r => r.after), [undefined, undefined])
  assert.deepEqual(removed.settings.map(r => r.after), [undefined, undefined])
  assert.deepEqual(compareDrafts(first, structuredClone(first)), {
    lyrics: [], chords: [], melody: [], settings: [], lines: [],
  })
})

test('draft branches and chord fit ship matching English, Simplified and Traditional Chinese labels', () => {
  for (const copy of [draftHistoryCopy, chordFitCopy]) {
    assert.deepEqual(Object.keys(copy), ['en', 'zh', 'zh-Hant'])
    for (const [lang, entries] of Object.entries(copy)) {
      assert.deepEqual(Object.keys(entries).sort(), Object.keys(copy.en).sort())
      for (const label of Object.values(entries)) {
        assert.ok(label.trim())
        if (lang !== 'en') assert.match(label, /\p{Script=Han}/u)
      }
    }
  }
})

function fixture(t) {
  const view = mount(t)
  const snapshots = [first, second, third]
  const nodes = tree.slice()
  const root = '/api/drafts/draft'
  const log = []
  const state = {}
  const base = {
    id: 'draft', project_id: 'project', song_id: 'song', version_id: 'version', version_number: 1,
    song_title: 'Synthetic', project_name: 'Test', generation_id: null, reuse: null,
    session_id: 'session', direction: { title: 'Fixture', genre: 'folk' },
  }
  let saved = { ...base, ...third, head_revision: 3 }
  async function api(path, { method, body } = {}) {
    if (path === root + '/history' && !method) return nodes.slice()
    if (path.startsWith(root + '/history/')) {
      const item = snapshots.find(s => s.revision === Number(path.split('/').at(-1)))
      return state.wrongSource ? first : item
    }
    if (path === root + '/history' && method === 'POST') {
      const data = JSON.parse(body)
      log.push(data)
      const { action, source, revision } = data
      assert.equal(revision, saved.revision)
      const item = snapshots.find(s => s.revision === source)
      const fork = action === 'fork'
      const next = { ...base, ...item, revision: revision + 1, head_revision: fork ? revision + 1 : source }
      if (state.respond) return state.respond(next)
      if (fork) {
        snapshots.push({ ...item, revision: revision + 1 })
        nodes.push(node(revision + 1, source, true))
      }
      saved = next
      return saved
    }
    if (path === root && method === 'PUT') {
      const data = JSON.parse(body)
      log.push(data)
      assert.equal(data.revision, saved.revision)
      const revision = saved.revision + 1
      const item = { draft_id: 'draft', revision, sections: data.sections, melody: data.melody ?? [],
        alignment: data.alignment ? alignSections(data.sections, data.alignment) : null }
      snapshots.push(item)
      nodes.push(node(revision, saved.head_revision))
      saved = { ...base, ...item, head_revision: revision }
      return saved
    }
    if (path === '/api/generations/queue') return { queued_count: 0, queue_version: 0 }
    if (path === '/api/providers/status') return { revision: 1, providers: [] }
    return []
  }
  const render = () => view.render(h(DraftEditor, { api, draft: saved, navigate: assert.fail }))
  const choose = (label, value) => act(async () => {
    const select = view.container.findAll('SELECT').find(el => el.getAttribute('aria-label') === label)
    assert.ok(select, label)
    select.value = String(value)
    select.emit('change')
  })
  const text = () => view.container.findAll('TEXTAREA')[0]
  const edit = value => act(async () => { text().value = value; text().emit('input') })
  const save = () => act(async () => view.button('Save draft').closest('FORM').emit('submit'))
  const table = label => view.container.findAll('TABLE').find(el => el.getAttribute('aria-label') === label)
  return { ...view, choose, text, save, edit, snapshots, nodes, state, log, render, table, close: () => view.render(null) }
}

test('draft branches compare two noncurrent snapshots in either direction and localize the result', async t => {
  const { render, click, choose, table, button, log } = fixture(t)
  await render()
  await click('Draft branches')
  await choose('Second version', 2)
  await click('Compare drafts')
  assert.deepEqual(table('Lyrics').findAll('TD').map(el => el.textContent), ['Verse', 'Chorus', '2 · 山', '2 · 河流'])
  assert.deepEqual(table('Chords').findAll('TD').map(el => el.textContent), ['—', '2 · Dm'])
  assert.deepEqual(table('Melody').findAll('TD').map(el => el.textContent),
    ['1 · C4 · Ticks 0–4', '1 · D4 · Ticks 0–3', '—', '2 · E4 · Ticks 4–6'])
  assert.match(table('Alignment').textContent, /4\/43\/4/)
  assert.match(table('Alignment').textContent, /Syllables 2 · Bars \[2, 0\] · Δ -4 · Flagged/)
  await choose('First version', 2)
  assert.equal(table('Lyrics'), undefined)
  assert.notEqual(button('Compare drafts').getAttribute('disabled'), null)
  await choose('Second version', 1)
  await choose('Draft history language', 'zh')
  await click('对比草稿')
  assert.deepEqual(table('和弦').findAll('TD').map(el => el.textContent), ['2 · Dm', '—'])
  await choose('草稿历史语言', 'zh-TW')
  assert.ok(button('設為目前版本 R1'))
  assert.match(table('對齊').textContent, /每行小節數/)
  assert.deepEqual(log, [])
})

test('draft branches fork from history, switch current, save a child and reopen every snapshot', async t => {
  const { render, close, click, edit, save, text, button, log, container, nodes, snapshots } = fixture(t)
  await render()
  await click('Draft branches')
  assert.notEqual(button('Set as current R3').getAttribute('disabled'), null)
  await click('Fork from R2')
  assert.equal(text().value ?? text().defaultValue, second.sections[0].text)
  assert.match(container.textContent, /Current · R4/)
  assert.match(container.textContent, /Branch R4From R2/)
  await click('Chord & melody fit')
  assert.match(container.textContent, /Note 2 · E4/)
  await click('Set as current R1')
  assert.match(container.textContent, /Current · R1/)
  await edit('Synthetic edit')
  assert.notEqual(button('Fork from R3').getAttribute('disabled'), null)
  assert.notEqual(button('Set as current R3').getAttribute('disabled'), null)
  await save()
  assert.deepEqual(log, [
    { action: 'fork', revision: 3, source: 2 }, { action: 'switch', revision: 4, source: 1 },
    { revision: 5, sections: [{ ...first.sections[0], text: 'Synthetic edit' }],
      melody: first.melody, alignment: first.alignment.settings },
  ])
  assert.deepEqual(nodes, [...tree, node(4, 2, true), node(6, 1)])
  assert.deepEqual(snapshots.slice(0, 4), [first, second, third, { ...second, revision: 4 }])
  await click('Set as current R3')
  await close()
  await render()
  await click('Draft branches')
  assert.match(container.textContent, /Current · R3/)
  for (const n of [1, 2, 3, 4, 6]) assert.ok(button('Fork from R' + n))
  assert.ok(button('Add bar & syllable alignment'))
  await click('Set as current R6')
  assert.equal(text().value ?? text().defaultValue, 'Synthetic edit')
  assert.deepEqual(log.at(-1), { action: 'switch', revision: 7, source: 6 })
})

test('draft branches reject stale replies, mismatched snapshots, wrong heads and altered tracks', async t => {
  const { render, click, state, container, text, log } = fixture(t)
  await render()
  await click('Draft branches')
  state.wrongSource = true
  await click('Fork from R2')
  assert.equal(log.length, 0)
  state.wrongSource = false
  state.respond = next => ({ ...next, melody: undefined, alignment: undefined })
  await click('Fork from R3')
  assert.match(container.textContent, /Could not confirm the selected version/)
  assert.match(container.textContent, /Current · R3/)
  for (const bad of [{ head_revision: 1 }, { revision: 3 }, { id: 'other' }, { sections: first.sections },
    { melody: [] }, { alignment: null }]) {
    state.respond = next => ({ ...next, ...bad })
    await click('Fork from R2')
    assert.match(container.textContent, /Could not confirm the selected version/)
    assert.match(container.textContent, /Current · R3/)
    assert.equal(text().value ?? text().defaultValue, first.sections[0].text)
  }
  state.respond = () => { throw new RequestError('Stale', '已变更', 409) }
  await click('Set as current R1')
  assert.match(container.textContent, /This draft has changed/)
})
