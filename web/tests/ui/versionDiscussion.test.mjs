import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, mount, ProjectLibrary, RequestError, VersionTree } from './render.mjs'
import { discussionCopy, validComment, validDiscussion } from '../../src/versionDiscussion.ts'

const created_at = '2027-01-01T12:00:00Z'
const message = (id, body) => ({ id, body, created_at, edited: false })
const thread = (comment, anchor = null) => ({ comment, anchor, replies: [], resolved: false })
const position = { lyric_revision: 7, section: 2, line: 3 }
const quote = '🌙 Line'
const anchor = { position, quote }
const first = thread(message('root', 'Review'), anchor)
const reply = message('reply', 'Good')
const comments = (n, open) => `Discussion V${n} · Unresolved comments ${open}`
const close = (n, open) => `Close discussion V${n} · Unresolved comments ${open}`
const count = d => d.threads.filter(t => !t.resolved).length

function setup(t) {
  const ui = mount(t)
  const state = {
    revision: 7, key: 'one', writes: [], reads: [], saved: {
      draft: { version_id: 'draft', revision: 0, lyric_revision: 7, sections: ['A', 'B\r\n\r\n' + quote], threads: [] },
      take: { version_id: 'take', revision: 0, lyric_revision: 0, sections: [], threads: [] },
    },
  }
  async function api(url, { method, body, signal } = {}) {
    if (url.startsWith('/api/blind-results') || url.startsWith('/api/project-templates?')) return []
    if (url.startsWith('/api/projects?')) return [{ id: 'project', name: 'Synthetic', user_id: 'owner', description: '',
      unresolved_count: Object.values(state.saved).reduce((n, d) => n + count(d), 0) }]
    if (url.startsWith('/api/songs/song/version-tree?')) return ['draft', 'take'].map((id, i) => ({
      id, version_number: i + 1, parent_version_id: i ? 'draft' : null, created_at, is_draft: !i,
      status: i ? 'succeeded' : null, mock: i ? true : null, favorite: false, is_release: false,
      rating: null, blind_wins: 0, blind_total: 0, unresolved_count: count(state.saved[id]),
    }))
    const id = url.match(/^\/api\/versions\/(draft|take)\/discussion$/)?.[1]
    assert.ok(id, url)
    const data = state.saved[id]
    if (!method) {
      state.reads.push(id)
      return structuredClone(data)
    }
    const payload = JSON.parse(body)
    state.writes.push({ id, method, payload, signal })
    if (state.reject) throw state.reject
    if (state.response) return state.response
    assert.equal(method, 'POST')
    assert.equal(payload.revision, data.revision)
    data.threads = structuredClone(state.next)
    data.revision++
    return structuredClone(data)
  }
  const show = () => ui.render(h('form', null, h(VersionTree, {
    api, key: state.key, currentId: 'draft', songId: 'song', revision: state.revision,
    allowReuse: true, base: {}, onReuse: assert.fail, latest: null,
  })))
  const projects = () => ui.render(h(ProjectLibrary, { api }))
  const field = name => ui.container.findAll('TEXTAREA').find(el => el.getAttribute('aria-label') === name)
  const edit = (name, value) => act(async () => {
    const el = field(name)
    assert.ok(el, name)
    el.value = value
    el.emit('input')
  })
  const choose = (value, label = 'Comment on') => act(async () => {
    const input = ui.container.findAll('SELECT').find(el => el.getAttribute('aria-label') === label)
    assert.ok(input?.options.some(o => o.getAttribute('value') === value), value)
    input.value = value
    input.emit('change')
  })
  const write = async (button, change, next, id = 'draft') => {
    const revision = state.saved[id].revision
    state.next = next
    await ui.click(button)
    const last = state.writes.at(-1)
    assert.equal(last?.id, id)
    assert.deepEqual(last.payload, { revision, change })
    ui.button(close(id === 'draft' ? 1 : 2, count(state.saved[id])))
  }
  return { ...ui, state, show, projects, field, edit, choose, write }
}

