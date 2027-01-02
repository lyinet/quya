import assert from 'node:assert/strict'
import test from 'node:test'
import { act, DraftEditor, h, mount, RequestError } from './render.mjs'
import { generationTaskCopy } from '../../src/generationTaskCopy.ts'
import { applyProgress, isGenerationSnapshot } from '../../src/generations.ts'

const base = '/api/generations'
const title = 'Generation task center'
function job(id, status, revision = 2) {
  const success = status === 'succeeded'
  const queued = status === 'queued'
  return {
    id, revision, source_draft_id: 'draft', snapshot_revision: revision, attached_version_id: null,
    status, attempts: queued ? 0 : 1, progress_percent: success ? 100 : status === 'running' ? 10 : 0,
    mock: true, mock_reason: 'missing_key', provider_profile: 'balanced', params: {},
    queue_version: 1, queue_position: queued ? 1 : null, estimated_wait_seconds: queued ? 1 : null,
    error_code: status === 'failed' ? 'simulated_failure' : null, cost_credits: success ? 5 : 0,
    created_at: '2030-01-02T00:00:00Z', version_id: success ? 'child-' + id : null,
    version_number: success ? 3 : null, audio_url: success ? base + '/' + id + '/audio' : null,
  }
}

function fixture(t, initial = []) {
  const view = mount(t)
  const state = { rows: initial, posts: [], writes: [], streams: [], next: 'queued',
    draft: { id: 'draft', version_id: 'original', version_number: 1, project_id: 'project',
      project_name: 'Synthetic', song_id: 'song', song_title: 'Synthetic', revision: 2, head_revision: 2,
      direction: { title: 'Synthetic', genre: 'folk' }, sections: [{ kind: 'verse', text: 'Fixture' }] } }
  const active = () => state.rows.find(row => row.source_draft_id === 'draft' && row.revision === state.draft.revision)
  const readDraft = () => ({ ...state.draft, generation_id: active()?.id ?? null })
  async function api(path, { method, body, signal } = {}) {
    if (method === 'PUT') {
      const data = JSON.parse(body)
      state.writes.push(data)
      if (state.wrongSave) return { ...readDraft(), id: 'other' }
      state.draft = { ...state.draft, sections: data.sections, revision: data.revision + 1, head_revision: data.revision + 1 }
      return readDraft()
    }
    if (method === 'POST') {
      const input = body && JSON.parse(body)
      state.posts.push([path, input])
      if (path === base) {
        if (state.lost) throw new TypeError('offline')
        const row = job('job-' + state.posts.length, state.next, input.revision)
        state.rows.unshift(row)
        return { ...row }
      }
      const row = state.rows.find(item => path.startsWith(base + '/' + item.id + '/'))
      if (path.endsWith('/cancel')) {
        Object.assign(row, job(row.id, 'cancelled', row.revision), { stage: undefined })
        return { ...row }
      }
      if (path.endsWith('/attachment')) {
        if (state.mismatch) return { ...row, attached_version_id: row.version_id, snapshot_revision: 1 }
        if (state.conflict) throw new RequestError('Conflict', '冲突', 409)
        for (const item of state.rows) {
          if (item.snapshot_revision === row.snapshot_revision && item.source_draft_id === row.source_draft_id) {
            item.attached_version_id = input.attached ? row.version_id : null
          }
        }
        return { ...row }
      }
      assert.fail('Unexpected action ' + path)
    }
    if (path === base + '/queue') {
      return { queue_version: 1, queued_count: state.rows.filter(item => item.status === 'queued').length }
    }
    if (path === '/api/songs/song/generations') return structuredClone(state.rows)
    if (path.endsWith('/events')) {
      let close
      return new ReadableStream({
        start(controller) {
          state.streams.push({ signal, send(row) {
            const frame = 'event: job\ndata: ' + JSON.stringify({ ...row, job_id: row.id }) + '\n\n'
            controller.enqueue(new globalThis.TextEncoder().encode(frame))
          } })
          close = () => controller.close()
          signal.addEventListener('abort', close, { once: true })
        },
        cancel() { signal.removeEventListener('abort', close) },
      })
    }
    if (path.endsWith('/audio')) return new globalThis.Blob(['fixture'], { type: 'audio/wav' })
    if (path.startsWith(base + '/')) return { ...state.rows.find(row => path === base + '/' + row.id) }
    if (path === '/api/providers/status') return { revision: 1, providers: [] }
    return []
  }
  const render = () => view.render(h(DraftEditor, { api, draft: readDraft(), navigate: assert.fail }))
  const reopen = async () => { await view.render(null); await render() }
  const panel = () => view.container.findAll('SECTION').find(el => el.getAttribute('class') === 'generation-tasks')
  const text = () => panel().textContent
  const input = () => view.container.findAll('TEXTAREA')[0]
  const edit = value => act(async () => { input().value = value; input().emit('input') })
  const advance = (status, stage, percent) => act(async () => {
    const row = active()
    Object.assign(row, job(row.id, status, row.revision), stage
      ? { stage, progress_percent: percent } : { stage: undefined })
    state.streams.at(-1).send(row)
  })
  return { ...view, state, render, reopen, panel, text, input, edit, advance }
}

