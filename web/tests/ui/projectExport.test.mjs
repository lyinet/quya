import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, mount, ProjectLibrary, RequestError, useWorkspaceApi } from './render.mjs'
import { archive, example, releaseExample } from '../projectArchiveFixture.mjs'
import { exportCopy, readTarEntries } from '../../src/projectExport.ts'
import { releasePackageCopy } from '../../src/releasePackageCopy.ts'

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
  const change = (tag, label, value) => act(async () => {
    const field = ui.container.findAll(tag).find(el => el.getAttribute('aria-label') === label)
    assert.ok(field, label)
    field.value = value
    field.emit(tag === 'SELECT' ? 'change' : 'input')
  })
  const waitFor = async text => {
    for (let i = 0; i < 100 && !ui.container.textContent.includes(text); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)))
    }
    assert.ok(ui.container.textContent.includes(text), 'Expected ' + text)
  }
  return { ...ui, has, change, language, state, waitFor, show: () => ui.render(h(ProjectLibrary, { api, key: state.account })) }
}

test('release package exports the selected mock versions, preserving manual prompts across languages', async t => {
  const { state, show, language, click, button, change, container, waitFor, has } = setup(t)
  for (const copy of Object.values(releasePackageCopy)) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(releasePackageCopy.en).sort())
    assert.ok(Object.values(copy).every(label => label.trim()))
  }
  state.blob = archive(releaseExample())
  await show()
  assert.equal(state.calls.length, 0)
  await click('Release package')
  await waitFor('Release checklist')
  assert.match(container.textContent, /0 \/ 2 songs ready.*Mock provider · mock-music · Balanced.*Add a cover prompt/)
  assert.notEqual(button('Prepare release package').getAttribute('disabled'), null)
  assert.ok(!has('Download verified archive'))
  await change('TEXTAREA', 'Cover prompt 1 · Morning', 'My own cover')
  await change('SELECT', 'Package version 1 · Morning', 'one')
  assert.match(container.textContent, /Choose a successful music preview/)
  await change('SELECT', 'Package version 1 · Morning', 'three')
  assert.match(container.textContent, /1 \/ 2 songs ready.*Mock provider · mock-music · Fast/)
  await language('zh-CN')
  assert.match(container.textContent, /发布前检查.*模拟供应商 · mock-music · 快速.*请填写封面提示词/)
  await click('补齐空白提示词')
  assert.match(container.textContent, /2 \/ 2 首歌曲已就绪/)
  assert.notEqual(button('补齐空白提示词').getAttribute('disabled'), null)
  await click('准备发布包')
  await waitFor('发布包校验通过')
  assert.equal(state.downloads.length, 0)
  await language('zh-TW')
  assert.match(container.textContent, /模擬供應商 · mock-music · 快速.*發布包校驗通過.*發布清單 · SHA-256/)
  assert.equal(container.findAll('CODE').length, 5)
  state.denied = true
  await click('下載發布包')
  assert.match(container.textContent, /無法開始下載/)
  state.denied = false
  await language('en')
  await click('Download release package')
  assert.deepEqual(state.downloads, [['quya-release-p1.tar', 'blob:synthetic-export']])
  assert.equal(state.calls.length, 1)
  assert.notEqual(state.file, state.blob)
  const files = readTarEntries(new Uint8Array(await state.file.arrayBuffer()),
    ['versions.json', 'lyrics.json', 'generations.json', 'cover-prompts.json', 'manifest.json', 'SHA256SUMS'])
  const read = name => JSON.parse(new TextDecoder().decode(files.get(name)))
  assert.deepEqual(read('manifest.json').tracks.map(track => track.version_id), ['three', 'child'])
  assert.equal(read('lyrics.json')[0].sections[0].text, 'Later')
  const covers = read('cover-prompts.json')
  assert.equal(covers[0].prompt, 'My own cover')
  assert.match(covers[1].prompt, /^《雲 \$&》的方形专辑封面/)
  await change('TEXTAREA', 'Cover prompt 1 · Morning', 'Revised')
  assert.ok(!has('Download release package'))
  assert.doesNotMatch(container.textContent, /Release package verified|TAR download started/)
  await click('Refresh and clear edits')
  await waitFor('0 / 2 songs ready')
  assert.equal(state.calls.length, 2)
  assert.equal(state.downloads.length, 1)
})

test('release package explains missing items per song, blocks incomplete snapshots and refuses a wrong project', async t => {
  const { state, show, click, button, change, container, waitFor, has, language } = setup(t)
  const docs = releaseExample()
  docs['lyrics.json'].splice(1, 1)
  docs['generations.json'][0].provider = null
  docs['songs.json'].push({ id: 's3', title: 'Empty', project_id: 'p1' })
  state.blob = archive(docs)
  await show()
  await click('Release package')
  await waitFor('Release checklist')
  await click('Fill blank prompts')
  assert.match(container.textContent, /1 \/ 3 songs ready.*Morning.*lacks a complete lyric snapshot.*Generation details are incomplete/)
  assert.match(container.textContent, /Empty.*Save a version for this song/)
  await change('TEXTAREA', 'Cover prompt 2 · 雲 $&', '🌙'.repeat(2001))
  assert.match(container.textContent, /Use up to 2,000 characters/)
  assert.notEqual(button('Prepare release package').getAttribute('disabled'), null)
  await language('zh-TW')
  assert.match(container.textContent, /缺少完整歌詞快照.*生成中繼資料不完整.*請先為這首歌儲存一個版本/)
  const empty = example()
  for (const name of Object.keys(empty).slice(1)) empty[name] = []
  state.blob = archive(empty)
  await click('重新整理並清空編輯內容')
  await waitFor(releasePackageCopy['zh-TW'].empty)
  assert.ok(!has('準備發布包'))
  state.blob = archive(example('other'))
  await click('重新整理並清空編輯內容')
  await waitFor(exportCopy['zh-TW'].invalid)
  assert.ok(!has('下載發布包'))
  assert.equal(state.downloads.length, 0)
})

test('release package discards a build after an edit and clears prepared files when changing panel or account', async t => {
  const { state, show, has, change, click, waitFor, container } = setup(t)
  state.blob = archive(releaseExample())
  await show()
  await click('Release package')
  await waitFor('Release checklist')
  await click('Fill blank prompts')
  const delayed = Promise.withResolvers()
  const subtle = globalThis.crypto.subtle
  const digest = t.mock.method(subtle, 'digest', () => delayed.promise)
  await click('Prepare release package')
  assert.equal(digest.mock.callCount(), 1)
  await change('SELECT', 'Package version 1 · Morning', 'three')
  digest.mock.restore()
  await act(async () => delayed.resolve(new ArrayBuffer(32)))
  assert.ok(!has('Download release package'))
  assert.doesNotMatch(container.textContent, /Package verification failed/)
  await click('Prepare release package')
  await waitFor('Download release package')
  await click('Export project')
  await waitFor('Download verified archive')
  assert.ok(!has('Download release package'))
  await click('Release package')
  await waitFor('0 / 2 songs ready')
  await click('Fill blank prompts')
  await click('Prepare release package')
  await waitFor('Download release package')
  state.account = 'b'
  await show()
  assert.ok(!has('Download release package'))
  assert.deepEqual(state.downloads, [])
})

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
