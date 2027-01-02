import assert from 'node:assert/strict'
import test from 'node:test'
import { ProjectLibrary } from './render.mjs'
import { h, mount, act } from './render.mjs'

const projectsPath = '/api/projects?limit=21&offset=0'
const templatesPath = '/api/project-templates?limit=21&offset=0'

function setup(t, options = {}) {
  const view = mount(t)
  const state = {
    posts: [],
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
    if (path === templatesPath) return structuredClone(state.templates)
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