test('generation task center queues a saved draft, resumes progress, attaches once and undoes after saving and reopening', async t => {
  const { state, render, container, text, input, advance, click, button, edit, reopen } = fixture(t)
  await render()
  assert.ok(container.textContent.includes(title))
  assert.match(text(), /No tasks for this draft yet/)
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: 'draft', revision: 2, provider_profile: 'balanced' }]])
  assert.match(container.textContent, /No provider key is configured/)
  assert.match(text(), /Queued · 0%/)
  await advance('running', 'preparing', 25)
  assert.match(text(), /25%.*Preparing the saved revision/)
  await advance('running', 'rendering', 60)
  await reopen()
  assert.match(text(), /60%.*Generating the test tone/)
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '60')
  await advance('running', 'saving', 90)
  assert.match(text(), /90%.*Saving the WAV preview/)
  await advance('succeeded')
  assert.match(text(), /R2 · V3.*Completed · 100%/)
  await edit('Later edit')
  await act(async () => {
    const attach = button('Attach result')
    attach.emit('click')
    attach.emit('click')
  })
  assert.equal(state.posts.length, 2)
  assert.deepEqual(state.posts[1], [base + '/job-1/attachment',
    { draft_id: 'draft', snapshot_revision: 2, version_id: 'child-job-1', attached: true }])
  assert.match(text(), /Attached · R2 ← V3/)
  assert.equal(input().value, 'Later edit')
  await act(async () => { button('Save draft').closest('FORM').emit('submit') })
  assert.equal(state.draft.revision, 3)
  await reopen()
  assert.match(text(), /Attached · R2 ← V3/)
  await click('Undo attachment')
  assert.equal(state.posts[2][1].attached, false)
  await reopen()
  assert.equal(state.draft.sections[0].text, 'Later edit')
  assert.match(text(), /R2 · V3.*Attach result/)
  assert.doesNotMatch(text(), /Undo attachment/)
  assert.equal(state.writes.length, 1)
  assert.equal(state.rows.length, 1)
})

test('generation task center cancels a running attempt and retries one failure without duplicate results', async t => {
  const { state, render, advance, click, text, reopen } = fixture(t)
  await render()
  await click('Simulate one failure')
  await advance('failed')
  assert.match(text(), /Failed/)
  await click('Retry generation')
  assert.equal(state.posts[1][1].retry_of, 'job-1')
  assert.equal(state.posts[1][1].simulate_failure, undefined)
  await advance('running', 'rendering', 60)
  const stream = state.streams.at(-1)
  await click('Cancel this preview')
  assert.ok(stream.signal.aborted)
  assert.match(text(), /Cancelled.*Failed/)
  assert.doesNotMatch(text(), /Attach result|Retry generation/)
  await click('Generate again')
  assert.equal(state.posts[3][1].retry_of, 'job-2')
  await advance('succeeded')
  await click('Attach result')
  await reopen()
  assert.equal(text().match(/Undo attachment/g)?.length, 1)
  assert.equal(state.posts.filter(([path]) => path.endsWith('/attachment')).length, 1)
  assert.deepEqual(state.rows.map(row => row.status), ['succeeded', 'cancelled', 'failed'])
})

