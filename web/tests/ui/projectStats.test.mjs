import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, mount, ProjectLibrary } from './render.mjs'
import { statsPath } from '../../src/projects.ts'
import { jobStates, metrics, statsCopy, validStats } from '../../src/projectStats.ts'

const timestamp = '2027-01-02T10:30:00Z'
const totals = {
  project_id: 'p1', song_count: 2, version_count: 6, job_count: 15,
  queued: 1, running: 2, succeeded: 3, failed: 4, cancelled: 5,
  credits_spent: 12, credits_returned: 45, last_activity_at: timestamp,
}

function setup(t, count = 1) {
  const view = mount(t)
  const projects = Array.from({ length: count }, (_, i) => ({
    id: 'p' + (i + 1), user_id: 'demo-owner', name: 'Demo ' + (i + 1), description: 'Synthetic project', created_at: timestamp,
  }))
  const state = { reads: [], data: { ...totals }, songs: [{ id: 'song1', title: 'Synthetic song' }] }
  const api = async (url, { signal }) => {
    if (url.startsWith('/api/projects?')) {
      const start = Number(url.split('offset=')[1])
      return projects.slice(start, start + 21)
    }
    if (url.startsWith('/api/project-templates?')) return []
    if (url === '/api/projects/p1') return state.detail ?? projects[0]
    if (url === '/api/projects/p1/songs?limit=21&offset=0') return state.songs
    if (url.endsWith('/stats')) {
      state.reads.push({ url, signal })
      if (state.offline) throw new TypeError('Synthetic failure')
      if (state.pending) return state.pending
      return structuredClone(state.data)
    }
    assert.fail(url)
  }
  const language = lang => act(async () => {
    const select = view.container.findAll('SELECT')[0]
    select.value = lang
    select.emit('change')
  })
  return { ...view, state, language, show: () => view.render(h(ProjectLibrary, { api })) }
}

test('project statistics keys and response invariants cover all states and locales', () => {
  assert.equal(statsPath('p1'), '/api/projects/p1/stats')
  for (const copy of Object.values(statsCopy)) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(statsCopy.en).sort())
    for (const key of [...metrics, ...jobStates]) assert.ok(copy[key])
  }
  assert.equal(validStats(totals, 'p1'), true)
  for (const bad of [{ project_id: 'p2' }, { job_count: 14 }, { cancelled: undefined },
    { credits_returned: -1 }, { song_count: 0 }, { last_activity_at: 'invalid' }]) {
    assert.equal(validStats({ ...totals, ...bad }, 'p1'), false)
  }
})

test('project statistics open from the library and detail view with localized status columns and refresh', async t => {
  const { show, click, state, language, container } = setup(t)
  await show()
  assert.equal(state.reads.length, 0)
  await click('Project statistics')
  assert.equal(state.reads.at(-1).url, '/api/projects/p1/stats')
  assert.deepEqual(container.findAll('DD').map(el => el.textContent), ['2','6','15','12','45','1','2','3','4','5'])
  assert.equal(container.findAll('TIME')[0].getAttribute('dateTime'), timestamp)
  const reads = state.reads.length
  await language('zh-CN')
  assert.match(container.textContent, /排队中1运行中2已成功3已失败4已取消5/)
  assert.match(container.textContent, /取消任务的退款只计入退还积分/)
  await language('zh-TW')
  assert.match(container.textContent, /消耗點數12退還點數45/)
  assert.match(container.textContent, /最近活動/)
  assert.equal(state.reads.length, reads)
  state.data.credits_spent = 13
  await click('重新整理統計')
  assert.match(container.textContent, /消耗點數13/)
  await click('關閉統計')
  await click('專案詳情')
  assert.match(container.textContent, /Synthetic song/)
  await click('查看統計')
  assert.match(container.textContent, /消耗點數13/)
  await language('en')
  await click('Close statistics')
  assert.match(container.textContent, /Songs in this project/)
  await click('Close details')
  assert.doesNotMatch(container.textContent, /Synthetic song/)
})

test('project statistics clearly distinguish an empty project from a song without jobs', async t => {
  const { show, click, state, container, language } = setup(t)
  for (const key of [...metrics, ...jobStates]) state.data[key] = 0
  state.songs = []
  await show()
  await click('Project statistics')
  assert.match(container.textContent, /This project has no songs yet/)
  assert.ok(container.findAll('DD').every(field => field.textContent === '0'))
  await language('zh-CN')
  assert.match(container.textContent, /此项目还没有歌曲/)
  await click('项目详情')
  assert.match(container.textContent, /此项目还没有歌曲/)
  await language('zh-TW')
  assert.match(container.textContent, /此專案還沒有歌曲/)
  state.data.song_count = 1
  await click('專案統計')
  assert.match(container.textContent, /此專案還沒有生成任務/)
  assert.doesNotMatch(container.textContent, /此專案還沒有歌曲/)
})

test('project statistics reject mismatched or inconsistent responses and recover after retry', async t => {
  const { show, click, container, state, language } = setup(t)
  state.data.project_id = 'inaccessible'
  await show()
  await click('Project statistics')
  assert.match(container.textContent, /Could not verify the statistics/)
  assert.equal(container.findAll('DD').length, 0)
  state.data = { ...totals, job_count: 0 }
  await click('Retry')
  assert.equal(container.findAll('DD').length, 0)
  state.offline = true
  await language('zh-TW')
  await click('重試')
  assert.match(container.textContent, /無法核對統計資料/)
  state.offline = false
  state.data = totals
  await click('重試')
  assert.match(container.textContent, /已取消5/)
})

test('late project statistics cannot overwrite the next library page', async t => {
  const { show, click, container, state } = setup(t, 21)
  const pending = Promise.withResolvers()
  state.pending = pending.promise
  await show()
  await click('Project statistics')
  const signal = state.reads.at(-1).signal
  await click('Next projects')
  assert.equal(signal.aborted, true)
  state.pending = undefined
  state.data = { ...totals, project_id: 'p21', credits_spent: 77 }
  await click('Project statistics')
  assert.equal(state.reads.at(-1).url, '/api/projects/p21/stats')
  await act(async () => pending.resolve(totals))
  assert.match(container.textContent, /Credits spent77/)
  await click('Previous projects')
  assert.equal(container.findAll('DD').length, 0)
})

test('project details reject a foreign account response before opening statistics', async t => {
  const { show, click, container, state, language } = setup(t)
  state.detail = { id: 'p1', user_id: 'someone-else', name: 'Inaccessible name', description: '', created_at: timestamp }
  await show()
  await click('Project details')
  assert.match(container.textContent, /This project could not be opened/)
  assert.doesNotMatch(container.textContent, /Inaccessible name|View statistics|Synthetic song/)
  assert.equal(state.reads.length, 0)
  await language('zh-CN')
  assert.match(container.textContent, /无法打开此项目/)
  state.detail = undefined
  await click('重试')
  await click('查看统计')
  assert.match(container.textContent, /消耗积分12/)
})
