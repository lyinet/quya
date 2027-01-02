import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { act, DraftEditor, h, mount } from './render.mjs'
import { reviewCopy } from '../../src/sectionReviewCopy.ts'

const id = '00000000-0000-0000-0000-000000000000'
const root = '/api/drafts/' + id
const reviewPath = root + '/section-review'
const verse = { kind: 'verse', text: 'Dawn' }
const chorus = { kind: 'chorus', text: 'Echo' }
const message = (id, body) => ({ id, body, edited: false, created_at: '2030-01-01T00:00:00Z' })

function receipts() {
  if (process.env.QUYA_USE_REVIEW_FIXTURE === '1') {
    return JSON.parse(readFileSync(new URL('../../../target/section-review-fixture.json', import.meta.url), 'utf8'))
  }
  const thread = (id, body) => ({
    section: 2, original_section: 2, source_revision: 7, source_kind: 'chorus', quote: 'Echo',
    comment: message(id, body), replies: [], resolved: false,
  })
  const threads = []
  return Array.from({ length: 10 }, (_, version) => {
    if (version === 1) threads.push(thread('first', 'Lift this phrase'))
    if (version === 2) threads[0].replies.push(message('reply', 'Try a harmony'))
    if (version === 3 || version === 9) threads[0].resolved = true
    if (version === 4) threads[0].resolved = false
    if (version === 5) threads.push(thread('second', 'Keep the last beat'))
    if (version === 6) threads[1].resolved = true
    if (version === 7 || version === 8) for (const item of threads) item.section = version === 7 ? 1 : null
    return { draft_id: id, revision: version < 7 ? 7 : version === 7 ? 8 : 9, version, threads: structuredClone(threads) }
  })
}

function fixture(t) {
  const view = mount(t)
  const rows = receipts()
  let index = 0
  const writes = []
  const saves = []
  let draft = { id, project_id: 'project', song_id: 'song', version_id: 'version', version_number: 1,
    revision: 7, head_revision: 7, song_title: 'Synthetic', project_name: 'Test', generation_id: null,
    direction: { title: 'Fixture', genre: 'pop' }, sections: [verse, chorus] }
  function counts() {
    const count = n => rows[index].threads.filter(thread => thread.section === n).length
    return { sections: draft.sections.map((_, i) => count(i + 1)), orphaned: count(null) }
  }
  async function api(path, { method, body } = {}) {
    if (path === reviewPath) {
      if (method === 'POST') {
        const input = JSON.parse(body)
        writes.push(input)
        assert.equal(input.version, rows[index].version)
        assert.equal(input.revision, draft.revision)
        if (input.change.kind === 'add') assert.equal(input.change.section, 2)
        else assert.equal(input.change.thread_id, rows[index].threads[index === 5 ? 1 : 0].comment.id)
        index++
      }
      return structuredClone(rows[index])
    }
    if (method === 'PUT' && path === root) {
      const input = JSON.parse(body)
      saves.push(input)
      index++
      draft = { ...draft, revision: input.revision + 1, head_revision: input.revision + 1, sections: input.sections }
      return { ...draft, review_counts: counts() }
    }
    if (method) assert.fail(path)
    if (path === '/api/generations/queue') return { queued_count: 0, queue_version: 0 }
    if (path === '/api/providers/status') return { revision: 1, providers: [] }
    return []
  }
  const render = () => view.render(h(DraftEditor, { api, draft: { ...draft, review_counts: counts() }, navigate: assert.fail }))
  const reopen = async () => { await view.render(null); await render() }
  const panel = () => view.container.findAll('SECTION').find(el => el.getAttribute('class') === 'section-review')
  const text = () => panel().textContent
  const write = (name, body) => act(async () => {
    const input = panel().findAll('TEXTAREA').find(el => el.getAttribute('aria-label') === name)
    assert.ok(input, name)
    input.value = body
    input.emit('input')
  })
  const save = () => act(async () => {
    const button = view.button('Save draft')
    assert.equal(button.getAttribute('disabled'), null)
    button.closest('FORM').emit('submit')
  })
  return { ...view, render, reopen, panel, text, write, writes, saves, save }
}

