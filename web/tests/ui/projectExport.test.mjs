import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, mount, ProjectLibrary, RequestError, useWorkspaceApi } from './render.mjs'
import { archive, example } from '../projectArchiveFixture.mjs'
import { exportCopy } from '../../src/projectExport.ts'

function setup(t) {
  const ui = mount(t)
  const state = { calls: [], account: 'a', blob: archive(), downloads: [], revoked: [] }
  const api = async (url, options) => {
    if (url.startsWith('/api/projects?')) return [{ id: 'p1', user_id: state.account, name: 'Sea / 夜', description: '' }]
    if (url.startsWith('/api/project-templates?')) return []
    assert.equal(url, '/api/projects/p1/export')
    assert.equal(options.responseType, 'blob')
    assert.equal(options.redirect, 'error')
    state.calls.push(options.signal)
    if (state.error) throw state.error
    return state.blob
  }
  const create = globalThis.document.createElement
  t.mock.method(globalThis.URL, 'createObjectURL', file => {
    state.file = file
    return 'blob:synthetic-export'
  })
  t.mock.method(globalThis.URL, 'revokeObjectURL', url => state.revoked.push(url))
  t.mock.method(globalThis.document, 'createElement', name => {
    const element = create(name)
    if (name === 'a') element.click = () => {
      if (state.denied) throw new TypeError()
      state.downloads.push([element.download, element.href])
    }
    return element
  })
  const language = value => act(async () => {
    const select = ui.container.findAll('SELECT')[0]
    select.value = value
    select.emit('change')
  })
  const has = name => ui.container.findAll('BUTTON').some(item => item.textContent === name)
  const waitFor = async text => {
    for (let i = 0; i < 100 && !ui.container.textContent.includes(text); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)))
    }
    assert.ok(ui.container.textContent.includes(text), 'Expected ' + text)
  }
  return { ...ui, has, language, state, waitFor, show: () => ui.render(h(ProjectLibrary, { api, key: state.account })) }
}

test('project export verifies once before download and retains the same snapshot across three languages', async t => {
  const { state, show, language, click, container, waitFor } = setup(t)
  await show()
  assert.equal(state.calls.length, 0)
  await click('Export project')
  await waitFor('All five files verified')
  assert.equal(state.downloads.length, 0)
  assert.deepEqual(container.findAll('DD').map(field => field.textContent), ['1', '2', '1', '1'])
  assert.equal(container.findAll('CODE').length, 5)
  for (const code of container.findAll('CODE')) assert.match(code.textContent, /^[a-f0-9]{64}$/)
  await language('zh-CN')
  assert.match(container.textContent, /五份文件均已通过校验/)
  await language('zh-TW')
  assert.match(container.textContent, /檢視清單/)
  state.denied = true
  await click('下載已校驗的專案封存檔')
  assert.match(container.textContent, /無法開始下載/)
  await language('en')
  state.denied = false
  await click('Download verified archive')
  assert.equal(state.calls.length, 1)
  assert.equal(state.file, state.blob)
  assert.deepEqual(state.downloads, [['quya-project-p1.tar', 'blob:synthetic-export']])
  assert.match(container.textContent, /TAR download started/)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(state.revoked, ['blob:synthetic-export', 'blob:synthetic-export'])
})

test('project export distinguishes empty projects and missing lyrics and jobs from access and integrity errors', async t => {
  const { state, show, click, has, waitFor, container } = setup(t)
  state.error = new RequestError('Unavailable', '不可用', 404)
  await show()
  await click('Export project')
  await waitFor(exportCopy.en.unavailable)
  assert.ok(!has(exportCopy.en.download))
  state.error = new TypeError()
  await click('Retry export')
  await waitFor(exportCopy.en.failed)
  state.error = undefined
  state.blob = archive(example('other'))
  await click('Retry export')
  await waitFor(exportCopy.en.invalid)
  assert.ok(!has(exportCopy.en.download))
  assert.equal(state.downloads.length, 0)
  const data = example()
  for (const key of Object.keys(data).slice(1)) data[key] = []
  state.blob = archive(data)
  await click('Retry export')
  await waitFor(exportCopy.en.empty)
  assert.ok(has(exportCopy.en.download))
  data['songs.json'] = example()['songs.json']
  state.blob = archive(data)
  await click('Prepare a new archive')
  await waitFor(exportCopy.en.noJobs)
  assert.ok(container.textContent.includes(exportCopy.en.noVersions))
  assert.ok(container.textContent.includes(exportCopy.en.noLyrics))
  assert.ok(!container.textContent.includes(exportCopy.en.empty))
})

test('project export drops late results on closing, switching accounts and moving to trash', async t => {
  const { state, show, click, has, container, waitFor } = setup(t)
  await show()
  for (const action of ['Close export', 'Switch', 'Move to trash']) {
    const deferred = Promise.withResolvers()
    state.blob = deferred.promise
    await click('Export project')
    await waitFor(exportCopy.en.loading)
    const signal = state.calls.at(-1)
    if (action === 'Switch') {
      state.account = 'b'
      await show()
    } else await click(action)
    assert.ok(signal.aborted)
    await act(async () => deferred.resolve(archive()))
    assert.ok(!has(exportCopy.en.download))
    assert.ok(!container.textContent.includes(exportCopy.en.verified))
    assert.deepEqual(state.downloads, [])
  }
})

test('project export rejects HTTP partial content and unexpected media types before reading an archive', async t => {
  const view = mount(t)
  let api
  function Client() {
    api = useWorkspaceApi({ session: {}, setSession: assert.fail })
    return null
  }
  await view.render(h(Client))
  const file = archive()
  let status = 206
  let type = 'application/x-tar'
  t.mock.method(globalThis, 'fetch', async () => new Response(file, { status, headers: { 'Content-Type': type } }))
  const read = () => api('/api/projects/p1/export', { responseType: 'blob' })
  await assert.rejects(read(), TypeError)
  status = 200
  type = 'application/json'
  await assert.rejects(read(), TypeError)
  type = 'application/x-tar'
  assert.equal((await read()).size, file.size)
})
