import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act, h, mount } from './render.mjs'
import { isProviderHealth, providerHealthCopy } from '../../src/providerHealth.ts'

const { window, document } = globalThis
const { App } = createRequire(import.meta.url)('../../src/App.tsx')
const path = '/settings/providers'
const connected = {
  provider: 'mock', status: 'connected', retryable: false, latency_ms: 12,
  checked_at: '2027-01-02T12:00:00.123456789Z',
  models: [
    { id: 'mock-music', capability: 'music' },
    { id: 'mock-text', capability: 'text' },
    { id: 'mock-image', capability: 'image' },
  ],
}
const failed = { ...connected, status: 'failed', retryable: true, models: [] }

function browser(t, signedIn = true) {
  const calls = []
  const storage = new Map()
  if (signedIn) storage.set('quya.auth.session', JSON.stringify({
    accessToken: 'synthetic', refreshToken: 'synthetic',
    user: { id: 'fixture', display_name: 'Demo', email: 'demo@example.invalid' },
  }))
  const local = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
  const location = { pathname: signedIn ? '/' : path }
  const visit = (state, _, next) => {
    window.history.state = state
    if (next) location.pathname = next
  }
  const originalWindow = { ...window }
  const original = { fetch: globalThis.fetch, localStorage: globalThis.localStorage }
  const create = document.createElementNS
  document.createElementNS = (namespaceURI, name) => Object.assign(document.createElement(name), { namespaceURI })
  Object.assign(window, { location, history: { pushState: visit, replaceState: visit },
    scrollTo() {}, localStorage: local, setTimeout, clearTimeout })
  globalThis.localStorage = local
  const state = { respond: () => Response.json(connected) }
  globalThis.fetch = async (url, options) => {
    if (url === '/api/health') return Response.json({ status: 'ok', service: 'quya-server', version: '0.1.0' })
    calls.push({ url, options })
    return state.respond()
  }
  t.after(() => {
    document.createElementNS = create
    for (const key of Object.keys(window)) if (!(key in originalWindow)) delete window[key]
    Object.assign(window, originalWindow)
    Object.assign(globalThis, original)
  })
  const view = mount(t)
  const open = async () => {
    await view.render(h(App))
    if (signedIn) await view.click('Settings')
  }
  const language = value => act(async () => {
    const select = view.container.findAll('SELECT')[0]
    select.value = value
    select.emit('change')
  })
  return { ...view, calls, location, state, open, language }
}

test('Settings opens a credential-free check and translates the model catalog without another request', async t => {
  const { open, container, location, calls, language, state, click } = browser(t)
  await open()
  assert.equal(location.pathname, path)
  assert.equal(calls.length, 1)
  const [{ url, options }] = calls
  assert.equal(url, '/api/providers/health')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.headers, undefined)
  assert.equal(options.method, undefined)
  assert.match(container.textContent, /Provider settings.*Simulated provider.*Connected.*12 ms.*Last checked/)
  assert.equal(container.findAll('TIME')[0].getAttribute('dateTime'), connected.checked_at)
  assert.match(container.textContent, /Model catalog.*Music previewmock-music.*Text generationmock-text.*Image generationmock-image/)
  await language('zh-CN')
  assert.match(container.textContent, /供应商设置.*重新检查.*已连接.*模型目录.*音乐试听/)
  await language('zh-TW')
  assert.match(container.textContent, /供應商設定.*重新檢查.*已連線.*模型目錄.*音樂試聽/)
  assert.equal(calls.length, 1)
  state.respond = () => Response.json({ ...connected, latency_ms: 0, models: [], checked_at: '2027-01-02T12:00:01Z' })
  await click('重新檢查')
  assert.equal(calls.length, 2)
  assert.match(container.textContent, /已連線.*<1 ms.*暫無可用模型/)
  assert.equal(container.findAll('TIME')[0].getAttribute('dateTime'), '2027-01-02T12:00:01Z')
  assert.doesNotMatch(container.textContent, /mock-music/)
})

test('failed checks clear old models, honor retryability and recover after a provider timeout', async t => {
  const { open, container, state, click, calls, language } = browser(t)
  await open()
  state.respond = () => Response.json(failed)
  await click('Check again')
  assert.match(container.textContent, /Retry check.*Connection failed.*12 ms.*catalog is unavailable/)
  assert.doesNotMatch(container.textContent, /mock-music|No models are available/)
  state.respond = () => Response.json({ ...failed, status: 'timeout', latency_ms: 3000 })
  await click('Retry check')
  assert.match(container.textContent, /Check timed out.*3000 ms/)
  await language('zh-CN')
  state.respond = () => Response.json({ ...failed, retryable: false })
  await click('重试检查')
  assert.match(container.textContent, /连接失败.*请先核对供应商配置/)
  assert.doesNotMatch(container.textContent, /重试检查/)
  state.respond = () => Response.json(connected)
  await click('重新检查')
  assert.match(container.textContent, /已连接.*mock-music/)
  assert.equal(calls.length, 5)
})

