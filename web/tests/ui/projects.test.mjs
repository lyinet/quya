import assert from 'node:assert/strict'
import test from 'node:test'
import { ProjectLibrary, RequestError, h, mount, act } from './render.mjs'

const projectsPath = '/api/projects?limit=21&offset=0'

function setup(t, options = {}) {
  const view = mount(t)
  const state = {
    posts: [],
    edits: [],
    projects: options.projects ?? [{ id: 'project-1', user_id: 'user-1', name: 'Synthetic project', description: 'A tree', created_at: '', updated_at: '' }],
    templates: options.templates ?? [{ id: 'template-1', user_id: 'user-1', name: 'Starter tree', description: 'A tree', song_count: 2, version_count: 3, created_at: '', updated_at: '' }],
  }
  const api = async (path, { method, body } = {}) => {
    if (method === 'POST') {
      state.posts.push([path, body && JSON.parse(body)])
      if (options.failPath === path) throw new Error('synthetic conflict')
      return { id: 'created' }
    }
    if (path === projectsPath) return structuredClone(state.projects)
    if (path.startsWith('/api/project-templates?')) {
      const start = Number(path.split('offset=')[1])
      return structuredClone(state.templates.slice(start, start + 21))
    }
    const template = state.templates.find(item => path === '/api/project-templates/' + item.id)
    if (template) {
      const payload = body && JSON.parse(body)
      if (method) state.edits.push([method, path, payload])
      if (options.failPath === path) throw new RequestError('Unavailable', '不可用', 404)
      if (method === 'PATCH') {
        if (payload.name === 'Used') throw new RequestError('Taken', '重名', 409)
        template.name = payload.name
        return structuredClone(template)
      }
      if (method === 'DELETE') {
        state.templates = state.templates.filter(item => item.id !== template.id)
        return
      }
      return { template: structuredClone(template), songs: options.songs ?? [] }
    }
    assert.fail('Unexpected project API path ' + path)
  }
  return { ...view, state, render: () => view.render(h(ProjectLibrary, { api })) }
}

function changeLanguage(container, value) {
  return act(async () => {
    const select = container.findAll('SELECT')[0]
    select.value = value
    select.emit('change')
  })
}

test('project panel saves templates, clones projects and creates from templates', async t => {
  const { render, click, container, state } = setup(t)
  await render()
  assert.match(container.textContent, /Synthetic project/)
  assert.match(container.textContent, /2 songs · 3 versions/)

  await click('Save as template')
  assert.ok(container.findAll('FORM').length)
  await click('Save')
  assert.deepEqual(state.posts[0], ['/api/projects/project-1/template', { name: 'Synthetic project' }])
  assert.match(container.textContent, /Template saved\./)

  await click('Clone project')
  await click('Create project')
  assert.deepEqual(state.posts[1], ['/api/projects/project-1/clone', {
    name: 'Synthetic project copy', description: 'A tree',
  }])

  await click('Create project from template')
  await click('Create project')
  assert.deepEqual(state.posts[2], ['/api/project-templates/template-1/projects', {
    name: 'Starter tree copy', description: 'A tree',
  }])
})

test('project panel shows empty states and a localized conflict across all three languages', async t => {
  const { render, container } = setup(t, { projects: [], templates: [], failPath: '/api/projects/project-1/clone' })
  await render()
  assert.match(container.textContent, /No projects yet/)
  assert.match(container.textContent, /No templates yet/)

  await changeLanguage(container, 'zh-TW')
  assert.match(container.textContent, /還沒有專案/)
  assert.match(container.textContent, /還沒有範本/)

  // The empty state has no project action. A separate seeded panel verifies the conflict.
  const seeded = setup(t, { failPath: '/api/projects/project-1/clone' })
  await seeded.render()
  await changeLanguage(seeded.container, 'zh-CN')
  await seeded.click('克隆项目')
  await seeded.click('新建项目')
  assert.match(seeded.container.textContent, /无法确认项目变更，请刷新后再试。/)
  await changeLanguage(seeded.container, 'zh-TW')
  assert.match(seeded.container.textContent, /無法確認專案變更，請重新整理後再試。/)
})