test('section review in English adds, replies, resolves, filters, reopens and keeps removed comments after reload', async t => {
  const { render, reopen, click, button, text, writes, write, save, saves, panel } = fixture(t)
  const open = 'Section comments 2 · Chorus'
  await render()
  assert.equal(button(open).textContent.trim(), 'Section comments 0')
  await click(open)
  await write('New section comment', 'Lift this phrase')
  await click('Add comment')
  await click('Reply')
  await write('Reply', 'Try a harmony')
  await click('Post reply')
  assert.equal(button('Close comments').textContent.trim(), 'Close comments 1')
  await click('Resolve')
  await click('Unresolved · 0')
  assert.doesNotMatch(text(), /Lift this phrase|Try a harmony/)
  await click('Resolved · 1')
  assert.match(text(), /Lift this phrase.*Try a harmony/)
  await click('Reopen')
  await reopen()
  assert.equal(button(open).textContent.trim(), 'Section comments 1')
  await click(open)
  assert.match(text(), /Unresolved · 1.*Lift this phrase.*Try a harmony/)
  await write('New section comment', 'Keep the last beat')
  await click('Add comment')
  await act(async () => panel().findAll('ARTICLE')[1].findAll('BUTTON').find(el => el.textContent === 'Resolve').emit('click'))
  await click('Unresolved · 1')
  assert.doesNotMatch(text(), /Keep the last beat/)
  await click('Resolved · 1')
  assert.match(text(), /Keep the last beat/)
  assert.doesNotMatch(text(), /Lift this phrase/)
  assert.deepEqual(writes.map(w => w.change.kind), ['add', 'reply', 'resolve', 'resolve', 'add', 'resolve'])
  assert.deepEqual(writes.filter(w => w.change.kind === 'resolve').map(w => w.change.resolved), [true, false, true])
  await click('Close comments')
  await click('Move up 2')
  await save()
  assert.deepEqual(saves[0].section_origins, [2, 1])
  assert.equal(button('Section comments 1 · Chorus').textContent.trim(), 'Section comments 2')
  await click('Remove section 1')
  await save()
  assert.deepEqual(saves[1].section_origins, [2])
  await reopen()
  assert.equal(button('Section comments 1 · Verse').textContent.trim(), 'Section comments 0')
  assert.equal(button('Removed sections').textContent.trim(), 'Removed sections 2')
  await click('Removed sections')
  assert.match(text(), /Original section 2.*Chorus.*R7.*Echo.*Try a harmony/)
  assert.doesNotMatch(text(), /Add comment/)
  await click('Resolve')
  assert.match(text(), /Resolved · 2/)
})

test('section review keeps chorus navigation and rhyme lookup on the lyric field with verse comments open', async t => {
  const { render, click, container, write, panel } = fixture(t)
  await render()
  const chorusField = container.findAll('TEXTAREA')[1]
  await click('Section comments 1 · Verse')
  await write('New section comment', 'A private note')
  await click('Go to section 2 · Chorus')
  assert.ok(container.ownerDocument.activeElement === chorusField, 'Chorus jump focused the verse comment instead of its lyric')
  chorusField.selectionStart = 0
  chorusField.selectionEnd = 4
  await click('Find rhymes 2')
  assert.equal(panel().findAll('TEXTAREA')[0].value, 'A private note')
  assert.ok(container.findAll('MARK').some(el => el.textContent === 'Echo'), 'Expected the selected chorus lyric')
})

test('section review keeps the same section open across English and both Chinese scripts', async t => {
  const { render, click, container, text } = fixture(t)
  await render()
  await click('Section comments 2 · Chorus')
  const select = container.findAll('SELECT').find(el => el.getAttribute('aria-label') === 'Lyric editor language')
  for (const lang of ['zh', 'zh-Hant', 'en']) {
    await act(async () => { select.value = lang === 'zh-Hant' ? 'zh-TW' : lang; select.emit('change') })
    for (const key of ['title', 'new', 'add', 'open', 'resolved', 'hint']) assert.ok(text().includes(reviewCopy[lang][key]), key)
  }
})
