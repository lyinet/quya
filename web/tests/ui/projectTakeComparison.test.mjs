import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, mount, ProjectLibrary } from './render.mjs'

const project = {
  id: '00000000-0000-4000-8000-000000000001', user_id: 'owner', name: 'Orbit', description: '',
  budget_credits: 100, created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z',
}
const takes = ['a', 'b'].map((id, index) => ({
  id, song_id: 'song-' + index, song_title: 'Song ' + index, version_number: index + 1,
  created_at: '2027-01-01T00:00:00Z', audio_url: '/api/generations/' + id + '/audio',
  params: {}, lyrics: [], wins: 0, rounds: 0,
}))

test('project Take A/B shows a retryable failure for an incomplete start response', async t => {
  const view = mount(t)
  const api = async (url, options = {}) => {
    if (url === '/api/projects?limit=21&offset=0') return [project]
    if (url === '/api/project-templates?limit=21&offset=0') return []
    if (url === `/api/projects/${project.id}/take-comparison/takes`) return takes
    if (url === `/api/projects/${project.id}/take-comparison/history`) return []
    if (url === `/api/projects/${project.id}/take-comparison` && options.method === 'POST') {
      return { round_id: 'round', project_id: project.id, a: null, b: null }
    }
    assert.fail('Unexpected request ' + url)
  }
  await view.render(h(ProjectLibrary, { api }))
  await view.click('Take A/B')
  const selects = view.container.findAll('SELECT').slice(-2)
  await act(async () => {
    selects[0].value = 'a'
    selects[0].emit('change')
    selects[1].value = 'b'
    selects[1].emit('change')
  })
  await assert.doesNotReject(async () => { await view.click('Start blind comparison') })
  assert.match(view.container.textContent, /Could not load project takes\./)
  assert.doesNotMatch(view.container.textContent, /Winner|Take A · Song/)
})
