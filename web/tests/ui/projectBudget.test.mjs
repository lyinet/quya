import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, mount, ProjectLibrary, RequestError } from './render.mjs'

const project = {
  id: '00000000-0000-4000-8000-000000000001', user_id: 'owner', name: 'Orbit', description: '',
  budget_credits: 100, created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z',
}
const emptyBudget = {
  project_id: project.id, budget_credits: 100, used_credits: 0, reserved_credits: 0, remaining_credits: 100, entries: [],
}

function setup(t, budget = emptyBudget) {
  const view = mount(t)
  const calls = []
  const state = { budget, status: 200, writes: [] }
  const api = async (url, options = {}) => {
    calls.push([url, options.method])
    if (url === '/api/projects?limit=21&offset=0') return [project]
    if (url === '/api/project-templates?limit=21&offset=0') return []
    if (url === `/api/projects/${project.id}/budget` && !options.method) {
      if (state.status !== 200) throw Object.assign(new Error('budget failed'), { status: state.status })
      return structuredClone(state.budget)
    }
    if (url === `/api/projects/${project.id}/budget` && options.method === 'PUT') {
      state.writes.push(JSON.parse(options.body))
      if (state.status !== 200) {
        throw new RequestError('Budget conflict', '预算冲突', state.status, 'project_budget_conflict')
      }
      state.budget = { ...state.budget, budget_credits: JSON.parse(options.body).budget_credits,
        remaining_credits: JSON.parse(options.body).budget_credits - state.budget.used_credits - state.budget.reserved_credits }
      return structuredClone(state.budget)
    }
    assert.fail('Unexpected request ' + url)
  }
  const render = () => view.render(h(ProjectLibrary, { api }))
  return { ...view, calls, state, render }
}

test('project budget has a real project entry, empty ledger, and saves a new cap', async t => {
  const { render, click, container, calls, state } = setup(t)
  await render()
  await click('Budget & usage')
  assert.match(container.textContent, /Project credit budget.*No generation ledger entries yet\./)
  const input = container.findAll('INPUT').at(-1)
  await act(async () => { input.value = '15'; input.emit('input') })
  await act(async () => container.findAll('FORM').at(-1).emit('submit'))
  assert.deepEqual(state.writes, [{ budget_credits: 15 }])
  assert.match(container.textContent, /Budget saved\./)
  assert.ok(calls.some(([url, method]) => url === `/api/projects/${project.id}/budget` && method === undefined))
  assert.equal(calls.at(-1)[0], `/api/projects/${project.id}/budget`)
  assert.equal(calls.at(-1)[1], 'PUT')
})

test('project budget rejects a cleared cap but accepts an explicit zero', async t => {
  const { render, click, container, button, state } = setup(t)
  await render()
  await click('Budget & usage')
  const input = container.findAll('INPUT').at(-1)
  const submit = () => act(async () => input.closest('FORM').emit('submit'))
  for (const draft of ['', '-1', '1.5', '9007199254740992']) {
    await act(async () => { input.value = draft; input.emit('input') })
    await submit()
    assert.deepEqual(state.writes, [], 'Invalid input must not send a budget update')
    assert.notEqual(button('Save budget').getAttribute('disabled'), null)
    assert.match(container.textContent, /Enter a non-negative whole number\./)
    assert.equal(state.budget.budget_credits, 100)
  }
  await act(async () => { input.value = '0'; input.emit('input') })
  assert.equal(button('Save budget').getAttribute('disabled'), null)
  assert.doesNotMatch(container.textContent, /Enter a non-negative whole number\./)
  await submit()
  assert.deepEqual(state.writes, [{ budget_credits: 0 }])
  assert.match(container.textContent, /Budget saved\..*Remaining0/)
})

test('project budget keeps usage visible and surfaces a conflict without losing the edited cap', async t => {
  const budget = { ...emptyBudget, used_credits: 10, reserved_credits: 5, remaining_credits: 85,
    entries: [{ id: 'hold', job_id: 'job', kind: 'freeze', balance_delta: -5, frozen_delta: 5, created_at: '2027-01-01T01:00:00Z' }] }
  const { render, click, container, state } = setup(t, budget)
  await render()
  await click('Budget & usage')
  assert.match(container.textContent, /Used10Reserved5Remaining85Budget ledgerReserved/)
  const input = container.findAll('INPUT').at(-1)
  await act(async () => { input.value = '10'; input.emit('input') })
  state.status = 409
  await act(async () => container.findAll('FORM').at(-1).emit('submit'))
  assert.match(container.textContent, /budget cannot be below current usage or reservations/i)
  assert.equal(input.value, '10')
})