test('generation task center saves and queues only a confirmed revision and preserves a save on submission failure', async t => {
  const { state, render, edit, click, container, input, text } = fixture(t)
  await render()
  await edit('Edited')
  state.wrongSave = true
  await click('Save and generate')
  assert.equal(state.posts.length, 0)
  state.wrongSave = false
  state.lost = true
  await click('Save and generate')
  assert.equal(state.draft.revision, 3)
  assert.match(container.textContent, /Draft saved. Submission could not be confirmed/)
  assert.equal(input().value, 'Edited')
  state.lost = false
  await edit('New revision')
  await click('Save and generate')
  assert.equal(state.posts.length, 2)
  assert.equal(state.posts[1][1].revision, 4)
  assert.match(text(), /R4.*Queued · 0%/)
})

test('generation task center rejects mismatched receipts and scopes checkouts and replays to this draft', async t => {
  const other = { ...job('other', 'succeeded'), source_draft_id: 'other', version_number: 91 }
  const old = { ...job('old', 'succeeded', 7), snapshot_revision: 2, version_number: 4 }
  const { state, render, click, text } = fixture(t, [other, old, job('new', 'succeeded')])
  await render()
  assert.doesNotMatch(text(), /V91/)
  state.mismatch = true
  await click('Attach result')
  assert.match(text(), /Could not confirm the attachment/)
  assert.doesNotMatch(text(), /Undo attachment/)
  state.mismatch = false
  state.conflict = true
  await click('Attach result')
  assert.match(text(), /Another result is attached/)
  state.conflict = false
  await click('Attach result')
  assert.equal(state.posts[2][1].snapshot_revision, 2)
  assert.match(text(), /Attached · R2 ← V4.*Already attached/)
  assert.equal(other.attached_version_id, null)
})

test('generation task center translates all actions and keeps the same attachment through language changes', async t => {
  const { render, container, text, click, state } = fixture(t, [job('done', 'succeeded')])
  await render()
  for (const lang of ['en', 'zh', 'zh-Hant']) {
    const copy = generationTaskCopy[lang]
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(generationTaskCopy.en).sort())
    assert.ok(Object.values(copy).every(value => value.trim()))
    await act(async () => {
      const select = container.findAll('SELECT')[0]
      select.value = lang === 'zh-Hant' ? 'zh-TW' : lang
      select.emit('change')
    })
    assert.ok(container.textContent.includes(copy.title))
    assert.ok(text().includes(copy.hint))
    if (lang === 'en') await click(copy.attach)
    assert.ok(text().includes(copy.undo))
  }
  await click('復原掛載')
  assert.ok(text().includes('掛載結果'))
  assert.equal(state.posts.length, 2)
})

test('generation task center keeps live percentages monotonic within each attempt and rejects inconsistent snapshots', () => {
  const running = { ...job('live', 'running'), stage: 'saving', progress_percent: 90 }
  assert.ok(isGenerationSnapshot(running))
  for (const invalid of [{ progress_percent: 60 }, { snapshot_revision: 3 }, { source_draft_id: '' },
    { attached_version_id: {} }, { snapshot_revision: null, attached_version_id: 'child' }]) {
    assert.equal(isGenerationSnapshot({ ...running, ...invalid }), false)
  }
  const late = { ...running, stage: 'preparing', progress_percent: 25 }
  assert.equal(applyProgress(running, late).progress_percent, 90)
  const waiting = applyProgress(running, { status: 'queued', attempts: 1, error_code: 'provider_timeout' })
  assert.equal(waiting.progress_percent, 0)
  assert.equal(waiting.stage, undefined)
  assert.equal(applyProgress(waiting, { status: 'running', attempts: 2, stage: 'preparing' }).progress_percent, 25)
})