test('discussion on a saved lyric line supports replies, edits, resolution, reload and deletion without draft writes', async t => {
  const { show, state, click, button, choose, edit, container, write } = setup(t)
  await show()
  assert.deepEqual(state.reads, [])
  await click(comments(1, 0))
  assert.match(container.textContent, /Lyric line 2.3 · 🌙 Line/)
  assert.doesNotMatch(container.textContent, /Lyric line 2.2/)
  assert.equal(button('Add comment').getAttribute('type'), 'button')
  await choose('2.3')
  await edit('New comment', '  Review  ')
  await write('Add comment', { kind: 'add', body: 'Review', line: position }, [first])
  assert.equal(container.findAll('BLOCKQUOTE')[0].textContent, quote)
  await click('Reply')
  await edit('Reply', 'Good')
  await write('Post reply', { kind: 'reply', thread_id: 'root', body: 'Good' }, [{ ...first, replies: [reply] }])
  const edited = { ...first, comment: { ...first.comment, body: 'New', edited: true }, replies: [reply] }
  await click('Edit')
  await edit('Edit message', 'New')
  await write('Save changes', { kind: 'edit', id: 'root', body: 'New' }, [edited])
  const second = name => act(async () => container.findAll('BUTTON').filter(b => b.textContent === name)[1].emit('click'))
  await second('Edit')
  await edit('Edit message', 'Revised')
  edited.replies = [{ ...reply, body: 'Revised', edited: true }]
  await write('Save changes', { kind: 'edit', id: 'reply', body: 'Revised' }, [edited])
  await write('Resolve', { kind: 'resolve', thread_id: 'root', resolved: true }, [{ ...edited, resolved: true }])
  state.key = 'reload'
  state.revision = state.saved.draft.lyric_revision = 8
  state.saved.draft.sections = ['Moved']
  await show()
  await click(comments(1, 0))
  assert.match(container.textContent, /Earlier revision/)
  assert.match(container.textContent, /Revised/)
  assert.equal(container.findAll('BLOCKQUOTE')[0].textContent, quote)
  await write('Reopen', { kind: 'resolve', thread_id: 'root', resolved: false }, [edited])
  await second('Delete')
  assert.match(container.textContent, /Delete this reply/)
  await write('Confirm deletion', { kind: 'delete', id: 'reply' }, [{ ...edited, replies: [] }])
  await click('Delete')
  assert.match(container.textContent, /Delete this comment and all replies/)
  await click('Cancel')
  assert.equal(state.writes.length, 7)
  await click('Delete')
  await write('Confirm deletion', { kind: 'delete', id: 'root' }, [])
  assert.match(container.textContent, /No comments yet/)
  assert.deepEqual(state.reads, ['draft', 'draft'])
})

test('generated version discussion and project counts switch across all three languages', async t => {
  const { state, show, click, container, edit, write, projects } = setup(t)
  state.saved.draft.threads = [first, { ...thread(message('done', 'Old')), resolved: true }]
  await show()
  await click(comments(2, 0))
  assert.doesNotMatch(container.textContent, /Lyric line/)
  await edit('New comment', 'Mix')
  await write('Add comment', { kind: 'add', body: 'Mix', line: null }, [thread(message('mix', 'Mix'))], 'take')
  await click('Version tree language · 简体中文')
  assert.match(container.textContent, /批注与讨论 · V2未解决批注 · 1/)
  await click('版本树语言 · 繁體中文')
  assert.match(container.textContent, /批註與討論 · V2未解決批註 · 1/)
  assert.deepEqual(state.reads, ['take'])
  await projects()
  assert.match(container.textContent, /Unresolved comments · 2/)
  for (const [lang, label] of [['zh-CN', '未解决批注'], ['zh-TW', '未解決批註']]) {
    await act(async () => {
      const select = container.findAll('SELECT')[0]
      select.value = lang
      select.emit('change')
    })
    assert.ok(container.textContent.includes(label + ' · 2'))
  }
})

