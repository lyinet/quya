import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act, h, mount } from './render.mjs'
import { allCredits, chargedCredits, isCreditReport, reconcile } from '../../src/creditAudit.ts'

const require = createRequire(import.meta.url)
const { App } = require('../../src/App.tsx')
const project = '00000000-0000-4000-8000-000000000001'
const job = '00000000-0000-4000-8000-000000000002'
const hold = '00000000-0000-4000-8000-000000000003'
const row = {
  id: hold, job_id: job, project_id: project, hold_id: hold, song_title: 'Stars',
  kind: 'freeze', created_at: '2026-01-01T00:00:00Z', balance_delta: '-20', frozen_delta: '20',
}
const report = {
  account: { balance: '38', frozen: '0', ledger_balance: '38', ledger_frozen: '0' },
  totals: { entries: 2, added: '0', reserved: '20', charged: '12', returned: '8' },
  projects: [{ id: project, name: 'Orbit' }],
  entries: [{ ...row, id: '00000000-0000-4000-8000-000000000004', kind: 'settle', balance_delta: '8', frozen_delta: '-20' }, row],
}
const empty = { ...report, entries: [], totals: { entries: 0, added: '0', reserved: '0', charged: '0', returned: '0' } }

function browser(t, signedIn = true) {
  const calls = []
  const store = new Map()
  if (signedIn) store.set('quya.auth.session', JSON.stringify({
    accessToken: 'synthetic', refreshToken: 'synthetic', user: { id: 'fixture', display_name: 'Demo', email: 'demo@example.invalid' },
  }))
  const local = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
  const location = { pathname: signedIn ? '/' : '/credits' }
  const visit = (state, _, path) => {
    window.history.state = state
    if (path) location.pathname = path
  }
  // App renders an SVG in the header. Scope this DOM shim to this suite.
  const create = document.createElementNS
  document.createElementNS = (namespaceURI, name) => Object.assign(document.createElement(name), { namespaceURI })
  const previous = { ...window }
  const initial = { localStorage: globalThis.localStorage, fetch: globalThis.fetch }
  Object.assign(window, { location, history: { replaceState: visit, pushState: visit }, scrollTo() {},
    localStorage: local, setTimeout, clearTimeout })
  globalThis.localStorage = local
  const state = { data: report, status: 200 }
  globalThis.fetch = async (url, options) => {
    if (url === '/api/health') return Response.json({})
    assert.ok(url.startsWith('/api/credits/audit?'))
    assert.equal(options.method, undefined)
    assert.equal(options.cache, 'no-store')
    calls.push(url)
    return Response.json(state.data, { status: state.status })
  }
  t.after(() => {
    document.createElementNS = create
    for (const key of Object.keys(window)) if (!(key in previous)) delete window[key]
    Object.assign(window, previous)
    Object.assign(globalThis, initial)
  })
  const view = mount(t)
  return { ...view, calls, state, location, open: () => view.render(h(App)) }
}

test('credit audit opens from Credits in English and keeps filters through both Chinese locales', async t => {
  const { open, location, click, container, calls, state } = browser(t)
  await open()
  await click('Credits')
  assert.equal(location.pathname, '/credits')
  assert.deepEqual(calls, ['/api/credits/audit?limit=20&offset=0'])
  assert.match(container.textContent, /Credit ledger.*Account reconciliation.*Balances match/)
  assert.match(container.textContent, /Charged12Returned8/)
  assert.equal(container.findAll('ARTICLE').length, 2)
  const select = (index, value) => act(async () => {
    const control = container.findAll('SELECT')[index]
    control.value = value
    control.emit('change')
  })
  await select(1, project)
  await act(async () => container.findAll('FORM')[0].emit('submit'))
  assert.ok(calls.at(-1).endsWith('&project_id=' + project))
  await click('Filter by this job')
  assert.ok(calls.at(-1).endsWith('&project_id=' + project + '&job_id=' + job))
  await select(0, 'zh-CN')
  assert.match(container.textContent, /积分账本.*账户对账.*余额一致.*第 1–2 条，共 2 条/)
  await select(0, 'zh-TW')
  assert.match(container.textContent, /積分帳本.*帳戶對帳.*餘額一致.*第 1–2 筆，共 2 筆/)
  assert.equal(calls.length, 3)
  state.data = empty
  await click('重新整理帳本')
  assert.match(container.textContent, /沒有符合篩選條件的流水/)
  await click('清除篩選')
  assert.equal(calls.at(-1), calls[0])
  assert.match(container.textContent, /尚無積分流水/)
})

