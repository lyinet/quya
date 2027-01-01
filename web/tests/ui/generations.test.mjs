import assert from 'node:assert/strict'
import test from 'node:test'
import { act, GenerationPanel, h, mount, useWorkspaceApi } from './render.mjs'

const base = '/api/generations'
const historyPath = '/api/songs/song/generations'
const draft = { id: 'draft', revision: 2, song_id: 'song', generation_id: 'current' }

function job(id, status, revision = 2) {
  return {
    id, revision, status, attempts: status === 'queued' ? 0 : 1,
    mock: true, mock_reason: 'offline', params: { direction: { genre: 'folk' } },
    created_at: '2026-12-31T20:00:00Z', error_code: null, cost_credits: 0,
    version_id: null, version_number: null, audio_url: null,
    queue_position: status === 'queued' ? 3 : null,
    estimated_wait_seconds: status === 'queued' ? 4 : null,
  }
}

function setup(t, initial, options = {}) {
  const view = mount(t)
  const state = { rows: initial, posts: [], streams: [], versions: [], historyReads: 0 }
  async function api(path, { method, signal, body } = {}) {
    if (method === 'POST') {
      state.posts.push([path, body && JSON.parse(body)])
      return state.respond(path)
    }
    if (path === historyPath) {
      state.historyReads++
      if (state.historyError) throw new TypeError()
      return structuredClone(state.rows)
    }
    if (path.endsWith('/events')) {
      state.streams.push({ path, signal })
      return new ReadableStream({
        start(controller) {
          if (options.disconnect) return controller.close()
          signal.addEventListener('abort', () => controller.close(), { once: true })
        },
      })
    }
    const detail = state.rows.find(item => path === base + '/' + item.id)
    assert.ok(detail, 'Unexpected detail request ' + path)
    return structuredClone(detail)
  }
  const render = () => view.render(h(GenerationPanel, {
    api, draft, dirty: !!options.dirty, onVersion: version => state.versions.push(version),
  }))
  const language = value => act(async () => {
    const select = view.container.findAll('SELECT')[0]
    select.value = value
    select.emit('change')
  })
  return { ...view, render, state, language }
}

test('queued preview cancels once, keeps Traditional Chinese, stops SSE and allows explicit resubmission', async t => {
  const { render, container, click, button, state, language } = setup(t, [job('current', 'queued')])
  await render()
  assert.match(container.textContent, /Queue position 3 · Estimated wait 4 s/)
  await language('zh-Hant')
  assert.match(container.textContent, /排隊位置 3 · 預計等待 4 秒/)
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await act(async () => {
    const cancel = button('取消排隊')
    cancel.emit('click')
    cancel.emit('click')
  })
  assert.equal(state.posts.length, 1)
  assert.notEqual(button('正在取消…').getAttribute('disabled'), null)
  state.rows = [job('current', 'cancelled')]
  await act(async () => pending.resolve(state.rows[0]))
  assert.deepEqual(state.posts[0], [base + '/current/cancel', undefined])
  assert.match(container.textContent, /已取消，5 積分已退回/)
  assert.doesNotMatch(container.textContent, /排隊位置|預計等待|取消排隊|正在取消/)
  assert.equal(state.streams.at(-1).signal.aborted, true)
  assert.deepEqual(state.versions, [])
  state.respond = () => {
    state.rows.unshift(job('again', 'queued'))
    return state.rows[0]
  }
  await click('重新生成')
  assert.deepEqual(state.posts[1], [base, { draft_id: draft.id, revision: 2, retry_of: 'current' }])
  assert.equal(state.streams.at(-1).path, '/api/jobs/again/events')
  assert.match(container.textContent, /排隊位置 3/)
  assert.equal(container.findAll('ARTICLE').length, 2)
})

test('a failed earlier revision retries from its own snapshot even with unsaved edits', async t => {
  const current = job('current', 'running')
  const previous = job('previous', 'failed', 1)
  const { render, state, language, click, container } = setup(t, [current, previous], { dirty: true })
  await render()
  await language('zh')
  assert.doesNotMatch(container.textContent, /取消排队/)
  state.respond = () => {
    state.rows.unshift(job('retry', 'queued', 1))
    return state.rows[0]
  }
  await click('重试生成')
  assert.deepEqual(state.posts, [[base + '/previous/replay', undefined]])
  assert.equal(state.streams.at(-1).path, '/api/jobs/retry/events')
  assert.equal(container.findAll('ARTICLE').length, 3)
  assert.match(container.textContent, /排队位置 3/)
  assert.match(container.findAll('ARTICLE').at(-1).textContent, /失败/)
})