test('transport and malformed responses permit retry without refreshing the session', async t => {
  const { open, state, click, calls, container } = browser(t)
  state.respond = () => new Response(null, { status: 401 })
  await open()
  assert.match(container.textContent, /Could not read the provider status/)
  state.respond = () => Response.json({ ...connected, models: [connected.models[0], connected.models[0]] })
  await click('Retry check')
  assert.doesNotMatch(container.textContent, /mock-music/)
  state.respond = () => Response.json(connected)
  await click('Retry check')
  assert.match(container.textContent, /Connected.*mock-music/)
  assert.deepEqual(calls.map(call => call.url), Array(3).fill('/api/providers/health'))
})

test('a browser timeout aborts the request and a late response cannot replace the retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { open, button, click, state, calls, container } = browser(t)
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await open()
  assert.notEqual(button('Check again').getAttribute('disabled'), null)
  assert.match(container.textContent, /Checking connection/)
  await act(async () => t.mock.timers.tick(8000))
  assert.equal(calls[0].options.signal.aborted, true)
  assert.match(container.textContent, /Check timed out/)
  state.respond = () => Response.json(connected)
  await click('Retry check')
  await act(async () => pending.resolve(Response.json(failed)))
  assert.match(container.textContent, /Connected.*mock-music/)
  assert.equal(calls.length, 2)
})

test('direct links require sign-in and preserve the settings destination', async t => {
  const { open, location, calls } = browser(t, false)
  await open()
  assert.equal(location.pathname, '/login')
  assert.equal(window.history.state.from, path)
  assert.deepEqual(calls, [])
})

test('provider copy is complete and inconsistent or malformed reports are rejected', () => {
  for (const lang of ['zh-CN', 'zh-TW']) {
    assert.deepEqual(Object.keys(providerHealthCopy[lang]).sort(), Object.keys(providerHealthCopy.en).sort())
    assert.ok(Object.values(providerHealthCopy[lang]).every(value => value.trim()))
  }
  for (const patch of [
    { provider: 'unknown' }, { latency_ms: -1 }, { checked_at: 'invalid' }, { retryable: true },
    { status: 'failed' }, { status: 'timeout', models: [] }, { detail: 'synthetic' },
    { models: [null] }, { models: [{ id: 'mock-music', capability: 'unknown' }] },
  ]) assert.equal(isProviderHealth({ ...connected, ...patch }), false)
})

const { isDrillReport, providerDrillCopy } = createRequire(import.meta.url)('../../src/providerDrill.ts')
const taskId = '10000000-0000-4000-8000-000000000010'
const task = { id: taskId, status: 'running', progress_percent: 25, provider: null }
const probe = { status: 'healthy', latency_ms: 3 }
const check = { action: 'check', primary: probe, standby: probe, active: 'mock_a', checked_at: '2027-01-02T12:00:00Z' }
const checked = { revision: 1, records: [check], tasks: [task] }
const outage = {
  ...check, action: 'timeout', active: 'mock_b', primary: { status: 'timeout', latency_ms: 25 },
  checked_at: '2027-01-02T12:00:01Z',
}
const switched = { revision: 2, records: [outage, check], tasks: [{ ...task, progress_percent: 60 }] }

test('provider drill in English checks both routes, switches a running task to standby and undoes without losing it', async t => {
  const { open, container, state, click, calls, button } = browser(t)
  await open()
  assert.match(container.textContent, /Provider settings.*Provider failover drill/)
  const reply = data => { state.respond = () => Response.json(data) }
  reply(checked)
  await click('Run health checks')
  assert.match(container.textContent, /Active provider · Mock A.*Primary · Mock AHealthyLatency · 3 ms.*Standby · Mock BHealthy/)
  assert.ok(container.textContent.includes(taskId + 'Running · 25%'))
  reply(switched)
  await click('Simulate timeout')
  assert.match(container.textContent, /Active provider · Mock B.*Failure reason · Timed outLatency · 25 ms.*Drill history.*Switched to standby/)
  assert.ok(container.textContent.includes(taskId + 'Running · 60%'))
  assert.equal(container.findAll('TIME')[1].getAttribute('dateTime'), outage.checked_at)
  const completed = { ...switched, tasks: [{ ...task, status: 'succeeded', progress_percent: 100, provider: 'mock_b' }] }
  reply(completed)
  await click('Refresh drill')
  assert.ok(container.textContent.includes(taskId + 'Completed · 100% · Mock B'))
  reply({ ...completed, revision: 3, records: [
    { ...check, action: 'undo', checked_at: '2027-01-02T12:00:04Z' }, ...completed.records,
  ] })
  await click('Undo switch')
  assert.match(container.textContent, /Active provider · Mock A.*Primary restored.*Switched to standby.*Health check/)
  assert.ok(container.textContent.includes(taskId + 'Completed · 100% · Mock B'))
  assert.equal(button('Simulate HTTP 503').getAttribute('disabled'), null)
  assert.deepEqual(calls.slice(1).map(({ url, options }) => {
    assert.equal(url, '/api/providers/drill')
    assert.equal(options.cache, 'no-store')
    return options.method === 'POST' ? JSON.parse(options.body) : 'GET'
  }), [{ action: 'check' }, { action: 'timeout', revision: 1 }, 'GET', { action: 'undo', revision: 2 }])
})