test('credit audit requires a session for direct links', async t => {
  const { open, location, calls, container } = browser(t, false)
  await open()
  assert.equal(location.pathname, '/login')
  assert.equal(window.history.state.from, '/credits')
  assert.deepEqual(calls, [])
  assert.doesNotMatch(container.textContent, /Credit ledger|Credits/)
})

test('credit audit suppresses incomplete and forbidden reports and detects offsetting differences', async t => {
  const { open, state, click, container } = browser(t)
  await open()
  state.status = 206
  await click('Credits')
  assert.match(container.textContent, /Could not load the ledger/)
  state.status = 403
  await click('Try again')
  assert.match(container.textContent, /do not have access/)
  assert.doesNotMatch(container.textContent, /Orbit|Stars/)
  state.status = 200
  state.data = { ...report, account: { ...report.account, balance: '37', frozen: '1' } }
  await click('Try again')
  assert.match(container.textContent, /Balances differ/)
  assert.deepEqual(container.findAll('TD').map(el => el.textContent), ['37', '38', '-1', '1', '0', '1'])
})

test('credit audit keeps exact large balances and rejects mismatched jobs, missing rows and repeated postings', () => {
  const account = { ...report.account, balance: '9223372036854775807', ledger_balance: '9223372036854775806' }
  assert.deepEqual(reconcile(account), { balance: 1n, frozen: 0n, matches: false })
  assert.equal(chargedCredits(report.entries[0]), 12n)
  assert.equal(chargedCredits(row), 0n)
  assert.ok(isCreditReport(report, { job, project, offset: 0 }))
  assert.ok(!isCreditReport(report, { ...allCredits, job: hold }))
  assert.ok(!isCreditReport({ ...report, entries: [row] }, allCredits))
  assert.ok(!isCreditReport({ ...report, entries: [row, row] }, allCredits))
  assert.ok(!isCreditReport({ ...report, account: { ...account, balance: 12 } }, allCredits))
})

for (const action of ['Refresh ledger', 'Try again', 'Next page']) {
  test('credit audit preserves pending project and job edits on ' + action, async t => {
    const { open, click, container, calls, state } = browser(t)
    await open()
    if (action === 'Next page') {
      state.data = { ...report, totals: { ...report.totals, entries: 21 },
        entries: Array.from({ length: 20 }, (_, i) => ({
          ...row, id: '00000000-0000-4000-8000-' + String(100 + i).padStart(12, '0'),
        })) }
    }
    await click('Credits')
    if (action === 'Try again') {
      state.status = 503
      await click('Refresh ledger')
      state.status = 200
    }
    const select = container.findAll('SELECT')[1]
    const input = container.findAll('INPUT')[0]
    await act(async () => {
      select.value = project
      select.emit('change')
      input.value = job
      input.emit('input')
    })
    assert.equal(input.value, job)
    if (action === 'Next page') state.data = { ...state.data, entries: [row] }
    await click(action)
    // Reads still use the applied scope until the form is explicitly submitted.
    const offset = action === 'Next page' ? 20 : 0
    assert.equal(calls.at(-1), '/api/credits/audit?limit=20&offset=' + offset)
    assert.equal(input.value, job)
    state.data = report
    await act(async () => container.findAll('FORM')[0].emit('submit'))
    assert.equal(calls.at(-1), calls[0] + '&project_id=' + project + '&job_id=' + job)
    await click('Clear filters')
    assert.equal(input.value, '')
    assert.equal(calls.at(-1), calls[0])
  })
}
