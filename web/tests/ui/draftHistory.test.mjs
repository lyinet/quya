import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act, DraftEditor, h, mount, RequestError } from './render.mjs'
import { alignSections } from '../../src/alignment.ts'
import { draftHistoryCopy } from '../../src/draftHistoryCopy.ts'
import { chordFitCopy } from '../../src/chordFitCopy.ts'

const require = createRequire(import.meta.url)
const { branchRows, compareDrafts, mergePreview, mergeRows, validNodes, validSnapshot } = require('../../src/draftHistory.ts')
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

function fixture(t, snapshots = [first, second, third]) {
  const view = mount(t)
  const nodes = tree.slice()
  const root = '/api/drafts/draft'
  const log = []
  const state = {}
  const base = {
    id: 'draft', project_id: 'project', song_id: 'song', version_id: 'version', version_number: 1,
    song_title: 'Synthetic', project_name: 'Test', generation_id: null, reuse: null,
    session_id: 'session', direction: { title: 'Fixture', genre: 'folk' },
  }
  let saved = { ...base, ...snapshots[2], head_revision: 3 }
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
      let item = snapshots.find(s => s.revision === source)
      if (action === 'merge') {
        const { right, choices, tracks, confirmed } = data.merge
        assert.equal(confirmed, true)
        const sources = { left: item, right: snapshots.find(s => s.revision === right) }
        const sections = choices.map((side, i) => sources[side].sections[i]).filter(Boolean)
        const { melody, alignment } = sources[tracks]
        item = { draft_id: 'draft', sections, melody, alignment: alignment && alignSections(sections, alignment.settings) }
      }
      const fork = action !== 'switch'
      const next = { ...base, ...item, revision: revision + 1, head_revision: fork ? revision + 1 : source }
      if (state.respond) return state.respond(next)
      if (fork) {
        snapshots.push({ ...item, revision: revision + 1 })
        nodes.push({ ...node(revision + 1, source, true), ...(data.merge && { merge_revision: data.merge.right }) })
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

function mergePair() {
  const common = { kind: 'verse', text: 'Same opening' }
  const left = { ...second, sections: [
    common, { kind: 'verse', text: 'Left line', chords: ['F', 'G'] },
    { kind: 'chorus', text: 'Shared words', chords: ['C'] },
  ] }
  left.alignment = alignSections(left.sections, second.alignment.settings)
  const right = { ...third, sections: [
    { ...common, chords: [] }, { kind: 'bridge', text: 'Right line', chords: ['Dm'] },
    { kind: 'chorus', text: 'Shared words', chords: ['G'] }, { kind: 'outro', text: '尾声' },
  ] }
  return [left, right]
}

test('draft merge pairs by position, handles missing sections, chords and settings, and checks both parents', () => {
  const [a, b] = mergePair()
  assert.deepEqual(mergeRows(a, b).sections.map(row => row.conflict), [false, true, true, true])
  const typeOnly = { ...a, sections: [{ ...a.sections[0], kind: 'chorus' }, ...a.sections.slice(1)] }
  assert.ok(mergeRows(a, typeOnly).sections[0].conflict)
  assert.equal(mergeRows(a, typeOnly).tracksDiffer, false)
  assert.equal(mergeRows(a, { ...a, alignment: null }).tracksDiffer, true)
  assert.equal(mergeRows(a, { ...a, melody: [] }).tracksDiffer, true)
  const choices = ['left', 'right', 'left', 'left']
  const result = mergePreview(a, b, choices, 'right')
  assert.deepEqual(result.expected, { sections: [a.sections[0], b.sections[1], a.sections[2]], melody: [], alignment: null })
  assert.deepEqual(mergePreview(b, a, choices, 'left').expected.sections.at(-1), b.sections[3])
  assert.equal(mergePreview(a, b, choices, null), null)
  assert.equal(mergePreview(a, b, ['left', null, 'right', 'left'], 'left'), null)
  assert.equal(mergePreview(a, b, choices.slice(1), 'left'), null)
  assert.equal(mergePreview(a, a, choices.slice(1), 'left'), null)
  assert.equal(mergePreview(a, { ...b, draft_id: 'other' }, choices, 'left'), null)
  const merged = { ...node(4, 2, true), merge_revision: 3 }
  assert.ok(validNodes([...tree, merged]))
  for (const bad of [{ fork: false }, { merge_revision: 2 }, { merge_revision: 4 }, { merge_revision: 9 }]) {
    assert.equal(validNodes([...tree, { ...merged, ...bad }]), false)
  }
})

test('draft merge reviews conflicts, confirms one new snapshot and reopens both original branches', async t => {
  const [left, right] = mergePair()
  const original = structuredClone([first, left, right])
  const { render, click, button, choose, close, nodes, snapshots, log, container } = fixture(t, [first, left, right])
  await render()
  await click('Draft branches')
  await choose('First version', 2)
  await click('Merge sections')
  assert.equal(container.findAll('LEGEND').filter(el => el.textContent.includes('Conflict')).length, 4)
  assert.match(container.textContent, /Choices left · 4/)
  assert.match(container.textContent, /No section here/)
  assert.equal(button('Section 1 · Left · R2').getAttribute('aria-pressed'), 'true')
  assert.notEqual(button('Review merge').getAttribute('disabled'), null)
  await click('Section 2 · Right · R3')
  await click('Section 3 · Left · R2')
  await click('Section 4 · Left · R2')
  assert.notEqual(button('Review merge').getAttribute('disabled'), null)
  await click('Melody and alignment · Left · R2')
  await click('Review merge')
  const review = () => container.findAll('SECTION').find(el => el.getAttribute('aria-label') === 'Merge sections').textContent
  assert.match(review(), /Right line/)
  assert.doesNotMatch(review(), /Left line|尾声/)
  await click('Edit choices')
  await click('Section 4 · Right · R3')
  await click('Review merge')
  assert.match(review(), /尾声/)
  assert.match(review(), /Both sources stay unchanged/)
  assert.deepEqual(log, [])
  await click('Confirm merge')
  assert.deepEqual(log, [{ action: 'merge', source: 2, revision: 3, merge: {
    right: 3, choices: ['left', 'right', 'left', 'right'], tracks: 'left', confirmed: true,
  } }])
  const sections = [left.sections[0], right.sections[1], left.sections[2], right.sections[3]]
  assert.deepEqual(snapshots[3], { draft_id: 'draft', revision: 4, sections, melody: left.melody,
    alignment: alignSections(sections, left.alignment.settings) })
  assert.deepEqual(snapshots.slice(0, 3), original)
  assert.deepEqual(nodes, [...tree, { ...node(4, 2, true), merge_revision: 3 }])
  assert.match(container.textContent, /Current · R4/)
  assert.match(container.textContent, /Merged from R2 \+ R3/)
  await close()
  await render()
  await click('Draft branches')
  const lyrics = () => container.findAll('TEXTAREA').map(el => el.value ?? el.defaultValue)
  assert.deepEqual(lyrics(), sections.map(s => s.text))
  for (const item of [left, right, snapshots[3]]) {
    await click('Set as current R' + item.revision)
    assert.deepEqual(lyrics(), item.sections.map(s => s.text))
  }
  assert.deepEqual(snapshots.slice(0, 3), original)
  assert.equal(snapshots.length, 4)
})

test('draft merge renumbers kept sections after an omission and locks confirmation while posting', async t => {
  const [, right] = mergePair()
  const left = { ...right, revision: 2, sections: right.sections.slice(0, 1) }
  const { render, choose, click, button, container, state, log } = fixture(t, [first, left, right])
  await render()
  await click('Draft branches')
  await choose('First version', 2)
  await click('Merge sections')
  await click('Section 2 · Left · R2')
  await click('Section 3 · Right · R3')
  await click('Section 4 · Right · R3')
  await click('Review merge')
  const review = container.findAll('SECTION').find(el => el.getAttribute('aria-label') === 'Merge sections')
  assert.match(review.textContent, /Source section 2 · Omitted/)
  assert.match(review.textContent, /Section 2 · Right · R3 · Source section 3/)
  assert.match(review.textContent, /Section 3 · Right · R3 · Source section 4/)
  let finish
  state.respond = () => new Promise(resolve => { finish = resolve })
  await click('Confirm merge')
  for (const label of ['Confirm merge', 'Edit choices', 'Cancel merge']) {
    assert.notEqual(button(label).getAttribute('disabled'), null, label)
  }
  await act(async () => finish(null))
  assert.equal(log.length, 1)
  assert.equal(button('Edit choices').getAttribute('disabled'), null)
})

test('draft merge localizes, cancels, resets changed sources and blocks unsaved edits', async t => {
  const { render, click, choose, button, container, edit, log } = fixture(t)
  await render()
  await click('Draft branches')
  await choose('First version', 3)
  assert.notEqual(button('Merge sections').getAttribute('disabled'), null)
  await choose('First version', 1)
  await choose('Draft history language', 'zh')
  await click('按段落合并')
  await click('旋律和对齐 · 左侧 · R1')
  await click('预览合并结果')
  await choose('草稿历史语言', 'zh-TW')
  assert.match(container.textContent, /兩個來源版本保持不變/)
  await click('取消合併')
  assert.doesNotMatch(container.textContent, /確認合併/)
  await click('按段落合併')
  await click('旋律與對齊 · 左側 · R1')
  await click('預覽合併結果')
  await choose('第二個版本', 2)
  assert.doesNotMatch(container.textContent, /確認合併/)
  await click('按段落合併')
  assert.match(container.textContent, /待選擇 · 2/)
  await click('段落 1 · 右側 · R2')
  await click('旋律與對齊 · 左側 · R1')
  await click('預覽合併結果')
  await edit('Local change')
  assert.notEqual(button('確認合併').getAttribute('disabled'), null)
  assert.deepEqual(log, [])
})

test('draft merge refuses mismatched receipts and reports a stale write without replacing the editor', async t => {
  const { render, click, choose, state, container, text, snapshots } = fixture(t)
  await render()
  await click('Draft branches')
  await choose('First version', 2)
  await click('Merge sections')
  await click('Section 1 · Left · R2')
  await click('Melody and alignment · Left · R2')
  await click('Review merge')
  for (const bad of [{ head_revision: 2 }, { sections: third.sections }, { alignment: null }, { melody: [] }]) {
    state.respond = next => ({ ...next, ...bad })
    await click('Confirm merge')
    assert.match(container.textContent, /Could not confirm the selected version/)
    assert.match(container.textContent, /Current · R3/)
  }
  state.respond = () => { throw new RequestError('Stale', '已变更', 409) }
  await click('Confirm merge')
  assert.match(container.textContent, /This draft has changed/)
  assert.equal(text().value ?? text().defaultValue, third.sections[0].text)
  assert.equal(snapshots.length, 3)
})

test('section energy differences show the planned and applied points in branch comparisons', async t => {
  const energy_plan = { level: 3, density: 'medium' }
  const arrangement = { level: 2, density: 'sparse', cue: 'space' }
  const changed = { ...first, revision: 2, sections: [{ ...first.sections[0], energy_plan, arrangement }] }
  const { render, click, choose, table, log } = fixture(t, [first, changed, third])
  await render()
  await click('Draft branches')
  await choose('Second version', 2)
  await click('Compare drafts')
  assert.equal(table('Lyrics'), undefined)
  assert.deepEqual(table('Section energy').findAll('TD').map(el => el.textContent),
    ['—', 'Plan · 3/5 · Medium · Generation settings · 2/5 · Sparse · Let notes ring between phrases.'])
  await choose('Draft history language', 'zh')
  assert.match(table('段落能量编排').textContent, /计划.*适中.*生成参数.*稀疏/)
  await choose('草稿历史语言', 'zh-TW')
  assert.match(table('段落能量編排').textContent, /計畫.*適中.*產生參數.*稀疏/)
  assert.deepEqual(log, [])
})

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