test('discussion rejects stale or malformed confirmations and keeps user text and counts', async t => {
  const { state, show, click, container, field, button, edit, choose } = setup(t)
  await show()
  await click(comments(1, 0))
  await choose('2.3')
  await edit('New comment', 'Keep me')
  state.reject = new RequestError('Conflict', '冲突', 409)
  await click('Add comment')
  assert.match(container.textContent, /Copy your text/)
  assert.equal(field('New comment').value, 'Keep me')
  button(close(1, 0))
  state.reject = null
  state.response = { ...state.saved.draft, version_id: 'take', revision: 1, threads: [first] }
  await click('Add comment')
  assert.match(container.textContent, /Change unconfirmed/)
  assert.equal(field('New comment').value, 'Keep me')
  button(close(1, 0))
  state.revision++
  await show()
  assert.match(container.textContent, /Reload to select a line/)
  assert.notEqual(button('Add comment').getAttribute('disabled'), null)
  state.saved.draft.lyric_revision++
  await click('Reload discussion')
  assert.equal(field('New comment').value ?? field('New comment').defaultValue, 'Keep me')
  assert.equal(state.writes.length, 2)
})

test('discussion validation covers message lengths, quote integrity, duplicate IDs and translations', () => {
  const value = { version_id: 'v', revision: 3, lyric_revision: 7, sections: ['A', 'B\n\n' + quote], threads: [first] }
  assert.equal(validDiscussion(value, 'v'), true)
  assert.equal(validDiscussion({ ...value, threads: [first, first] }, 'v'), false)
  assert.equal(validDiscussion({ ...value, sections: ['changed'] }, 'v'), false)
  assert.equal(validDiscussion({ ...value, sections: ['changed'], lyric_revision: 8 }, 'v'), true)
  assert.equal(validDiscussion({ ...value, revision: -1 }, 'v'), false)
  assert.equal(validComment('🌙'.repeat(2000)), true)
  for (const value of ['　 ', 'a\0b', 'x'.repeat(2001)]) assert.equal(validComment(value), false)
  for (const lang of ['zh', 'zh-Hant']) {
    assert.deepEqual(Object.keys(discussionCopy[lang]).sort(), Object.keys(discussionCopy.en).sort())
    for (const [key, value] of Object.entries(discussionCopy[lang])) assert.match(value, /\p{Script=Han}/u, key)
  }
})

test('a pending line comment cannot silently move to a new lyric revision after replying', async t => {
  const { state, show, click, choose, edit, write, button, field, container } = setup(t)
  state.saved.draft.threads = [first]
  await show()
  await click(comments(1, 1))
  await choose('2.3')
  await edit('New comment', 'About the original line')
  await click('Reply')
  await edit('Reply', 'Good')
  state.saved.draft.lyric_revision = 8
  state.saved.draft.sections[1] = 'B\n\nDifferent'
  await write('Post reply', { kind: 'reply', thread_id: 'root', body: 'Good' }, [{ ...first, replies: [reply] }])
  assert.notEqual(button('Add comment').getAttribute('disabled'), null, 'Do not re-anchor a draft comment by line number')
  assert.match(container.textContent, /Choose the target again/)
  assert.equal(field('New comment').value, 'About the original line')
  await choose('2.3')
  assert.equal(button('Add comment').getAttribute('disabled'), null)
})

test('a version list reload that sees a new count marks the open discussion as stale until refreshed', async t => {
  const { show, state, click, button, container } = setup(t)
  await show()
  await click(comments(1, 0))
  state.saved.draft.threads = [first]
  state.saved.draft.revision++
  await click('Reload versions')
  button(close(1, 1))
  assert.doesNotMatch(container.textContent, /Unresolved comments · 0/)
  assert.match(container.textContent, /discussion or lyrics changed/)
  await click('Reload discussion')
  assert.match(container.textContent, /Unresolved comments · 1/)
  assert.equal(container.findAll('BLOCKQUOTE')[0].textContent, quote)
})

test('a late discussion save cannot change the next account or its version counts', async t => {
  const { state, show, click, button, container, edit } = setup(t)
  await show()
  await click(comments(1, 0))
  await edit('New comment', 'Synthetic pending')
  const pending = Promise.withResolvers()
  state.response = pending.promise
  await click('Add comment')
  assert.equal(state.writes.length, 1)
  state.key = 'other'
  await show()
  assert.equal(state.writes[0].signal.aborted, true)
  await act(async () => pending.resolve({ ...state.saved.draft, revision: 1, threads: [first] }))
  button(comments(1, 0))
  assert.doesNotMatch(container.textContent, /Synthetic pending|Review/)
})
