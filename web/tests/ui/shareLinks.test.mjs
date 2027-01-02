import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act, h, mount, ProjectLibrary, VersionTree } from './render.mjs'

const { App } = createRequire(import.meta.url)('../../src/App.tsx')
const { window } = globalThis
const link = {
  id: '00000000-0000-4000-8000-000000000001',
  created_at: '2030-01-01T00:00:00Z', expires_at: '2030-01-01T01:00:00Z',
}
const fixture = 'a'.repeat(64)
const location = { origin: 'https://fixture.test', pathname: '/share', hash: '#' + fixture }

function context(t) {
  const old = window.location
  window.location = { ...location }
  t.after(() => { window.location = old })
  const ui = mount(t)
  const select = (name, value) => act(async () => {
    const field = ui.container.findAll('SELECT').find(el => el.getAttribute('aria-label') === name)
    assert.ok(field, name)
    field.value = value
    field.emit('change')
  })
  return { ...ui, select }
}

for (const scope of ['project', 'version']) {
  test('share links for a ' + scope + ' can be created, listed without secrets, and revoked', async t => {
    const { render, container, click, select } = context(t)
    const path = '/api/shares/' + scope + '/item'
    const requests = []
    let links = []
    const api = async (url, { method = 'GET', body } = {}) => {
      if (url.startsWith('/api/project-templates?') || url.startsWith('/api/blind-results')) return []
      if (url.startsWith('/api/projects?')) return [{ id: 'item', name: 'Fixture', description: '' }]
      if (url.startsWith('/api/songs/song/version-tree?')) return [{
        id: 'item', version_number: 1, parent_version_id: null, created_at: link.created_at,
        is_draft: true, status: null, mock: null, favorite: false, is_release: false, rating: null, blind_wins: 0, blind_total: 0,
      }]
      requests.push([url, method])
      if (method === 'DELETE') {
        assert.equal(url, '/api/shares/' + link.id)
        links = []
        return
      }
      assert.equal(url, path)
      if (method === 'GET') return links
      assert.deepEqual(JSON.parse(body), { expires_in_seconds: 3600 })
      links = [link]
      return { token: fixture, link }
    }
    await render(scope === 'project' ? h(ProjectLibrary, { api }) : h('form', null, h(VersionTree, {
      api, currentId: 'item', songId: 'song', revision: 1, allowReuse: true, base: {}, onReuse: assert.fail, latest: null,
    })))
    const label = scope === 'project' ? 'Fixture' : 'V1'
    const open = 'Share ' + scope + ' · ' + label
    await click(open)
    assert.match(container.textContent, /Check the titles and lyrics/)
    if (scope === 'project') {
      const language = value => act(async () => {
        const field = container.findAll('SELECT')[0]
        field.value = value
        field.emit('change')
      })
      await language('zh-CN')
      assert.match(container.textContent, /个人信息.*生成只读链接/)
      await language('zh-TW')
      assert.match(container.textContent, /個人資訊.*產生唯讀連結/)
      await language('en')
    }
    await select('Link expires in', '3600')
    await click('Create read-only link')
    const field = () => container.findAll('INPUT').find(el => el.getAttribute('aria-label') === 'Read-only link')
    assert.ok(field()?.value === location.origin + '/share#' + fixture)
    await click('Close sharing · ' + label)
    await click(open)
    assert.equal(field(), undefined)
    assert.match(container.textContent, /Active links · 1/)
    await click('Revoke')
    assert.match(container.textContent, /Link revoked.*Active links · 0/)
    assert.ok(requests.some(([url, method]) => url === path && method === 'POST'))
  })
}

const data = {
  project_name: 'Public fixture', expires_in_ms: 60000, user_id: 'private', credits: 123456, queue: 'queue_data',
  versions: [{ song_title: 'Synthetic', version_number: 3, revision: 7, is_release: true, params: 'secret_params',
    sections: [{ kind: 'verse', text: 'First\n<em>literal</em>', chords: ['C/E'], annotation: 'private' }] }],
}

test('public app omits credentials, hides private data, has no workspace controls and clears on revocation', async t => {
  const { render, container, select } = context(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const methods = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    methods.push(options.method)
    assert.equal(url, '/api/shared')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.ok(options.headers['X-Quya-Share'] === fixture && Object.keys(options.headers).length === 1)
    return options.method === 'GET' ? { status: 200, json: async () => data } : { status: 404 }
  })
  await render(h(App))
  assert.match(container.textContent, /Read only.*Public fixture.*Synthetic · V3.*Revision 7.*Verse.*C\/E.*First\n<em>literal/)
  assert.doesNotMatch(container.textContent, /private|123456|queue_data|secret_params/)
  for (const tag of ['INPUT', 'TEXTAREA', 'BUTTON', 'FORM', 'A', 'EM']) assert.equal(container.findAll(tag).length, 0)
  await select('Language', 'zh')
  assert.match(container.textContent, /只读.*修订 7.*主歌/)
  await select('语言', 'zh-Hant')
  assert.match(container.textContent, /唯讀.*修訂 7.*主歌/)
  await act(async () => t.mock.timers.tick(5000))
  assert.equal(methods.at(-1), 'HEAD')
  assert.match(container.textContent, /已撤銷/)
  assert.doesNotMatch(container.textContent, /Public fixture|Synthetic/)
})

test('public app rejects a malformed fragment before fetching and clears lyrics at expiry', async t => {
  const { render, container } = context(t)
  window.location.hash = '#bad'
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ status: 200, json: async () => ({ ...data, expires_in_ms: 1000 }) }))
  await render(h(App))
  assert.equal(fetch.mock.callCount(), 0)
  assert.match(container.textContent, /invalid, expired or revoked/)
  window.location.hash = location.hash
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 10
  t.mock.method(performance, 'now', () => now)
  await render(h(App, { key: 'valid' }))
  assert.match(container.textContent, /Public fixture/)
  now += 1000
  await act(async () => t.mock.timers.tick(1000))
  assert.doesNotMatch(container.textContent, /Public fixture/)
  assert.match(container.textContent, /invalid, expired or revoked/)
})