test('provider drill simulates HTTP 503 once, rechecks without resetting and translates all controls', async t => {
  const { open, state, language, click, calls, container, button } = browser(t)
  await open()
  state.respond = () => Response.json(checked)
  await click('Refresh drill')
  const failure = { ...outage, action: 'http503', primary: { status: 'http503', latency_ms: 0 } }
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await act(async () => {
    const control = button('Simulate HTTP 503')
    control.emit('click')
    control.emit('click')
  })
  assert.equal(calls.length, 3)
  assert.deepEqual(JSON.parse(calls[2].options.body), { action: 'http503', revision: 1 })
  await act(async () => pending.resolve(Response.json({ ...switched, records: [failure, check] })))
  assert.match(container.textContent, /HTTP 503 · Service unavailableLatency · <1 ms/)
  await language('zh-CN')
  assert.match(container.textContent, /供应商故障切换演练台.*撤销切换.*当前供应商 · Mock B.*失败原因 · HTTP 503 · 服务不可用.*演练记录/)
  state.respond = () => Response.json({ ...switched, revision: 3, records: [{ ...failure, action: 'check' }, failure, check] })
  await click('运行健康检查')
  await language('zh-TW')
  assert.match(container.textContent, /供應商故障切換演練台.*復原切換.*目前供應商 · Mock B.*HTTP 503 · 服務無法使用.*執行中.*演練記錄/)
  assert.equal(calls.length, 4)
  for (const lang of ['zh-CN', 'zh-TW']) {
    assert.deepEqual(Object.keys(providerDrillCopy[lang]).sort(), Object.keys(providerDrillCopy.en).sort())
    assert.ok(Object.values(providerDrillCopy[lang]).every(label => label.trim()))
  }
})

test('provider drill blocks stale switches and ignores late or contradictory receipts until refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { open, state, click, button, container } = browser(t)
  await open()
  state.respond = () => Response.json(checked)
  await click('Run health checks')
  state.respond = () => new Response(null, { status: 409 })
  await click('Simulate timeout')
  assert.match(container.textContent, /The drill changed/)
  assert.notEqual(button('Simulate timeout').getAttribute('disabled'), null)
  state.respond = () => Response.json(switched)
  await click('Refresh drill')
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await click('Undo switch')
  await act(async () => t.mock.timers.tick(8000))
  assert.match(container.textContent, /Could not confirm the route/)
  state.respond = () => Response.json(switched)
  await click('Refresh drill')
  await act(async () => pending.resolve(Response.json(checked)))
  assert.match(container.textContent, /Active provider · Mock B/)
  state.respond = () => Response.json({ ...switched, revision: 3, records: [check, outage, check] })
  await click('Run health checks')
  assert.match(container.textContent, /Could not confirm the route/)
  assert.doesNotMatch(container.textContent, /Active provider · Mock A/)
})

test('provider drill rejects invalid status, progress, route and history data', () => {
  assert.equal(isDrillReport({ revision: 0, records: [], tasks: [] }), true)
  for (const patch of [
    { revision: -1 }, { records: [] }, { tasks: [task, task] }, { tasks: [{ ...task, progress_percent: 100 }] },
    { tasks: [{ ...task, provider: 'mock_b' }] }, { tasks: [null] }, { records: [null] },
    { records: [{ ...check, active: 'mock_b' }] }, { records: [{ ...check, checked_at: 'invalid' }] },
    { records: [{ ...check, primary: { ...probe, latency_ms: -1 } }] }, { records: [{ ...check, standby: outage.primary }] },
  ]) assert.equal(isDrillReport({ ...checked, ...patch }), false)
  assert.equal(isDrillReport(switched, checked, 'http503'), false)
  assert.equal(isDrillReport(checked, switched), false)
})