test('history cancellation does not replace a different running preview or discard its stream', async t => {
  const { render, click, container, state } = setup(t, [job('current', 'running'), job('old', 'queued', 1)])
  await render()
  const stream = state.streams.at(-1)
  state.respond = () => {
    state.rows[1] = job('old', 'cancelled', 1)
    return state.rows[1]
  }
  await click('Cancel queued job')
  assert.deepEqual(state.posts, [[base + '/old/cancel', undefined]])
  assert.equal(stream.signal.aborted, false)
  assert.match(container.textContent, /Generating/)
  assert.match(container.findAll('ARTICLE')[1].textContent, /Cancelled/)
  assert.doesNotMatch(container.textContent, /Generate again|Queue position/)
})

test('polling updates rank without SSE frames, recovers a disconnected preview and stops at completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, container, state } = setup(t, [job('current', 'queued')], { disconnect: true })
  await render()
  assert.match(container.textContent, /Reconnect to progress/)
  state.rows[0].queue_position = 1
  state.rows[0].estimated_wait_seconds = 1
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Queue position 1 · Estimated wait 1 s/)
  assert.doesNotMatch(container.textContent, /Queue position 3/)
  state.rows = [{ ...job('current', 'succeeded'), version_number: 7, cost_credits: 5 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /V7 saved/)
  assert.doesNotMatch(container.textContent, /Queue position|Cancel queued job|Reconnect to progress/)
  assert.deepEqual(state.versions, [7])
  const reads = state.historyReads
  await act(async () => t.mock.timers.tick(6000))
  assert.equal(state.historyReads, reads)
})

test('a claim during cancellation refreshes stale controls and never promises a refund', async t => {
  const { render, container, state, click } = setup(t, [job('current', 'queued')])
  await render()
  state.respond = () => {
    state.rows = [job('current', 'running')]
    throw new Error('failed request')
  }
  await click('Cancel queued job')
  assert.match(container.textContent, /Could not confirm the change/)
  assert.match(container.textContent, /Generating/)
  assert.doesNotMatch(container.textContent, /Queue position|Cancel queued job|credits were returned/)
  assert.deepEqual(state.versions, [])
})

test('a 409 claim conflict and 402 retry failure use the selected language through the workspace API', async t => {
  const { render, container, click } = mount(t)
  const rows = [job('waiting', 'queued'), job('failed', 'failed', 1)]
  const posts = []
  // All fetch calls stay in this test. No session or external service is needed.
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === historyPath) return Response.json(rows)
    assert.equal(options.method, 'POST')
    assert.equal(options.body, undefined)
    posts.push(path)
    if (path === base + '/waiting/cancel') {
      rows[0] = job('waiting', 'running')
      return Response.json({ error: { code: 'generation_not_queued', message: 'Conflict' } }, { status: 409 })
    }
    assert.equal(path, base + '/failed/replay')
    return Response.json({ error: { code: 'insufficient_credits' } }, { status: 402 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: () => {} })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  await act(async () => {
    const select = container.findAll('SELECT')[0]
    select.value = 'zh-Hant'
    select.emit('change')
  })
  await click('取消排隊')
  assert.match(container.textContent, /任務已離開佇列，請查看最新狀態/)
  assert.doesNotMatch(container.textContent, /取消排隊|已退回|排隊位置/)
  assert.match(container.textContent, /生成中/)
  await click('重試生成')
  assert.match(container.textContent, /產生試聽需要 5 個可用積分/)
  assert.doesNotMatch(container.textContent, /已離開佇列/)
  assert.equal(container.findAll('ARTICLE').length, 2)
  assert.deepEqual(posts, [base + '/waiting/cancel', base + '/failed/replay'])
})

test('a replay that fails can be retried from the preview without submitting the open draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, click, container } = setup(t, [job('current', 'succeeded'), job('old', 'failed', 1)])
  await render()
  state.respond = () => {
    state.rows.unshift(job('first-retry', 'queued', 1))
    return state.rows[0]
  }
  await click('Retry generation')
  state.rows[0] = job('first-retry', 'failed', 1)
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Generation failed/)
  state.respond = () => {
    state.rows.unshift(job('next-retry', 'queued', 1))
    return state.rows[0]
  }
  await click('Retry generation')
  assert.deepEqual(state.posts, [[base + '/old/replay', undefined], [base + '/first-retry/replay', undefined]])
  assert.equal(state.streams.at(-1).path, '/api/jobs/next-retry/events')
})

test('a history refresh error keeps the queue usable and a manual refresh reconciles cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, click, container, language } = setup(t, [job('current', 'queued')])
  await render()
  await language('zh')
  state.historyError = true
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /生成历史读取失败/)
  assert.match(container.textContent, /取消排队/)
  state.historyError = false
  state.rows = [job('current', 'cancelled')]
  await click('重试读取历史')
  assert.doesNotMatch(container.textContent, /生成历史读取失败|取消排队|排队位置/)
  assert.match(container.textContent, /已取消，5 积分已退回/)
  assert.deepEqual(state.posts, [])
})