test('template preview localizes ordered sections and missing songs, versions and lyrics', async t => {
  const { render, click, container } = setup(t, { songs: [
    { title: 'Test song', versions: [
      { version_number: 1, sections: ['verse', 'pre_chorus', 'chorus', 'verse'] },
      { version_number: 2, sections: [] },
      { version_number: 3, sections: ['bridge', 'outro'] },
    ] },
    { title: 'Empty', versions: [] },
  ] })
  await render()
  await click('Preview template')
  assert.match(container.textContent, /Starter tree · 2 songs · 3 versions/)
  assert.match(container.textContent, /Test songV1 · Verse → Pre-chorus → Chorus → Verse/)
  assert.match(container.textContent, /V2 · No lyric sections/)
  assert.match(container.textContent, /No versions yet/)
  await changeLanguage(container, 'zh-CN')
  assert.match(container.textContent, /主歌 → 预副歌 → 副歌/)
  await changeLanguage(container, 'zh-TW')
  assert.match(container.textContent, /主歌 → 預副歌 → 副歌/)
  await click('關閉預覽')
  assert.doesNotMatch(container.textContent, /Test song/)
  const empty = setup(t)
  await empty.render()
  await empty.click('Preview template')
  assert.match(empty.container.textContent, /No songs in this template/)
})

test('rename keeps input on conflict, translates feedback and refreshes after correction', async t => {
  const { render, click, container, state } = setup(t)
  await render()
  await click('Rename template')
  const input = container.findAll('INPUT')[0]
  const submit = async value => {
    await act(async () => { input.value = value; input.emit('input') })
    await click('Save name')
  }
  await submit('  ')
  assert.match(container.textContent, /1–120/)
  assert.equal(state.edits.length, 0)
  await submit('Used')
  assert.match(container.textContent, /already have a template/)
  assert.equal(input.value, 'Used')
  await changeLanguage(container, 'zh-CN')
  assert.match(container.textContent, /已有同名模板/)
  await changeLanguage(container, 'zh-TW')
  assert.match(container.textContent, /已有同名範本/)
  await changeLanguage(container, 'en')
  await submit('  Renamed  ')
  assert.deepEqual(state.edits[1], ['PATCH', '/api/project-templates/template-1', { name: 'Renamed' }])
  assert.match(container.textContent, /Template renamed\./)
  assert.match(container.textContent, /Renamed/)
  assert.doesNotMatch(container.textContent, /Starter tree/)
})

test('template deletion requires confirmation, can be cancelled and reloads an empty list', async t => {
  const { render, click, container, state } = setup(t)
  await render()
  await click('Delete template')
  assert.match(container.textContent, /Permanently delete “Starter tree”/)
  await click('Cancel')
  assert.deepEqual(state.edits, [])
  await changeLanguage(container, 'zh-TW')
  await click('刪除範本')
  assert.match(container.textContent, /現有專案會保留/)
  await changeLanguage(container, 'zh-CN')
  await click('确认删除')
  assert.deepEqual(state.edits, [['DELETE', '/api/project-templates/template-1', undefined]])
  assert.match(container.textContent, /模板已删除/)
  assert.match(container.textContent, /还没有模板/)
  assert.doesNotMatch(container.textContent, /Starter tree/)
  assert.match(container.textContent, /Synthetic project/)
})

test('unavailable template stays private and older templates are reachable', async t => {
  const { render, click, container } = setup(t, {
    templates: Array.from({ length: 21 }, (_, i) => ({ id: String(i), name: 'Demo ' + i, song_count: 0, version_count: 0 })),
    failPath: '/api/project-templates/20',
  })
  await render()
  await click('Next templates')
  await click('Preview template')
  assert.match(container.textContent, /Could not open this template/)
  await click('Delete template')
  await click('Confirm deletion')
  assert.match(container.textContent, /no longer available/)
  await click('Previous templates')
  assert.equal(container.findAll('STRONG').some(el => el.textContent === 'Demo 20'), false)
  assert.doesNotMatch(container.textContent, /no longer available/)
})
