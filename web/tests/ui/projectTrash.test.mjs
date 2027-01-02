import assert from 'node:assert/strict'
import test from 'node:test'
import { act, DraftSpace, h, Locale, mount } from './render.mjs'

const at = '2027-01-02T03:04:05.678912Z'
const project = { id: 'dawn', name: 'Dawn $&', description: 'Synthetic project' }

async function library(t, lang = 'en') {
  const ui = mount(t)
  const state = { writes: [], trashed: false, purged: false }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const active = !state.trashed && !state.purged
    if (url === '/api/drafts?limit=13&offset=0') return Response.json(active
      ? [{ id: 'one', project_name: project.name, song_title: 'Synthetic song', version_number: 1 }] : [])
    if (url === '/api/projects?limit=21&offset=0') return Response.json(active ? [project] : [])
    if (url === '/api/project-templates?limit=21&offset=0') return Response.json([])
    if (url.startsWith('/api/projects/trash?')) {
      const offset = Number(url.split('offset=')[1])
      const items = state.list ?? (state.trashed ? [{ ...project, deleted_at: at }] : [])
      return Response.json(items.slice(offset, offset + 21))
    }
    const body = options.body && JSON.parse(options.body)
    state.writes.push([options.method, url, body])
    if (state.reject) return Response.json({ error: { code: state.reject.code } }, { status: state.reject.status })
    if (state.wait) await state.wait
    if (url.endsWith('/restore')) state.trashed = false
    else if (url.endsWith('/purge')) { state.trashed = false; state.purged = true }
    else state.trashed = true
    return new Response(null, { status: 204 })
  })
  await ui.render(h(Locale.Provider, { value: lang }, h(DraftSpace, {
    route: '/drafts', session: {}, setSession: assert.fail, navigate: assert.fail,
  })))
  return { ...ui, state, language: value => act(async () => {
    const input = ui.container.findAll('SELECT')[0]
    input.value = value
    input.emit('change')
  }) }
}

test('project trash refreshes the actual draft library, restores intact, and requires a second permanent action', async t => {
  const { container, click, state, language } = await library(t)
  assert.match(container.textContent, /Synthetic song/)
  await click('Project trash')
  assert.match(container.textContent, /Project trash is empty/)
  await click('Move to trash')
  assert.match(container.textContent, /Dawn \$&.*credits will stay reserved/)
  assert.deepEqual(state.writes, [])
  await click('Confirm move to trash')
  assert.doesNotMatch(container.textContent, /Synthetic song|Project statistics/)
  assert.match(container.textContent, /Project moved to trash.*Deleted/)
  assert.equal(container.findAll('TIME')[0].getAttribute('dateTime'), at)
  await language('zh-CN')
  assert.match(container.textContent, /项目回收站.*删除时间.*恢复项目.*彻底删除/)
  await click('恢复项目')
  assert.match(container.textContent, /Synthetic song.*项目已恢复.*项目回收站为空/)
  await click('移入回收站')
  await click('确认移入回收站')
  await language('zh-TW')
  assert.match(container.textContent, /專案資源回收筒.*刪除時間.*還原專案.*永久刪除/)
  await click('永久刪除')
  assert.match(container.textContent, /Dawn \$&.*此操作無法復原/)
  await language('en')
  await click('Cancel')
  assert.equal(state.writes.length, 3)
  assert.doesNotMatch(container.textContent, /Confirm permanent deletion/)
  await click('Delete permanently')
  assert.match(container.textContent, /This cannot be undone/)
  await click('Confirm permanent deletion')
  assert.match(container.textContent, /Project permanently deleted.*Project trash is empty/)
  assert.doesNotMatch(container.textContent, /Synthetic song|Dawn/)
  assert.deepEqual(state.writes, [
    ['DELETE', '/api/projects/dawn', undefined],
    ['POST', '/api/projects/dawn/restore', { deleted_at: at }],
    ['DELETE', '/api/projects/dawn', undefined],
    ['DELETE', '/api/projects/dawn/purge', { deleted_at: at, confirm: true }],
  ])
})

test('project trash rejects running work, stale confirmations, foreign restores and duplicate clicks', async t => {
  const { container, state, click, button } = await library(t)
  await click('Project trash')
  state.reject = { status: 409, code: 'project_running' }
  await click('Move to trash')
  await click('Confirm move to trash')
  assert.match(container.textContent, /Wait for running jobs/)
  assert.match(container.textContent, /Synthetic song/)
  state.reject = null
  await click('Move to trash')
  const pending = Promise.withResolvers()
  state.wait = pending.promise
  const confirm = button('Confirm move to trash')
  await act(async () => { confirm.emit('click'); confirm.emit('click') })
  assert.equal(state.writes.length, 2)
  await act(async () => pending.resolve())
  state.reject = { status: 409, code: 'project_changed' }
  await click('Delete permanently')
  await click('Confirm permanent deletion')
  assert.match(container.textContent, /project changed or is unavailable/)
  assert.doesNotMatch(container.textContent, /Confirm permanent deletion|Project permanently deleted/)
  state.reject = { status: 404 }
  await click('Restore project')
  assert.match(container.textContent, /project changed or is unavailable/)
  assert.doesNotMatch(container.textContent, /Project restored|Synthetic song/)
  await click('Refresh projects')
  assert.equal(state.writes.length, 4)
})

test('project trash switches to Traditional Chinese and handles paging and malformed dates safely', async t => {
  const { container, state, click, language } = await library(t, 'zh')
  await language('zh-TW')
  state.list = Array.from({ length: 21 }, (_, i) => ({ ...project, id: 'p-' + i, name: 'Project ' + i, deleted_at: at }))
  await click('專案資源回收筒')
  await click('下一頁已刪除專案')
  assert.match(container.textContent, /Project 20/)
  await language('en')
  state.list = [{ ...project, deleted_at: 'invalid' }]
  await click('Refresh projects')
  assert.match(container.textContent, /Could not load the list/)
  assert.doesNotMatch(container.textContent, /Delete permanently|Invalid Date/)
  assert.deepEqual(state.writes, [])
})
