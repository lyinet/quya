import assert from 'node:assert/strict'
import test from 'node:test'
import { act, DraftEditor, GenerationPanel, h, mount, ProfileAccount, RequestError, useWorkspaceApi } from './render.mjs'

const base = '/api/generations'
const queuePath = base + '/queue'
const pausePath = queuePath + '/pause'
const cancelAllPath = queuePath + '/cancel-all'
const retryFailedPath = queuePath + '/retry-failed'
const copiesPath = '/api/provider-profiles'
const defaultPath = '/api/provider-profiles/default'
const duplicatePath = '/api/provider-profiles/duplicate'
const renamePath = '/api/provider-profiles/rename'
const deletePath = '/api/provider-profiles/delete'
const providerStatusPath = '/api/providers/status'
const providerSnapshot = {
  revision: 1,
  providers: [
    { id: 'mock', status: 'available', enabled: true },
    { id: 'live', status: 'unconfigured', enabled: false },
  ],
}
const historyPath = '/api/songs/song/generations'
const draft = { id: 'draft', revision: 2, song_id: 'song', generation_id: 'current' }

function job(id, status, revision = 2) {
  return {
    id, revision, status, attempts: status === 'queued' ? 0 : 1,
    mock: true, mock_reason: 'offline', params: { direction: { genre: 'folk' } },
    created_at: '2026-12-31T20:00:00Z', error_code: null, cost_credits: 0,
    version_id: null, version_number: null, audio_url: null,
    queue_position: status === 'queued' ? 3 : null,
    estimated_wait_seconds: status === 'queued' ? 4 : null,
    queue_version: 1,
  }
}

function accountQueue(rows) {
  return { queued_count: rows.filter(row => row.status === 'queued').length,
    queue_version: rows[0]?.queue_version ?? 0 }
}

function setup(t, initial, options = {}) {
  const view = mount(t)
  const state = { rows: initial, posts: [], streams: [], versions: [], historyReads: 0, accountReads: 0 }
  async function api(path, { method, signal, body } = {}) {
    if (path === copiesPath) return state.copies ? state.copies(signal, method ?? 'GET') : []
    if (path === providerStatusPath) {
      if (state.providerStatus) return state.providerStatus(signal)
      return providerSnapshot
    }
    if (method === 'POST') {
      state.posts.push([path, body && JSON.parse(body)])
      return state.respond(path)
    }
    if (path === queuePath) {
      state.accountReads++
      return state.account ? state.account(signal) : accountQueue(state.rows)
    }
    if (path === historyPath) {
      state.historyReads++
      if (state.history) return state.history(signal)
      if (state.historyError) throw new TypeError()
      return structuredClone(state.rows)
    }
    if (path.endsWith('/events')) {
      let close
      return new ReadableStream({
        start(controller) {
          state.streams.push({ path, signal, send(event) {
            const frame = 'event: job\ndata: ' + JSON.stringify(event) + '\n\n'
            controller.enqueue(new globalThis.TextEncoder().encode(frame))
          } })
          if (options.disconnect) return controller.close()
          close = () => controller.close()
          signal.addEventListener('abort', close, { once: true })
        },
        cancel() { signal.removeEventListener('abort', close) },
      })
    }
    if (options.tree && path === '/api/songs/song/version-tree?limit=100&offset=0') {
      state.treeReads = (state.treeReads ?? 0) + 1
      return structuredClone(state.nodes)
    }
    if (options.tree && path.endsWith('/audio')) {
      state.audioReads = (state.audioReads ?? 0) + 1
      state.audio = path
      return new globalThis.Blob(['synthetic'], { type: 'audio/wav' })
    }
    if (state.detail) return state.detail(path, signal)
    const detail = state.rows.find(item => path === base + '/' + item.id)
    assert.ok(detail, 'Unexpected detail request ' + path)
    return structuredClone(detail)
  }
  const render = () => options.tree ? view.render(h(DraftEditor, {
    api, navigate: assert.fail, draft: {
      ...draft, generation_id: null, version_id: 'original', version_number: 1,
      song_title: 'Synthetic song', project_name: 'Synthetic project', direction: { title: 'Orbit', genre: 'folk' },
      sections: [{ kind: 'verse', text: 'Test line' }], reuse: null,
    },
  })) : view.render(h(ProfileAccount.Provider, { value: options.accountId }, h(GenerationPanel, {
    api, draft: options.noPreview ? { ...draft, generation_id: null } : draft,
    dirty: !!options.dirty, onVersion: version => state.versions.push(version),
  })))
  return { ...view, render, state, language: value => changeLanguage(view.container, value) }
}

function changeLanguage(container, value) {
  return act(async () => {
    const select = container.findAll('SELECT')[0]
    select.value = value
    select.emit('change')
  })
}

function historySearch(container) {
  const input = container.findAll('INPUT').find(node => node.type === 'search' &&
    node.closest('SECTION')?.getAttribute('class') === 'generation-history')
  assert.ok(input, 'Missing generation history search')
  return input
}

function searchHistory(container, value) {
  return act(async () => {
    const input = historySearch(container)
    input.value = value
    input.emit('input')
  })
}

function historyResults(container) {
  const id = historySearch(container).getAttribute('aria-describedby')
  const status = container.findAll('P').find(node => node.getAttribute('id') === id)
  assert.equal(status?.getAttribute('role'), 'status')
  return status.textContent
}

function historyClipboard(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
  const writes = []
  const texts = []
  const clipboard = { writeText(text) {
    texts.push(text)
    try { writes.push(JSON.parse(text)) } catch { /* Non-JSON copies are kept in texts. */ }
    return clipboard.pending?.promise ?? Promise.resolve()
  } }
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: clipboard })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis.navigator, 'clipboard', previous)
    else delete globalThis.navigator.clipboard
  })
  return { clipboard, writes, texts }
}

function assertHistorySort(container, active, labels = ['Sort history', 'Newest first', 'Oldest first', 'Title A–Z']) {
  const legend = container.findAll('LEGEND').find(el => el.textContent === labels[0])
  assert.ok(legend, 'Missing ' + labels[0])
  const buttons = legend.closest('FIELDSET').findAll('BUTTON')
  assert.deepEqual(buttons.map(el => el.textContent), labels.slice(1))
  for (const [index, button] of buttons.entries()) {
    assert.equal(button.getAttribute('type'), 'button')
    assert.equal(button.getAttribute('aria-pressed'), String(active === index))
    assert.equal(button.getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  }
}

function historyRevisions(container) {
  return container.findAll('ARTICLE').map(row => Number(row.findAll('STRONG')[0].textContent.split(' ').at(-1)))
}

function historySelect(container, label) {
  const control = historySearch(container).closest('SECTION').findAll('SELECT')
    .find(select => select.closest('LABEL').textContent === label + select.textContent)
  assert.ok(control, 'Missing history filter ' + label)
  assert.equal(control.getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  return control
}

function historyOptions(container, label) {
  return historySelect(container, label).findAll('OPTION').map(option => option.textContent)
}

function chooseHistory(container, label, value) {
  return act(async () => {
    const select = historySelect(container, label)
    assert.equal(select.getAttribute('disabled'), null)
    assert.ok(select.options.some(option => option.getAttribute('value') === value), 'Missing option ' + value)
    select.value = value
    select.emit('change')
  })
}

function assertHistoryDates(container, counts, selected = 0,
  labels = ['Creation date (local time)', 'All dates', 'Today', 'Last 7 days', 'Last 30 days', 'Older']) {
  const legend = container.findAll('LEGEND').find(el => el.textContent === labels[0])
  assert.ok(legend, 'Missing ' + labels[0])
  const buttons = legend.closest('FIELDSET').findAll('BUTTON')
  assert.deepEqual(buttons.map(el => el.textContent), labels.slice(1).map((label, i) => label + ' (' + counts[i] + ')'))
  for (const [index, button] of buttons.entries()) {
    assert.equal(button.getAttribute('type'), 'button')
    assert.equal(button.getAttribute('aria-pressed'), String(selected === index))
    assert.equal(button.getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  }
}

for (const [scenario, year, month, day] of [
  ['spring transition and leap day', 2028, 2, 14], ['fall transition', 2027, 10, 9], ['new year', 2027, 0, 2],
]) {
  test('history date boundaries use local calendar days across ' + scenario, async t => {
    const midnight = days => new Date(year, month, day + days).getTime()
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: midnight(0) })
    const iso = ms => new Date(ms).toISOString()
    // The written day can differ from the local day. Keep sub-millisecond precision at midnight.
    const offset = ms => iso(ms - 12 * 3600_000).replace('Z', '999-12:00')
    const rows = [
      iso(midnight(1)), iso(midnight(1) - 1), offset(midnight(0)), offset(midnight(0) - 1),
      iso(midnight(-6)), iso(midnight(-6) - 1), iso(midnight(-29)), iso(midnight(-29) - 1),
    ].map((created_at, index) => ({ ...job('day' + index, 'succeeded', 8 - index), created_at }))
    const { render, container, click } = setup(t, rows, { noPreview: true })
    await render()
    const counts = [8, 2, 4, 6, 1]
    assertHistoryDates(container, counts)
    for (const [name, selected, revisions] of [
      ['Today (2)', 1, [7, 6]], ['Last 7 days (4)', 2, [7, 6, 5, 4]],
      ['Last 30 days (6)', 3, [7, 6, 5, 4, 3, 2]], ['Older (1)', 4, [1]],
      ['All dates (8)', 0, [8, 7, 6, 5, 4, 3, 2, 1]],
    ]) {
      await click(name)
      assertHistoryDates(container, counts, selected)
      assert.deepEqual(historyRevisions(container), revisions)
    }
  })
}

test('history date rejects malformed timestamps without classifying them or replacing confirmed history', async t => {
  const valid = { ...job('valid', 'failed', 1), created_at: '2028-02-29T23:30:00.123456-08:00' }
  const { render, state, container } = setup(t, [valid], { noPreview: true })
  await render()
  for (const created_at of ['not-a-date', '2027-02-29T12:00:00Z', '2028-04-31T10:00:00-06:00', '0', '2028-05-01T24:00:00Z', null]) {
    state.rows = [valid, { ...job('bad', 'failed', 2), created_at }]
    await act(async () => globalThis.document.emit('visibilitychange'))
    assert.match(container.textContent, /Generation history could not be loaded/)
    assert.deepEqual(historyRevisions(container), [1])
  }
})

test('history date rolls over at local midnight without polling or keeping stale copy feedback', async t => {
  const midnight = new Date(2027, 10, 8).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: midnight - 10 })
  const { clipboard } = historyClipboard(t)
  const { render, state, container, click, button } = setup(t, [
    { ...job('only', 'succeeded'), created_at: new Date(midnight - 100).toISOString() },
  ], { noPreview: true })
  await render()
  const reads = [state.historyReads, state.accountReads]
  await click('Today (1)')
  const pending = clipboard.pending = Promise.withResolvers()
  await click('Copy TSV')
  await click('Last 7 days (1)')
  await act(async () => pending.resolve())
  assert.doesNotMatch(container.textContent, /TSV copied|Copying TSV/)
  await click('Today (1)')
  await click('Copy JSON')
  assert.match(container.textContent, /JSON copied/)
  await act(async () => t.mock.timers.tick(9))
  assertHistoryDates(container, [1, 1, 1, 1, 0], 1)
  await act(async () => t.mock.timers.tick(1))
  assertHistoryDates(container, [1, 0, 1, 1, 0], 1)
  assert.deepEqual(historyRevisions(container), [])
  assert.doesNotMatch(container.textContent, /JSON copied/)
  assert.equal(button('Clear history filters').getAttribute('disabled'), null)
  await click('Clear history filters')
  assert.deepEqual(historyRevisions(container), [2])
  assert.deepEqual([state.historyReads, state.accountReads], reads)
})

test('history date counts combine with live status, search, provider and model for visible copies and downloads', async t => {
  const { writes, texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const stamp = days => new Date(2027, 0, 3 - days, 12).toISOString()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(stamp(0)) })
  const rows = [
    ['current', 'queued', 'Z Moon', 0], ['status', 'failed', 'Moon', 0],
    ['search', 'running', 'Sun', 0], ['provider', 'running', 'Moon', 0, 'beta'],
    ['model', 'running', 'Moon', 0, 'alpha', 'Lake'], ['other', 'running', 'A Moon', 3],
    ['month', 'running', 'Moon', 10], ['older', 'running', 'Moon', 30],
  ].map(([id, status, title, days, provider = 'alpha', route_model = 'Slate'], i) => ({
    ...job(id, status, i + 2), created_at: stamp(days), params: { title, provider, route_model, model: 'unused' },
  }))
  const { render, state, container, click, button } = setup(t, rows)
  await render()
  await click('Last 7 days (6)')
  await searchHistory(container, ' mOoN ')
  await chooseHistory(container, 'Provider', 'alpha')
  await chooseHistory(container, 'Model', 'Slate')
  await click('Generating (1)')
  assertHistoryDates(container, [3, 0, 1, 2, 1], 2)
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'running', attempts: 2 }))
  const reads = [state.historyReads, state.accountReads]
  assertHistoryDates(container, [4, 1, 2, 3, 1], 2)
  assert.equal(historyResults(container), 'Matching jobs · 2 / 8')
  assert.equal(button('Generating (2)').getAttribute('aria-pressed'), 'true')
  assert.ok(button('All (3)'))
  assert.ok(button('Failed (1)'))
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (3)', 'alpha (2)', 'beta (1)'])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (3)', 'Lake (1)', 'Slate (2)'])
  const z = { title: 'Z Moon', status: 'running', provider: 'alpha', model: 'Slate', created_at: stamp(0) }
  const a = { ...z, title: 'A Moon', created_at: stamp(3) }
  const older = { ...z, title: 'Moon', created_at: stamp(30) }
  const feedback = label => historyExportFeedback(button, label).textContent
  const checkExports = async (...rows) => {
    assert.equal(feedback('Download JSON'), '')
    await click('Copy JSON')
    assert.deepEqual(writes.at(-1), rows)
    await checkHistoryDownload(click, downloads, texts, 'JSON')
    assert.equal(feedback('Download JSON'), 'JSON download started · ' + rows.length)
    assert.equal(feedback('Copy JSON'), 'JSON copied · ' + rows.length)
    assert.equal(feedback('Copy compact JSON'), '')
    await click('Copy compact JSON')
    assert.equal(texts.at(-1), JSON.stringify(rows))
    assert.deepEqual(writes.at(-1), JSON.parse(await downloads.files.at(-1).text()))
    assert.equal(feedback('Copy compact JSON'), 'Compact JSON copied · ' + rows.length)
    assert.equal(feedback('Copy Markdown table'), '')
    await click('Copy Markdown table')
    const lines = rows.map(row => '| ' + Object.values(row).join(' | ') + ' |')
    assert.equal(texts.at(-1), [historyMarkdownTableHeader, ...lines].join('\n'))
    assert.equal(feedback('Copy Markdown table'), 'Markdown table copied · ' + rows.length)
    assert.equal(feedback('Copy HTML table'), '')
    await click('Copy HTML table')
    const htmlRows = rows.map(row => '<tr><td>' + Object.values(row).join('</td><td>') + '</td></tr>')
    assert.equal(texts.at(-1), [historyHTMLTableHeader, ...htmlRows, '</tbody>', '</table>'].join('\n'))
    assert.equal(feedback('Copy HTML table'), 'HTML table copied · ' + rows.length)
    assert.equal(feedback('Download HTML table'), '')
    await checkHistoryDownload(click, downloads, texts, 'HTML table')
    assert.equal(feedback('Download HTML table'), 'HTML table download started · ' + rows.length)
    assert.equal(feedback('Download TSV'), '')
    await click('Copy TSV')
    assert.equal(texts.at(-1), [historyTSVHeader, ...rows.map(row => Object.values(row).join('\t'))].join('\n'))
    await checkHistoryDownload(click, downloads, texts, 'TSV')
    assert.equal(feedback('Download TSV'), 'TSV download started · ' + rows.length)
    assert.equal(feedback('Copy TSV'), 'TSV copied · ' + rows.length)
    assert.equal(feedback('Copy CSV'), '')
    assert.equal(downloadFeedback(button).textContent, '')
    await click('Copy CSV')
    assert.equal(texts.at(-1), [historyCSVHeader, ...rows.map(row => Object.values(row).join(','))].join('\r\n'))
    assert.equal(feedback('Copy CSV'), 'CSV copied · ' + rows.length)
    await checkHistoryDownload(click, downloads, texts, 'CSV')
    assert.equal(downloadFeedback(button).textContent, 'CSV download started · ' + rows.length)
    assert.equal(feedback('Copy CSV'), 'CSV copied · ' + rows.length)
  }
  assert.deepEqual(historyRevisions(container), [2, 7])
  await checkExports(z, a)
  await click('Oldest first')
  assert.deepEqual(historyRevisions(container), [7, 2])
  await click('Copy Markdown')
  assert.equal(texts.at(-1), [a, z].map(row => '- title: ' + row.title +
    '\n  - status: running\n  - provider: alpha\n  - model: Slate\n  - created_at: ' + row.created_at).join('\n\n'))
  await checkExports(a, z)
  await click('Title A–Z')
  await checkExports(a, z)
  await click('Older (1)')
  assert.deepEqual(historyRevisions(container), [9])
  await checkExports(older)
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (1)', 'Slate (1)'])
  await click('All dates (4)')
  assert.equal(historyResults(container), 'Matching jobs · 4 / 8')
  // Title order now differs from both time orders. Equal titles keep their API order.
  assert.deepEqual(historyRevisions(container), [7, 8, 9, 2])
  await checkExports(a, { ...older, created_at: stamp(10) }, older, z)
  assert.deepEqual(downloads.revoked, [])
  t.mock.timers.tick(0)
  assert.deepEqual(downloads.revoked, downloads.links.map(link => link.href))
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history date zero matches, empty history, clearing and account reset in all languages', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const options = { noPreview: true, accountId: 'first' }
  const { render, state, container, click, language, button } = setup(t, [], options)
  const labels = [
    ['en', ['Creation date (local time)', 'All dates', 'Today', 'Last 7 days', 'Last 30 days', 'Older'],
      'No saved generations for this song yet.', 'No jobs match this date range and the other filters. Choose “All dates” or clear the history filters.',
      'Copy JSON', 'Copy Markdown', 'Copy TSV', 'Copy CSV', 'Nothing to copy. Clipboard unchanged.'],
    ['zh', ['创建时间（本地日期）', '全部日期', '今天', '近 7 天', '近 30 天', '更早'],
      '这首歌还没有保存的生成任务。', '没有同时符合此日期范围和其他条件的任务。请选择「全部日期」或清除历史筛选。',
      '复制 JSON', '复制 Markdown', '复制 TSV', '复制 CSV', '没有可复制的记录，剪贴板未更改。'],
    ['zh-TW', ['建立時間（本機日期）', '全部日期', '今天', '近 7 天', '近 30 天', '更早'],
      '這首歌還沒有保存的生成任務。', '沒有同時符合此日期範圍和其他條件的任務。請選取「全部日期」或清除歷史篩選。',
      '複製 JSON', '複製 Markdown', '複製 TSV', '複製 CSV', '沒有可複製的紀錄，剪貼簿未變更。'],
  ]
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2027, 0, 2).getTime() })
  await render()
  await click('Today (0)')
  await click('Copy Markdown table')
  const tableFeedback = () => historyExportFeedback(button, 'Copy Markdown table').textContent
  assert.equal(tableFeedback(), 'No history to copy. Clipboard unchanged.')
  const downloadLabels = ['Download CSV', 'Download TSV', 'Download JSON']
  for (const label of downloadLabels) {
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, 'No history to download.')
  }
  for (const [lang, dates, empty] of labels) {
    await language(lang)
    assertHistoryDates(container, [0, 0, 0, 0, 0], 1, dates)
    assert.ok(historyResults(container).endsWith('0 / 0 · ' + empty))
  }
  state.rows = [
    { ...job('one', 'failed', 1), params: { title: 'Z Moon', provider: 'alpha', model: 'Mix' } },
    { ...job('two', 'succeeded', 2), params: { title: 'A Moon' } },
  ]
  await act(async () => globalThis.document.emit('visibilitychange'))
  await language('en')
  // The visible list is still empty, but the reason has changed since the refresh.
  assert.equal(tableFeedback(), '')
  for (const label of downloadLabels) {
    assert.equal(downloadFeedback(button, label).textContent, '')
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, 'No matching jobs to download.')
  }
  await click('Last 7 days (2)')
  await click('Title A–Z')
  await searchHistory(container, 'Z')
  await click('Failed (1)')
  await chooseHistory(container, 'Provider', 'alpha')
  await chooseHistory(container, 'Model', 'Mix')
  await click('Today (0)')
  await click('Copy Markdown table')
  assert.equal(tableFeedback(), 'No matching jobs to copy. Clipboard unchanged.')
  for (const label of downloadLabels) {
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, 'No matching jobs to download.')
  }
  assert.deepEqual(downloads.files, [])
  assert.deepEqual(downloads.links, [])
  for (const [lang, dates, , message, json, md, tsv, csv, nothing] of labels) {
    await language(lang)
    assertHistoryDates(container, [1, 0, 1, 1, 0], 1, dates)
    assert.ok(historyResults(container).endsWith('0 / 2 · ' + message))
    for (const copy of [json, md, tsv, csv]) await click(copy)
    assert.ok(container.textContent.includes(nothing))
  }
  assert.deepEqual(texts, [])
  await language('en')
  await click('Clear history search')
  assertHistoryDates(container, [1, 0, 1, 1, 0], 1)
  await click('Clear history filters')
  assert.deepEqual(historyRevisions(container), [2, 1])
  assertHistorySort(container, 2)
  assertHistoryDates(container, [2, 0, 2, 2, 0])
  assert.equal(button('Clear history filters').getAttribute('disabled'), '')
  assert.equal(globalThis.document.activeElement, historySearch(container))
  await click('Older (0)')
  options.accountId = 'second'
  await render()
  assertHistoryDates(container, [2, 0, 2, 2, 0])
  assertHistorySort(container, 0)
  assert.deepEqual(historyRevisions(container), [1, 2])
})

test('history provider and model counts combine with search, status, sorting and visible JSON', async t => {
  const { writes } = historyClipboard(t)
  const rows = [
    { title: 'Z Moon', provider: ' alpha ', route_model: ' Slate ', model: 'ignored' },
    { title: 'C Moon', provider: 'beta', model: 'Slate' },
    { title: 'D Moon', provider: 'alpha', model: 'Lake' },
    { title: 'A Moon', provider: 'alpha', route_model: ' ', model: ' Slate ' },
    { title: 'Echo Moon', provider: 'alpha', model: 'Slate' },
    { title: 'Sun', provider: 'beta', model: 'Lake' },
    { title: 'Moon', provider: {}, route_model: ['ignored'], model: ' ' },
  ].map((params, i) => ({ ...job('g' + i, i === 4 ? 'succeeded' : 'failed', 9 - i), mock: false, params }))
  const { render, state, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  const reads = [state.historyReads, state.accountReads]
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (7)', 'alpha (4)', 'beta (2)'])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (7)', 'Lake (2)', 'Slate (4)'])
  assert.notEqual(button('Clear history filters').getAttribute('disabled'), null)
  await searchHistory(container, ' MOON ')
  await click('Failed (5)')
  await click('Title A–Z')
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (5)', 'alpha (3)', 'beta (1)'])
  await chooseHistory(container, 'Provider', 'alpha')
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (3)', 'Lake (1)', 'Slate (2)'])
  await chooseHistory(container, 'Model', 'Slate')
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (3)', 'alpha (2)', 'beta (1)'])
  assert.equal(button('All (3)').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Completed (1)').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Failed (2)').getAttribute('aria-pressed'), 'true')
  assert.equal(historyResults(container), 'Matching jobs · 2 / 7')
  assert.deepEqual(historyRevisions(container), [6, 9])
  await click('Copy JSON')
  assert.deepEqual(writes, [['A Moon', 'Z Moon'].map(title => ({
    title, status: 'failed', provider: 'alpha', model: 'Slate', created_at: rows[0].created_at,
  }))])
  await chooseHistory(container, 'Provider', 'beta')
  assert.deepEqual(historyRevisions(container), [8])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (1)', 'Slate (1)'])
  await chooseHistory(container, 'Provider', '')
  assert.deepEqual(historyRevisions(container), [6, 8, 9])
  await chooseHistory(container, 'Model', '')
  assert.equal(historyResults(container), 'Matching jobs · 5 / 7')
  assertHistorySort(container, 2)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history provider and model filters allow model-first selection with partial and case-sensitive names', async t => {
  const { writes } = historyClipboard(t)
  const rows = [
    { provider: 'Echo', model: 'Mix' },
    { provider: 'echo', route_model: 'Mix' },
    { provider: ' ', route_model: false, model: 'Mix' },
    { provider: 'Echo', model: 'mix' },
    { provider: 'Echo', model: null },
  ].map((params, i) => ({ ...job('take' + i, 'succeeded', i + 1), mock: false, params }))
  const { container, render, click } = setup(t, rows, { noPreview: true })
  await render()
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (5)', 'Mix (3)', 'mix (1)'])
  await chooseHistory(container, 'Model', 'Mix')
  assert.deepEqual(historyRevisions(container), [1, 2, 3])
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (3)', 'Echo (1)', 'echo (1)'])
  await click('Copy JSON')
  assert.equal(Object.hasOwn(writes[0][2], 'provider'), false)
  assert.equal(writes[0][2].model, 'Mix')
  await chooseHistory(container, 'Provider', 'Echo')
  assert.deepEqual(historyRevisions(container), [1])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (3)', 'Mix (1)', 'mix (1)'])
  await chooseHistory(container, 'Model', '')
  assert.deepEqual(historyRevisions(container), [1, 4, 5])
  await click('Copy JSON')
  assert.equal(Object.hasOwn(writes[1][2], 'model'), false)
  assert.equal(writes[1][2].provider, 'Echo')
})

test('history provider and model filters distinguish empty history and zero matches and clear in all languages', async t => {
  const { writes } = historyClipboard(t)
  const { render, state, container, language, click, button } = setup(t, [], { noPreview: true })
  const labels = [
    ['en', 'Provider', 'Model', 'All providers', 'All models', 'Clear history filters', 'Copy JSON',
      'No saved generations for this song yet.', 'No jobs match these filters.'],
    ['zh', '供应商', '模型', '全部供应商', '全部模型', '清除历史筛选', '复制 JSON',
      '这首歌还没有保存的生成任务。', '没有符合这些筛选条件的任务。'],
    ['zh-TW', '供應商', '模型', '全部供應商', '全部模型', '清除歷史篩選', '複製 JSON',
      '這首歌還沒有保存的生成任務。', '沒有符合這些篩選條件的任務。'],
  ]
  await render()
  for (const [lang, provider, model, allProviders, allModels, clear, , empty] of labels) {
    await language(lang)
    assert.deepEqual(historyOptions(container, provider), [allProviders + ' (0)'])
    assert.deepEqual(historyOptions(container, model), [allModels + ' (0)'])
    assert.notEqual(historySelect(container, provider).getAttribute('disabled'), null)
    assert.notEqual(historySelect(container, model).getAttribute('disabled'), null)
    assert.equal(button(clear).getAttribute('type'), 'button')
    assert.ok(historyResults(container).endsWith('0 / 0 · ' + empty))
  }
  state.rows = [
    { ...job('one', 'failed', 2), params: { title: 'Z', model: 'Demo' } },
    { ...job('two', 'succeeded', 1), mock: false, params: { title: 'A', provider: 'other', model: 'Live' } },
  ]
  await act(async () => globalThis.document.emit('visibilitychange'))
  await language('en')
  await click('Title A–Z')
  for (const [lang, provider, model, allProviders, allModels, clear, copy, , none] of labels) {
    await chooseHistory(container, 'Provider', 'mock')
    await chooseHistory(container, 'Model', 'Demo')
    await click('Completed (0)')
    await searchHistory(container, 'A')
    await language(lang)
    assert.deepEqual(historyOptions(container, provider), [allProviders + ' (0)', 'mock (0)'])
    assert.deepEqual(historyOptions(container, model), [allModels + ' (0)', 'Demo (0)'])
    assert.ok(historyResults(container).endsWith('0 / 2 · ' + none))
    await click(copy)
    await click(clear)
    assert.deepEqual(historyRevisions(container), [1, 2])
    assert.equal(historySearch(container).value, '')
    assert.equal(globalThis.document.activeElement, historySearch(container))
    assert.notEqual(button(clear).getAttribute('disabled'), null)
    await language('en')
    assertHistorySort(container, 2)
    assert.equal(button('All (2)').getAttribute('aria-pressed'), 'true')
  }
  assert.deepEqual(writes, [])
  assert.deepEqual(state.posts, [])
})

test('history provider and model selections isolate pending JSON even with identical exports and survive refresh', async t => {
  const { clipboard, writes } = historyClipboard(t)
  const row = { ...job('same', 'failed'), mock_reason: 'missing_key',
    params: { title: 'Offline', provider: 'unused', route_model: 'all' } }
  const { render, state, container, click } = setup(t, [row], { noPreview: true })
  await render()
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (1)', 'mock (1)'])
  for (const [label, value] of [['Provider', 'mock'], ['Model', 'all']]) {
    clipboard.pending = Promise.withResolvers()
    await click('Copy JSON')
    assert.match(container.textContent, /Copying…/)
    await chooseHistory(container, label, value)
    assert.doesNotMatch(container.textContent, /Copying…/)
    await act(async () => clipboard.pending.resolve())
    assert.doesNotMatch(container.textContent, /JSON copied/)
  }
  assert.equal(writes[0][0].provider, 'mock')
  assert.equal(writes[0][0].model, 'all')
  state.rows = [{ ...row, params: { model: '__proto__' } }]
  await act(async () => globalThis.document.emit('visibilitychange'))
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (1)', '__proto__ (1)', 'all (0)'])
  assert.deepEqual(historyRevisions(container), [])
  await chooseHistory(container, 'Model', '__proto__')
  assert.equal(historyResults(container), 'Matching jobs · 1 / 1')
  assert.deepEqual(state.posts, [])
})

test('history JSON copies only visible fields in screen order after search, status filtering and sorting', async t => {
  const { writes } = historyClipboard(t)
  const rows = [
    { ...job('one', 'failed'), params: { title: '  Blue "Moon"  ', direction: { title: 'Ignored' },
      provider: 'mock', route_model: 'offline-demo', model: 'other', notes: 'omit this' } },
    { ...job('two', 'succeeded'), params: { title: 'Hidden Moon' } },
    { ...job('three', 'failed'), params: { title: 'Hidden Star' } },
    { ...job('four', 'failed'), params: { title: '  ', direction: { title: ' Azure 🎶 ', mood: 'Moonlit' },
      provider: 'example', model: 'demo' }, mock: false },
    { ...job('five', 'failed'), params: { prompt: 'Moon glow', title: 12, provider: {}, route_model: ['x'],
      model: '   ' }, mock: false },
  ].map((row, index) => ({ ...row, created_at: '2026-12-31T20:00:00.00000' + (5 - index) + '+02:00' }))
  const { render, state, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  const reads = [state.historyReads, state.accountReads]
  assert.equal(button('Copy JSON').getAttribute('type'), 'button')
  assert.equal(button('Copy JSON').getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  await searchHistory(container, ' mOoN ')
  await click('Failed (3)')
  const blue = { title: 'Blue "Moon"', status: 'failed', provider: 'mock', model: 'offline-demo', created_at: rows[0].created_at }
  const azure = { title: 'Azure 🎶', status: 'failed', provider: 'example', model: 'demo', created_at: rows[3].created_at }
  const untitled = { title: '', status: 'failed', created_at: rows[4].created_at }
  for (const [order, expected] of [
    ['Newest first', [blue, azure, untitled]],
    ['Oldest first', [untitled, azure, blue]],
    ['Title A–Z', [azure, blue, untitled]],
  ]) {
    await click(order)
    assert.doesNotMatch(container.textContent, /JSON copied/)
    await click('Copy JSON')
    assert.deepEqual(writes.at(-1), expected)
    assert.match(container.textContent, /JSON copied · 3/)
    assert.equal(historyResults(container), 'Matching jobs · 3 / 5')
  }
  assert.equal(writes.length, 3)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history plain text uses live status, all five filters and each display order', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2027-01-03T12:00:00Z') })
  const params = { title: 'Moon', provider: 'alpha', model: 'Slate' }
  const rows = [
    { ...job('current', 'queued', draft.revision), params: { ...params, title: 'J *Moon*', route_model: 'Slate', model: 'ignored' } },
    { ...job('z', 'running', 7), params: { ...params, title: 'Z 🎶', prompt: 'Moon only in prompt' } },
    { ...job('a', 'running', 6), params: { ...params, title: ' ', direction: { title: 'A [Moon]' } } },
    { ...job('search', 'running', 5), params: { ...params, title: 'Sun' } },
    { ...job('status', 'failed', 4), params },
    { ...job('provider', 'running', 3), params: { ...params, provider: 'beta' } },
    { ...job('model', 'running', 8), params: { ...params, model: 'Lake' } },
    { ...job('date', 'running', 1), params, created_at: '2026-12-01T12:00:00Z' },
  ].map((row, index) => row.id === 'date' ? row : { ...row, created_at: `2027-01-01T12:00:00.00000${8 - index}+02:00` })
  const { render, state, container, click, button } = setup(t, rows)
  await render()
  const label = 'Copy plain text'
  const download = 'Download plain text'
  for (const action of [label, download]) {
    assert.equal(button(action).getAttribute('type'), 'button')
    assert.equal(button(action).getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  }
  const queued = clipboard.pending = Promise.withResolvers()
  await click(label)
  assert.match(texts[0], /^title: J \*Moon\* · status: queued/u)
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'running', attempts: 2 }))
  await act(async () => queued.resolve())
  clipboard.pending = undefined
  assert.equal(historyExportFeedback(button, label).textContent, '')
  const reads = [state.historyReads, state.accountReads]
  await searchHistory(container, ' mOoN ')
  await click('Last 7 days (6)')
  await click('Generating (5)')
  await chooseHistory(container, 'Provider', 'alpha')
  await chooseHistory(container, 'Model', 'Slate')
  assert.equal(historyResults(container), 'Matching jobs · 3 / 8')
  const lines = {
    2: 'title: J *Moon* · status: running · provider: alpha · model: Slate · created_at: 2027-01-01T12:00:00.000008+02:00',
    7: 'title: Z 🎶 · status: running · provider: alpha · model: Slate · created_at: 2027-01-01T12:00:00.000007+02:00',
    6: 'title: A [Moon] · status: running · provider: alpha · model: Slate · created_at: 2027-01-01T12:00:00.000006+02:00',
  }
  for (const [order, revisions] of [['Newest first', [2, 7, 6]], ['Oldest first', [6, 7, 2]], ['Title A–Z', [6, 2, 7]]]) {
    await click(order)
    assert.deepEqual(historyRevisions(container), revisions)
    assert.equal(historyExportFeedback(button, label).textContent, '')
    await click(label)
    assert.equal(texts.at(-1), revisions.map(revision => lines[revision]).join('\n'))
    assert.equal(historyExportFeedback(button, label).textContent, 'Plain text copied · 3')
    assert.equal(downloadFeedback(button, download).textContent, '')
    await checkHistoryDownload(click, downloads, texts, 'plain text')
    assert.equal(downloadFeedback(button, download).textContent, 'Plain text download started · 3')
  }
  assert.equal(texts.length, 4)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history plain text download matches Copy plain text bytes and one line per job in all languages', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = [
    { ...job('literal', 'failed'), params: { title: '  +曲芽\tA\r\nB\rC\nD\u2028E\u2029F\vG\fH\u0085🎵  ',
      provider: 'a|b\tc', route_model: 'x\\y\n"z"', prompt: 'hidden prompt', lyrics: 'hidden lyrics' } },
    { ...job('empty', 'failed'), mock: false, params: {} },
  ]
  const { render, click, button, language } = setup(t, rows, { noPreview: true })
  const encoder = new globalThis.TextEncoder()
  const expected = encoder.encode(
    'title: +曲芽 A B C D E F G H 🎵 · status: failed · provider: a|b c · model: x\\y "z" · created_at: 2026-12-31T20:00:00Z\n' +
    'title: — · status: failed · provider: — · model: — · created_at: 2026-12-31T20:00:00Z',
  )
  await render()
  for (const [lang, label, success, download, started] of [
    ['en', 'Copy plain text', 'Plain text copied · 2', 'Download plain text', 'Plain text download started · 2'],
    ['zh', '复制纯文本', '已复制纯文本 · 2', '下载纯文本', '已开始下载纯文本 · 2'],
    ['zh-TW', '複製純文字', '已複製純文字 · 2', '下載純文字', '已開始下載純文字 · 2'],
  ]) {
    await language(lang)
    const count = texts.length
    await click(label)
    assert.equal(texts.length, count + 1)
    assert.deepEqual(encoder.encode(texts.at(-1)), expected)
    assert.equal(historyExportFeedback(button, label).textContent, success)
    await checkHistoryDownload(click, downloads, texts, 'plain text', download)
    assert.equal(downloadFeedback(button, download).textContent, started)
  }
})

const historyCopyEmptyFeedback = {
  en: { empty: 'No history to copy. Clipboard unchanged.', noMatches: 'No matching jobs to copy. Clipboard unchanged.' },
  zh: { empty: '没有可复制的生成历史，剪贴板未更改。', noMatches: '没有符合条件的任务可复制，剪贴板未更改。' },
  'zh-TW': { empty: '沒有可複製的生成歷史，剪貼簿未變更。', noMatches: '沒有符合條件的任務可複製，剪貼簿未變更。' },
}

test('history compact JSON distinguishes empty history and no matches, then retries in all languages', t =>
  checkHistoryCopyFeedback(t, 'compact JSON', JSON.stringify([
    { title: '', status: 'failed', provider: 'mock', created_at: '2026-12-31T20:00:00Z' },
  ]), { zhSuffix: '紧凑 JSON', twSuffix: '精簡 JSON', emptyFeedback: historyCopyEmptyFeedback }))

test('history plain text distinguishes empty history and no matches, then retries in all languages', t =>
  checkHistoryCopyFeedback(t, 'plain text', 'title: — · status: failed · provider: mock · model: — · created_at: 2026-12-31T20:00:00Z', {
    zhSuffix: '纯文本', twSuffix: '純文字', emptyFeedback: historyCopyEmptyFeedback,
  }))

test('history plain text switches empty feedback during a pending copy without changing the query', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const { render, state, container, language, button, click } = setup(t, [job('one', 'failed')], { noPreview: true })
  const labels = [['en', 'Copy plain text'], ['zh', '复制纯文本'], ['zh-TW', '複製純文字']]
  const feedback = label => historyExportFeedback(button, label).textContent
  await render()
  clipboard.pending = Promise.withResolvers()
  await click('Copy plain text')
  assert.equal(feedback('Copy plain text'), 'Copying plain text…')
  assert.equal(texts.length, 1)

  await searchHistory(container, 'absent')
  for (const [lang, label] of labels) {
    await language(lang)
    await click(label)
    assert.equal(feedback(label), historyCopyEmptyFeedback[lang].noMatches)
  }
  assert.equal(texts.length, 1)

  // Both views have zero visible rows. Only the underlying history changes.
  state.rows = []
  await act(async () => globalThis.document.emit('visibilitychange'))
  assert.equal(historySearch(container).value, 'absent')
  assert.equal(feedback('複製純文字'), '')
  for (const [lang, label] of labels) {
    await language(lang)
    await click(label)
    assert.equal(feedback(label), historyCopyEmptyFeedback[lang].empty)
  }
  await act(async () => clipboard.pending.reject(new Error('Synthetic late denial')))
  assert.equal(feedback('複製純文字'), historyCopyEmptyFeedback['zh-TW'].empty)
  assert.equal(texts.length, 1)
})

test('history Markdown copies the live visible projection as an escaped list in sorted order', async t => {
  const { texts } = historyClipboard(t)
  const rows = [
    { ...job('current', 'queued'), params: { title: '  *Blue* [Moon]\nnext  ', provider: 'ex|ample',
      route_model: '`demo`', model: 'ignored', prompt: 'omit this' } },
    { ...job('hidden', 'succeeded'), params: { title: 'Hidden Star' } },
    { ...job('azure', 'failed'), params: { title: ' # Azure *Moon* 🎶 ', provider: 'example', model: 'demo' }, mock: false },
  ].map((row, index) => ({ ...row, created_at: '2026-12-31T20:00:00.00000' + (index + 1) + '+02:00' }))
  const { render, state, container, click, button } = setup(t, rows)
  await render()
  const stream = state.streams.at(-1)
  assert.ok(stream, 'Missing synthetic generation stream')
  await act(async () => stream.send({ job_id: 'current', status: 'running', attempts: 2 }))
  await searchHistory(container, 'moon')
  await click('All (2)')
  await click('Oldest first')
  assert.equal(button('Copy Markdown').getAttribute('type'), 'button')
  await click('Copy Markdown')
  assert.deepEqual(texts, [
    '- title: \\*Blue\\* \\[Moon\\]\\nnext\n  - status: running\n  - provider: ex\\|ample\n  - model: \\`demo\\`\n  - created_at: 2026-12-31T20:00:00.000001+02:00\n\n' +
    '- title: \\# Azure \\*Moon\\* 🎶\n  - status: failed\n  - provider: example\n  - model: demo\n  - created_at: 2026-12-31T20:00:00.000003+02:00',
  ])
  assert.match(container.textContent, /Markdown copied · 2/)
})

test('history Markdown keeps empty and zero-match clipboard feedback in all languages', async t => {
  const { texts } = historyClipboard(t)
  const { render, state, container, language, click } = setup(t, [], { noPreview: true })
  await render()
  for (const [lang, buttonLabel, message] of [
    ['en', 'Copy Markdown', 'Nothing to copy. Clipboard unchanged.'],
    ['zh', '复制 Markdown', '没有可复制的记录，剪贴板未更改。'],
    ['zh-TW', '複製 Markdown', '沒有可複製的紀錄，剪貼簿未變更。'],
  ]) {
    await language(lang)
    await click(buttonLabel)
    assert.match(container.textContent, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')))
  }
  state.rows = [{ ...job('one', 'failed'), params: { title: 'Visible' } }]
  await act(async () => globalThis.document.emit('visibilitychange'))
  for (const [lang, buttonLabel, message] of [
    ['en', 'Copy Markdown', 'Nothing to copy. Clipboard unchanged.'],
    ['zh', '复制 Markdown', '没有可复制的记录，剪贴板未更改。'],
    ['zh-TW', '複製 Markdown', '沒有可複製的紀錄，剪貼簿未變更。'],
  ]) {
    await language(lang)
    await searchHistory(container, 'missing')
    await click(buttonLabel)
    assert.match(container.textContent, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')))
    await searchHistory(container, '')
  }
  assert.deepEqual(texts, [])
})

test('history Markdown guards repeated clicks and ignores late callbacks after filters and account changes', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const options = { noPreview: true, accountId: 'first' }
  const rows = [{ ...job('same', 'failed'), params: { title: 'First' } }]
  const { render, state, container, click, button } = setup(t, rows, options)
  await render()
  const stale = clipboard.pending = Promise.withResolvers()
  await act(async () => {
    button('Copy Markdown').emit('click')
    button('Copy Markdown').emit('click')
  })
  assert.equal(texts.length, 1)
  assert.notEqual(button('Copy Markdown').getAttribute('disabled'), null)
  await click('Cancelled (0)')
  await click('Copy Markdown')
  assert.match(container.textContent, /Nothing to copy/)
  await act(async () => stale.resolve())
  assert.doesNotMatch(container.textContent, /Markdown copied|Copying…/)

  const first = clipboard.pending = Promise.withResolvers()
  await click('All (1)')
  await click('Copy Markdown')
  options.accountId = 'second'
  state.rows = [{ ...rows[0], params: { title: 'Second' } }]
  await render()
  assert.doesNotMatch(container.textContent, /Markdown copied|Copying…/)
  await act(async () => first.resolve())
  assert.doesNotMatch(container.textContent, /Markdown copied|Could not copy Markdown/)
  assert.deepEqual(texts.map(text => text.match(/title: (.*)/u)?.[1]), ['First', 'First'])
})

const historyMarkdownTableHeader = '| title | status | provider | model | created_at |\n| --- | --- | --- | --- | --- |'

test('history Markdown table escapes pipes and backslashes, flattens lines and guards formula prefixes', async t => {
  const { texts } = historyClipboard(t)
  const created_at = '2026-12-31T20:00:00.123456789+02:00'
  const rows = [
    { title: '  =SUM(1,2)|星\r\n月 🎶 ', provider: '+a|b', route_model: '-mix\rtwo', model: 'unused' },
    { direction: { title: '@one\\|two' }, provider: 'left\nright', model: 'a|b|c', prompt: 'omit me' },
    { title: 'a\tb\\', provider: "'@text", model: 'model-2' },
    { title: ' ', lyrics: 'omit me' },
  ].map((params, i) => ({ ...job('row' + i, 'failed'), mock: false, params, created_at }))
  const { render, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  const copy = button('Copy Markdown table')
  assert.equal(copy.getAttribute('type'), 'button')
  assert.equal(copy.getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  await click('Copy Markdown table')
  assert.deepEqual(texts, [[
    historyMarkdownTableHeader,
    String.raw`| '=SUM(1,2)\|星 月 🎶 | failed | '+a\|b | '-mix two | ${created_at} |`,
    String.raw`| '@one\\\|two | failed | left right | a\|b\|c | ${created_at} |`,
    String.raw`| a b\\ | failed | '@text | model-2 | ${created_at} |`,
    `|  | failed |  |  | ${created_at} |`,
  ].join('\n')])
  assert.match(container.textContent, /Markdown table copied · 4/)
})

test('history Markdown table keeps inline HTML and Markdown in their cells and counts only jobs across languages', async t => {
  const { texts } = historyClipboard(t)
  const rows = [
    { title: 'A </td><td> B', provider: '<mix>', route_model: 'a &amp; b' },
    { title: '[demo](#sample) **Moon**', provider: '`x|y`', model: '~~test~~ _Mix_' },
  ].map((params, i) => ({ ...job('markup' + i, 'failed', i + 1), params }))
  const { render, language, click, button } = setup(t, rows, { noPreview: true })
  await render()
  await click('Copy Markdown table')
  assert.deepEqual(texts, [[
    historyMarkdownTableHeader,
    '| A \\</td\\>\\<td\\> B | failed | \\<mix\\> | a \\&amp; b | 2026-12-31T20:00:00Z |',
    '| \\[demo\\](#sample) \\*\\*Moon\\*\\* | failed | \\`x\\|y\\` | \\~\\~test\\~\\~ \\_Mix\\_ | 2026-12-31T20:00:00Z |',
  ].join('\n')])
  for (const [lang, label, count] of [
    ['en', 'Copy Markdown table', 'Markdown table copied · 2'],
    ['zh', '复制 Markdown 表格', '已复制 Markdown 表格 · 2'],
    ['zh-TW', '複製 Markdown 表格', '已複製 Markdown 表格 · 2'],
  ]) {
    await language(lang)
    const feedback = historyExportFeedback(button, label)
    assert.equal(feedback.getAttribute('role'), 'status')
    assert.equal(feedback.textContent, count)
  }
  assert.equal(texts.length, 1)
})

test('history Markdown table distinguishes empty history and no matches, then retries in all languages', t =>
  checkHistoryCopyFeedback(t, 'Markdown table', historyMarkdownTableHeader + '\n', {
    zhSuffix: ' Markdown 表格', emptyFeedback: historyCopyEmptyFeedback,
  }))

const historyHTMLTableHeader = [
  '<table>',
  '<thead><tr><th>title</th><th>status</th><th>provider</th><th>model</th><th>created_at</th></tr></thead>',
  '<tbody>',
].join('\n')

test('history HTML table download matches escaped copy bytes and counts only visible jobs in all languages', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const created_at = '2026-12-31T20:00:00.123456789+02:00'
  const rows = [
    { title: `星</td><td> "O'Neil" &amp;\r\n月 🎶`, provider: '<alpha> & "beta"', route_model: "x'y\tz", model: 'unused' },
    { direction: { title: '=1+2' }, provider: '+a\rb', model: '-mix\ntwo' },
    { title: '@Moon', provider: '&#39;', model: 'A|B' },
    {},
  ].map((params, index) => ({
    ...job('html' + index, 'failed', index + 1), mock: false, created_at,
    params: { ...params, prompt: 'needle in prompt', lyrics: 'hidden lyrics' },
  }))
  rows.push({ ...job('excluded', 'failed', 5), params: { title: 'Excluded' } })
  const { render, container, click, button, language } = setup(t, rows, { noPreview: true })
  await render()
  await searchHistory(container, 'needle')
  assert.equal(historyResults(container), 'Matching jobs · 4 / 5')
  assert.deepEqual(historyRevisions(container), [1, 2, 3, 4])
  const expected = [
    historyHTMLTableHeader,
    '<tr><td>星&lt;/td&gt;&lt;td&gt; &quot;O&#39;Neil&quot; &amp;amp; 月 🎶</td><td>failed</td>' +
      `<td>&lt;alpha&gt; &amp; &quot;beta&quot;</td><td>x&#39;y z</td><td>${created_at}</td></tr>`,
    `<tr><td>&#39;=1+2</td><td>failed</td><td>&#39;+a b</td><td>&#39;-mix two</td><td>${created_at}</td></tr>`,
    `<tr><td>&#39;@Moon</td><td>failed</td><td>&amp;#39;</td><td>A|B</td><td>${created_at}</td></tr>`,
    `<tr><td></td><td>failed</td><td></td><td></td><td>${created_at}</td></tr>`,
    '</tbody>', '</table>',
  ].join('\n')
  for (const [lang, label, success, download, started] of [
    ['en', 'Copy HTML table', 'HTML table copied · 4', 'Download HTML table', 'HTML table download started · 4'],
    ['zh', '复制 HTML 表格', '已复制 HTML 表格 · 4', '下载 HTML 表格', '已开始下载 HTML 表格 · 4'],
    ['zh-TW', '複製 HTML 表格', '已複製 HTML 表格 · 4', '下載 HTML 表格', '已開始下載 HTML 表格 · 4'],
  ]) {
    await language(lang)
    for (const action of [label, download]) {
      assert.equal(button(action).getAttribute('type'), 'button')
      assert.equal(button(action).getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
    }
    await click(label)
    assert.equal(texts.at(-1), expected)
    await checkHistoryDownload(click, downloads, texts, 'HTML table', download)
    assert.equal(downloadFeedback(button, download).textContent, started)
    assert.equal(historyExportFeedback(button, label).textContent, success)
  }
  assert.equal(texts.length, 3)
})

test('history HTML table distinguishes empty history and no matches, then retries in all languages', t =>
  checkHistoryCopyFeedback(t, 'HTML table', historyHTMLTableHeader + '\n', {
    zhSuffix: ' HTML 表格', emptyFeedback: historyCopyEmptyFeedback,
  }))

test('history plain text download and HTML table count identical rows separately across refreshes', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = [2, 1].map(revision => ({
    ...job('duet-' + revision, 'failed', revision),
    params: { title: 'A & B', prompt: 'duet take ' + revision },
  }))
  const { render, state, container, button, click } = setup(t, rows, { noPreview: true })
  const line = 'title: A & B · status: failed · provider: mock · model: — · created_at: 2026-12-31T20:00:00Z'
  const html = '<tr><td>A &amp; B</td><td>failed</td><td>mock</td><td></td><td>2026-12-31T20:00:00Z</td></tr>'
  const feedback = label => historyExportFeedback(button, label).textContent
  await render()
  await searchHistory(container, 'duet')
  for (const visible of [rows, rows.slice(1), rows]) {
    state.rows = visible
    await act(async () => globalThis.document.emit('visibilitychange'))
    assert.equal(historySearch(container).value, 'duet')
    assert.deepEqual(historyRevisions(container), visible.map(row => row.revision))
    assert.equal(feedback('Download plain text'), '')
    assert.equal(feedback('Copy HTML table'), '')
    assert.equal(feedback('Download HTML table'), '')
    await click('Copy plain text')
    assert.equal(texts.at(-1), visible.map(() => line).join('\n'))
    await checkHistoryDownload(click, downloads, texts, 'plain text')
    assert.equal(feedback('Download plain text'), 'Plain text download started · ' + visible.length)
    await click('Copy HTML table')
    assert.equal(texts.at(-1), [historyHTMLTableHeader, ...visible.map(() => html), '</tbody>', '</table>'].join('\n'))
    assert.equal(feedback('Copy HTML table'), 'HTML table copied · ' + visible.length)
    await checkHistoryDownload(click, downloads, texts, 'HTML table')
    assert.equal(feedback('Download HTML table'), 'HTML table download started · ' + visible.length)
  }
  assert.equal(texts.length, 6)
  assert.equal(downloads.files.length, 6)
})

test('history HTML table and compact JSON preserve canonically equivalent titles in stable display order', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  // The last two titles collate equally but have different UTF-8 bytes.
  const rows = ['Zulu', 'Caf\u00e9', 'Cafe\u0301'].map((title, index) => ({
    ...job('accent-' + index, 'failed', 3 - index), params: { title },
  }))
  const { render, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  assert.deepEqual(historyRevisions(container), [3, 2, 1])
  await click('Title A–Z')
  assert.deepEqual(historyRevisions(container), [2, 1, 3])
  const expected = [rows[1], rows[2], rows[0]].map(({ params, status, created_at }) => ({
    title: params.title, status, provider: 'mock', created_at,
  }))
  await click('Copy HTML table')
  const body = expected.map(row =>
    `<tr><td>${row.title}</td><td>failed</td><td>mock</td><td></td><td>${row.created_at}</td></tr>`)
  assert.equal(texts.at(-1), [historyHTMLTableHeader, ...body, '</tbody>', '</table>'].join('\n'))
  await checkHistoryDownload(click, downloads, texts, 'HTML table')
  assert.equal(downloadFeedback(button, 'Download HTML table').textContent, 'HTML table download started · 3')
  await click('Copy compact JSON')
  assert.equal(texts.at(-1), JSON.stringify(expected))
  assert.equal(historyExportFeedback(button, 'Copy compact JSON').textContent, 'Compact JSON copied · 3')
  await click('Download JSON')
  assert.deepEqual(JSON.parse(await downloads.files.at(-1).text()), expected)
  assert.equal(texts.length, 2)
  assert.equal(downloads.files.length, 2)
})

test('history plain text and HTML table downloads follow the current view during a pending HTML table copy', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = ['Sun', 'Moon'].map((title, i) => ({ ...job(title, 'failed', i + 1), params: { title } }))
  const { render, state, container, button, click } = setup(t, rows, { noPreview: true })
  const copy = 'Copy HTML table'
  const plain = 'Download plain text'
  const html = 'Download HTML table'
  const feedback = label => historyExportFeedback(button, label).textContent
  await render()
  clipboard.pending = Promise.withResolvers()
  await click(copy)
  assert.equal(feedback(copy), 'Copying HTML table…')
  await searchHistory(container, 'Moon')
  await click(plain)
  assert.equal(feedback(plain), 'Plain text download started · 1')
  assert.equal(await downloads.files[0].text(),
    'title: Moon · status: failed · provider: mock · model: — · created_at: 2026-12-31T20:00:00Z')
  await click(html)
  assert.equal(feedback(html), 'HTML table download started · 1')
  assert.equal(await downloads.files[1].text(), [
    historyHTMLTableHeader,
    '<tr><td>Moon</td><td>failed</td><td>mock</td><td></td><td>2026-12-31T20:00:00Z</td></tr>',
    '</tbody>', '</table>',
  ].join('\n'))

  await searchHistory(container, 'absent')
  await click(copy)
  for (const download of [plain, html]) {
    await click(download)
    assert.equal(feedback(download), 'No matching jobs to download.')
  }
  assert.equal(feedback(copy), historyCopyEmptyFeedback.en.noMatches)
  state.rows = []
  await act(async () => globalThis.document.emit('visibilitychange'))
  assert.equal(historySearch(container).value, 'absent')
  for (const action of [copy, plain, html]) {
    assert.equal(feedback(action), '')
    await click(action)
  }
  await act(async () => clipboard.pending.reject(new Error('Synthetic late denial')))
  assert.equal(feedback(copy), historyCopyEmptyFeedback.en.empty)
  for (const download of [plain, html]) assert.equal(feedback(download), 'No history to download.')
  assert.equal(texts.length, 1)
  assert.equal(downloads.files.length, 2)
  assert.equal(downloads.links.length, 2)
})

const historyTSVHeader = 'title\tstatus\tprovider\tmodel\tcreated_at'
const historyCSVHeader = 'title,status,provider,model,created_at'

function historyDownloads(t) {
  const downloads = { files: [], links: [], revoked: [] }
  t.mock.method(globalThis.URL, 'createObjectURL', file => {
    if (downloads.fail === 'url') throw new Error('Synthetic URL failure')
    downloads.files.push(file)
    return 'blob:history-' + downloads.files.length
  })
  t.mock.method(globalThis.URL, 'revokeObjectURL', url => downloads.revoked.push(url))
  const create = globalThis.document.createElement
  t.mock.method(globalThis.document, 'createElement', name => {
    const element = create(name)
    if (name === 'a') element.click = () => {
      downloads.links.push({ download: element.download, href: element.href })
      if (downloads.fail === 'click') throw new Error('Synthetic click failure')
    }
    return element
  })
  return downloads
}

function historyExportFeedback(button, label) {
  return button(label).closest('DIV').findAll('SPAN')[0]
}

function downloadFeedback(button, label = 'Download CSV') {
  return historyExportFeedback(button, label)
}

async function checkHistoryDownload(click, downloads, texts, format, label = 'Download ' + format) {
  const count = downloads.files.length + 1
  const writes = texts.length
  await click(label)
  assert.equal(texts.length, writes)
  assert.equal(downloads.files.length, count)
  assert.equal(downloads.links.length, count)
  const filenames = {
    JSON: 'quya-generation-history.json', 'compact JSON': 'quya-generation-history-compact.json',
    'plain text': 'quya-generation-history.txt', Markdown: 'quya-generation-history-list.md',
    'HTML table': 'quya-generation-history.html',
    CSV: 'quya-generation-history.csv', TSV: 'quya-generation-history.tsv',
  }
  assert.deepEqual(downloads.links.at(-1), { download: filenames[format], href: 'blob:history-' + count })
  const file = downloads.files.at(-1)
  const types = {
    JSON: 'application/json', 'compact JSON': 'application/json', 'plain text': 'text/plain', Markdown: 'text/markdown',
    CSV: 'text/csv', TSV: 'text/tab-separated-values',
    'HTML table': 'text/html',
  }
  assert.equal(file.type, types[format] + ';charset=utf-8')
  // Blob.text() strips a leading BOM. Only CSV should add one to the copied text.
  const expected = (format === 'CSV' ? '\uFEFF' : '') + texts.at(-1)
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new globalThis.TextEncoder().encode(expected))
}

test('history compact JSON download matches Copy compact JSON bytes, count and visible snapshot', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = [
    { title: '星\t月 🎶', provider: 'a"b', route_model: 'first\r\nsecond', model: 'unused' },
    { direction: { title: 'A' }, model: 'c\nd', prompt: 'omit me' },
  ].map((params, i) => ({ ...job('row' + i, 'failed', i + 1), mock: false, params }))
  const { render, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  await searchHistory(container, '星')
  await click('Copy compact JSON')
  const copied = texts.at(-1)
  assert.equal(copied, JSON.stringify([{ title: '星\t月 🎶', status: 'failed', provider: 'a"b', model: 'first\r\nsecond', created_at: rows[0].created_at }]))
  await click('Download compact JSON')
  assert.equal(downloadFeedback(button, 'Download compact JSON').textContent, 'Compact JSON download started · 1')
  assert.deepEqual(downloads.links.at(-1), { download: 'quya-generation-history-compact.json', href: 'blob:history-1' })
  assert.equal(downloads.files.at(-1).type, 'application/json;charset=utf-8')
  assert.deepEqual(new Uint8Array(await downloads.files.at(-1).arrayBuffer()), new TextEncoder().encode(copied))
  assert.equal(texts.length, 1)
  await searchHistory(container, 'missing')
  await click('Download compact JSON')
  assert.equal(downloadFeedback(button, 'Download compact JSON').textContent, 'No matching jobs to download.')
  assert.equal(downloads.files.length, 1)
  rows.splice(0)
  await act(async () => globalThis.document.emit('visibilitychange'))
  await searchHistory(container, '')
  await click('Download compact JSON')
  assert.equal(downloadFeedback(button, 'Download compact JSON').textContent, 'No history to download.')
  assert.equal(downloads.files.length, 1)
})

test('headerless CSV rows copy reuses CSV escaping, counts visible rows and distinguishes empty states', async t => {
  const { texts } = historyClipboard(t)
  const rows = [
    { title: ' 星,月 🎶 ', provider: 'a"b', route_model: 'first\r\nsecond', model: 'unused' },
    { direction: { title: 'a\rb' }, model: 'c\nd', prompt: 'omit me' },
  ].map((params, i) => ({ ...job('row' + i, 'failed', i + 1), mock: false, params }))
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true })
  await render()
  await click('Copy CSV rows without header')
  assert.equal(historyExportFeedback(button, 'Copy CSV rows without header').textContent, 'No history to copy. Clipboard unchanged.')
  assert.deepEqual(texts, [])
  state.rows = rows
  await act(async () => globalThis.document.emit('visibilitychange'))
  await searchHistory(container, '星')
  await click('Copy CSV rows without header')
  assert.equal(texts.at(-1), '"星,月 🎶",failed,"a""b","first\r\nsecond",' + rows[0].created_at)
  assert.equal(historyExportFeedback(button, 'Copy CSV rows without header').textContent, 'CSV rows copied · 1')
  assert.doesNotMatch(texts.at(-1), /^title,status,provider,model,created_at/u)
  await searchHistory(container, 'missing')
  await click('Copy CSV rows without header')
  assert.equal(historyExportFeedback(button, 'Copy CSV rows without header').textContent, 'No matching jobs to copy. Clipboard unchanged.')
  assert.equal(texts.length, 1)
  await searchHistory(container, '')
  await language('zh-CN')
  await click('复制无表头 CSV 行')
  assert.equal(texts.at(-1), [
    '"星,月 🎶",failed,"a""b","first\r\nsecond",' + rows[0].created_at,
    '"a\rb",failed,,"c\nd",' + rows[1].created_at,
  ].join('\r\n'))
  assert.equal(historyExportFeedback(button, '复制无表头 CSV 行').textContent, '已复制 CSV 行 · 2')
  assert.equal(texts.length, 2)
})

test('history CSV preserves commas, quotes, embedded line breaks, blank cells and exact timestamps', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const created_at = '2026-12-31T20:00:00.123456789+02:00'
  const rows = [
    { title: ' 星,月 🎶 ', provider: 'a"b', route_model: 'first\r\nsecond', model: 'unused' },
    { direction: { title: 'a\rb' }, model: 'c\nd', prompt: 'omit me' },
    { title: 'A "quote", then\n"another"', provider: 'left\tright', model: ' ' },
    { title: ' ', lyrics: 'omit me' },
  ].map((params, i) => ({ ...job('row' + i, 'failed'), mock: false, params, created_at }))
  const { render, container, click, button, language } = setup(t, rows, { noPreview: true })
  await render()
  assert.equal(button('Copy CSV').getAttribute('type'), 'button')
  assert.equal(button('Copy CSV').getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  await click('Copy CSV')
  assert.deepEqual(texts, [[
    historyCSVHeader,
    `"星,月 🎶",failed,"a""b","first\r\nsecond",${created_at}`,
    `"a\rb",failed,,"c\nd",${created_at}`,
    `"A ""quote"", then\n""another""",failed,left\tright,,${created_at}`,
    `,failed,,,${created_at}`,
  ].join('\r\n')])
  assert.match(container.textContent, /CSV copied · 4/)
  assert.equal(button('Download CSV').getAttribute('type'), 'button')
  assert.equal(button('Download CSV').getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  await checkHistoryDownload(click, downloads, texts, 'CSV')
  // Count jobs even when a single record spans several physical lines.
  assert.equal(downloadFeedback(button).textContent, 'CSV download started · 4')
  await language('zh')
  assert.equal(downloadFeedback(button, '下载 CSV').textContent, '已开始下载 CSV · 4')
  await language('zh-TW')
  assert.equal(downloadFeedback(button, '下載 CSV').textContent, '已開始下載 CSV · 4')
  assert.equal(downloads.links.length, 1)
  assert.equal(texts.length, 1)
  await new Promise(resolve => globalThis.setTimeout(resolve, 0))
  assert.deepEqual(downloads.revoked, ['blob:history-1'])
})

test('history CSV guards formula prefixes before quoting and leaves the other formats unchanged', async t => {
  const { texts, writes } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = [
    { title: '  =SUM(1,2) ', provider: '+plus', route_model: '-minus' },
    { direction: { title: '@name' }, provider: ' =say("hi")', model: '+one\ntwo' },
    { title: 'already=plain', provider: "'@text", model: 'model-2' },
  ].map((params, i) => ({ ...job('row' + i, 'failed'), params }))
  const { render, click } = setup(t, rows, { noPreview: true })
  await render()
  await click('Copy CSV')
  assert.equal(texts[0], [
    historyCSVHeader,
    `"'=SUM(1,2)",failed,'+plus,'-minus,2026-12-31T20:00:00Z`,
    `'@name,failed,"'=say(""hi"")","'+one\ntwo",2026-12-31T20:00:00Z`,
    `already=plain,failed,'@text,model-2,2026-12-31T20:00:00Z`,
  ].join('\r\n'))
  await checkHistoryDownload(click, downloads, texts, 'CSV')
  await click('Copy JSON')
  assert.equal(writes[0][0].title, '=SUM(1,2)')
  await click('Copy Markdown')
  assert.ok(texts.at(-1).includes('  - provider: +plus'))
  await click('Copy TSV')
  assert.ok(texts.at(-1).includes('=SUM(1,2)\tfailed\t+plus\t-minus\t'))
  await new Promise(resolve => globalThis.setTimeout(resolve, 0))
  assert.deepEqual(downloads.revoked, ['blob:history-1'])
})

for (const [format, record] of [
  ['JSON', JSON.stringify([{ title: '', status: 'failed', provider: 'mock', created_at: '2026-12-31T20:00:00Z' }], null, 2)],
  ['Markdown', '- title:\n  - status: failed\n  - provider: mock\n  - created_at: 2026-12-31T20:00:00Z'],
  ['CSV', historyCSVHeader + '\r\n,failed,mock,,2026-12-31T20:00:00Z'],
  ['TSV', historyTSVHeader + '\n\tfailed\tmock\t\t2026-12-31T20:00:00Z'],
]) {
  test(`history ${format} download distinguishes empty and filtered results, reports failures and retries in all languages`,
    t => checkHistoryDownloadFeedback(t, format, record))
}

test('history plain text download distinguishes empty and filtered results, reports failures and retries in all languages', t =>
  checkHistoryDownloadFeedback(t, 'plain text', 'title: — · status: failed · provider: mock · model: — · created_at: 2026-12-31T20:00:00Z', {
    zhSuffix: '纯文本', twSuffix: '純文字',
  }))

test('history HTML table download distinguishes empty and filtered results, reports failures and retries in all languages', t =>
  checkHistoryDownloadFeedback(t, 'HTML table', [
    historyHTMLTableHeader,
    '<tr><td></td><td>failed</td><td>mock</td><td></td><td>2026-12-31T20:00:00Z</td></tr>',
    '</tbody>', '</table>',
  ].join('\n'), { zhSuffix: ' HTML 表格' }))

async function checkHistoryDownloadFeedback(t, format, record, { zhSuffix = ' ' + format, twSuffix = zhSuffix } = {}) {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const { render, state, container, language, button, click } = setup(t, [], { noPreview: true })
  const name = format[0].toUpperCase() + format.slice(1)
  const labels = [
    ['en', `Download ${format}`, 'No history to download.', 'No matching jobs to download.',
      `Could not start the ${format} download. Check browser permissions and try again.`, `${name} download started · 1`],
    ['zh', `下载${zhSuffix}`, '没有可下载的生成历史。', '没有符合条件的任务可下载。',
      `无法开始下载${zhSuffix}，请检查浏览器权限后重试。`, `已开始下载${zhSuffix} · 1`],
    ['zh-TW', `下載${twSuffix}`, '沒有可下載的生成歷史。', '沒有符合條件的任務可下載。',
      `無法開始下載${twSuffix}，請檢查瀏覽器權限後重試。`, `已開始下載${twSuffix} · 1`],
  ]
  await render()
  assert.ok(button('Download ' + format))
  for (const [lang, label, empty] of labels) {
    await language(lang)
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, empty)
  }
  state.rows = [job('one', 'failed')]
  await act(async () => globalThis.document.emit('visibilitychange'))
  await searchHistory(container, 'missing')
  for (const [lang, label, , noMatches] of labels) {
    await language(lang)
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, noMatches)
  }
  assert.deepEqual(downloads.files, [])
  assert.deepEqual(downloads.links, [])
  assert.deepEqual(texts, [])
  await searchHistory(container, '')
  for (const [lang, label, , , failed, started] of labels) {
    await language(lang)
    const count = downloads.files.length
    for (const fail of ['url', 'click']) {
      downloads.fail = fail
      await click(label)
      assert.equal(downloadFeedback(button, label).getAttribute('role'), 'alert')
      assert.equal(downloadFeedback(button, label).textContent, failed)
      assert.doesNotMatch(container.textContent, /Synthetic .* failure/)
    }
    assert.equal(downloads.files.length, count + 1)
    downloads.fail = undefined
    await click(label)
    assert.equal(downloadFeedback(button, label).getAttribute('role'), 'status')
    assert.equal(downloadFeedback(button, label).textContent, started)
    assert.equal(downloads.files.length, count + 2)
    assert.equal(await downloads.files.at(-1).text(), record)
  }
  await new Promise(resolve => globalThis.setTimeout(resolve, 0))
  assert.equal(downloads.files.length, 6)
  assert.deepEqual(downloads.revoked, downloads.links.map(link => link.href))
  assert.deepEqual(texts, [])
}

test('history JSON download matches Copy JSON bytes and compact JSON values for escapes, Unicode and missing fields', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const created_at = '2026-12-31T20:00:00.123456789+02:00'
  const title = '星\t"月"  🎶\r\n\\night'
  const rows = [
    { title, provider: 'alpha', route_model: 'Mix', model: 'unused', lyrics: 'omit me' },
    { direction: { title: 'Dawn' }, prompt: 'silver sky' },
  ].map((params, i) => ({ ...job('row' + i, 'failed'), mock: false, params, created_at }))
  const { render, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  for (const action of ['Download JSON', 'Copy compact JSON']) {
    assert.equal(button(action).getAttribute('type'), 'button')
    assert.equal(button(action).getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  }
  await click('Copy JSON')
  const dawn = { title: 'Dawn', status: 'failed', created_at }
  const expected = [{ title, status: 'failed', provider: 'alpha', model: 'Mix', created_at }, dawn]
  assert.deepEqual(texts, [JSON.stringify(expected, null, 2)])
  await checkHistoryDownload(click, downloads, texts, 'JSON')
  assert.equal(downloadFeedback(button, 'Download JSON').textContent, 'JSON download started · 2')
  await click('Copy compact JSON')
  assert.equal(texts.at(-1), JSON.stringify(expected))
  assert.deepEqual(JSON.parse(texts.at(-1)), JSON.parse(await downloads.files[0].text()))
  assert.equal(historyExportFeedback(button, 'Copy compact JSON').textContent, 'Compact JSON copied · 2')
  // Download the new result directly, without copying the matching prompt or reusing the previous JSON.
  await searchHistory(container, 'silver')
  assert.equal(downloadFeedback(button, 'Download JSON').textContent, '')
  assert.equal(historyExportFeedback(button, 'Copy compact JSON').textContent, '')
  await click('Download JSON')
  assert.equal(texts.length, 2)
  assert.equal(downloads.links.length, 2)
  assert.deepEqual(new Uint8Array(await downloads.files[1].arrayBuffer()), new TextEncoder().encode(JSON.stringify([dawn], null, 2)))
  assert.equal(downloadFeedback(button, 'Download JSON').textContent, 'JSON download started · 1')
  await click('Copy compact JSON')
  assert.equal(texts.at(-1), JSON.stringify([dawn]))
  assert.equal(historyExportFeedback(button, 'Copy compact JSON').textContent, 'Compact JSON copied · 1')
  assert.equal(downloads.files.length, 2)
})

test('history Markdown list download matches Copy Markdown bytes in filtered display order', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2027, 0, 2, 12).getTime() })
  const stamp = days => new Date(2027, 0, 2 - days, 12).toISOString()
  const rows = [
    { ...job('newer', 'running', 3), created_at: stamp(0), params: { title: 'Z *Moon*', provider: 'alpha', route_model: 'Slate' } },
    { ...job('older', 'running', 2), created_at: stamp(3), params: { title: 'M [Moon]', provider: 'alpha', route_model: 'Slate' } },
    { ...job('other', 'failed', 1), created_at: stamp(10), params: { title: 'Moon', provider: 'beta', route_model: 'Slate' } },
  ]
  const { render, container, click, button, language } = setup(t, rows, { noPreview: true })
  await render()
  await searchHistory(container, 'moon')
  await click('Last 7 days (2)')
  await click('Generating (2)')
  await chooseHistory(container, 'Provider', 'alpha')
  await chooseHistory(container, 'Model', 'Slate')
  const expected = {
    'Newest first': [
      String.raw`- title: Z \*Moon\*
  - status: running
  - provider: alpha
  - model: Slate
  - created_at: ${stamp(0)}`,
      String.raw`- title: M \[Moon\]
  - status: running
  - provider: alpha
  - model: Slate
  - created_at: ${stamp(3)}`,
    ],
    'Oldest first': [
      String.raw`- title: M \[Moon\]
  - status: running
  - provider: alpha
  - model: Slate
  - created_at: ${stamp(3)}`,
      String.raw`- title: Z \*Moon\*
  - status: running
  - provider: alpha
  - model: Slate
  - created_at: ${stamp(0)}`,
    ],
    'Title A–Z': [
      String.raw`- title: M \[Moon\]
  - status: running
  - provider: alpha
  - model: Slate
  - created_at: ${stamp(3)}`,
      String.raw`- title: Z \*Moon\*
  - status: running
  - provider: alpha
  - model: Slate
  - created_at: ${stamp(0)}`,
    ],
  }
  for (const [order, lines] of Object.entries(expected)) {
    await click(order)
    await click('Copy Markdown')
    const copied = texts.at(-1)
    assert.equal(copied, lines.join('\n\n'))
    await click('Download Markdown')
    const count = downloads.files.length
    assert.deepEqual(downloads.links.at(-1), { download: 'quya-generation-history-list.md', href: 'blob:history-' + count })
    assert.equal(downloads.files.at(-1).type, 'text/markdown;charset=utf-8')
    assert.deepEqual(new Uint8Array(await downloads.files.at(-1).arrayBuffer()), new TextEncoder().encode(copied))
    assert.equal(downloadFeedback(button, 'Download Markdown').textContent, 'Markdown download started · 2')
  }
  assert.equal(texts.length, 3)
  assert.equal(downloadFeedback(button, 'Download Markdown').textContent, 'Markdown download started · 2')
  await language('zh')
  assert.equal(downloadFeedback(button, '下载 Markdown').textContent, '已开始下载 Markdown · 2')
  await language('zh-TW')
  assert.equal(downloadFeedback(button, '下載 Markdown').textContent, '已開始下載 Markdown · 2')
})

test('history Markdown list download distinguishes empty history and no matches in all languages', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const { render, state, container, language, button, click } = setup(t, [], { noPreview: true })
  const labels = [
    ['en', 'Download Markdown', 'No history to download.', 'No matching jobs to download.'],
    ['zh', '下载 Markdown', '没有可下载的生成历史。', '没有符合条件的任务可下载。'],
    ['zh-TW', '下載 Markdown', '沒有可下載的生成歷史。', '沒有符合條件的任務可下載。'],
  ]
  await render()
  for (const [lang, label, empty] of labels) {
    await language(lang)
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, empty)
  }
  state.rows = [job('one', 'failed')]
  await act(async () => globalThis.document.emit('visibilitychange'))
  await searchHistory(container, 'missing')
  for (const [lang, label, , noMatches] of labels) {
    await language(lang)
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, noMatches)
  }
  assert.deepEqual(downloads.files, [])
  assert.deepEqual(downloads.links, [])
  assert.deepEqual(texts, [])
})

test('history TSV download matches Copy TSV bytes for formula prefixes, whitespace, Unicode and blank cells', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const created_at = '2026-12-31T20:00:00.123456789+02:00'
  const rows = [
    { title: ' =星\t月 🎶 ', provider: '+a\r\nb', route_model: '-c\rd\ne' },
    { direction: { title: '@name' }, prompt: 'omit me', lyrics: 'omit me' },
  ].map((params, i) => ({ ...job('row' + i, 'failed'), mock: false, params, created_at }))
  const { render, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  assert.equal(button('Download TSV').getAttribute('type'), 'button')
  assert.equal(button('Download TSV').getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  await click('Copy TSV')
  assert.deepEqual(texts, [[
    historyTSVHeader,
    `=星 月 🎶\tfailed\t+a b\t-c d e\t${created_at}`,
    `@name\tfailed\t\t\t${created_at}`,
  ].join('\n')])
  await checkHistoryDownload(click, downloads, texts, 'TSV')
  assert.equal(downloadFeedback(button, 'Download TSV').textContent, 'TSV download started · 2')
})

test('history TSV download uses the current prompt match while a previous copy is pending', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = [
    { ...job('first', 'failed'), params: { title: 'First' } },
    { ...job('second', 'failed'), params: { title: '月光', prompt: 'silver sky', provider: 'alpha', model: 'Mix' } },
  ]
  const { render, container, click, button, language } = setup(t, rows, { noPreview: true })
  await render()
  await searchHistory(container, 'first')
  const pending = clipboard.pending = Promise.withResolvers()
  await click('Copy TSV')
  assert.equal(historyExportFeedback(button, 'Copy TSV').textContent, 'Copying TSV…')
  // Both searches return one job. Download the new row without copying it first.
  await searchHistory(container, 'silver')
  await click('Download TSV')
  assert.equal(downloads.links.length, 1)
  assert.equal(downloads.links[0].download, 'quya-generation-history.tsv')
  const expected = historyTSVHeader + '\n月光\tfailed\talpha\tMix\t2026-12-31T20:00:00Z'
  assert.deepEqual(new Uint8Array(await downloads.files[0].arrayBuffer()), new TextEncoder().encode(expected))
  await act(async () => pending.resolve())
  assert.deepEqual(texts, [historyTSVHeader + '\nFirst\tfailed\tmock\t\t2026-12-31T20:00:00Z'])
  assert.equal(historyExportFeedback(button, 'Copy TSV').textContent, '')
  assert.equal(downloadFeedback(button, 'Download TSV').textContent, 'TSV download started · 1')
  await language('zh')
  assert.equal(downloadFeedback(button, '下载 TSV').textContent, '已开始下载 TSV · 1')
  await language('zh-TW')
  assert.equal(downloadFeedback(button, '下載 TSV').textContent, '已開始下載 TSV · 1')
  assert.equal(downloads.links.length, 1)
})

test('history Markdown table download is byte-for-byte the copied table in display order', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2027, 0, 2, 12).getTime() })
  const stamp = days => new Date(2027, 0, 2 - days, 12).toISOString()
  const rows = [
    { ...job('newer', 'running', 3), created_at: stamp(0), params: { title: 'Z Moon', provider: 'alpha', route_model: 'Slate' } },
    { ...job('older', 'running', 2), created_at: stamp(3), params: { title: 'A Moon', provider: 'alpha', route_model: 'Slate' } },
    { ...job('other', 'failed', 1), created_at: stamp(10), params: { title: 'Moon', provider: 'beta', route_model: 'Slate' } },
  ]
  const { render, container, click, button } = setup(t, rows, { noPreview: true })
  await render()
  await searchHistory(container, 'moon')
  await click('Last 7 days (2)')
  await click('Generating (2)')
  await chooseHistory(container, 'Provider', 'alpha')
  await chooseHistory(container, 'Model', 'Slate')
  await click('Oldest first')
  await click('Copy Markdown table')
  const copied = texts.at(-1)
  assert.equal(copied, [
    historyMarkdownTableHeader,
    `| A Moon | running | alpha | Slate | ${stamp(3)} |`,
    `| Z Moon | running | alpha | Slate | ${stamp(0)} |`,
  ].join('\n'))
  await click('Download Markdown table')
  assert.equal(downloads.links.at(-1).download, 'quya-generation-history.md')
  assert.equal(downloads.files.at(-1).type, 'text/markdown;charset=utf-8')
  assert.deepEqual(new Uint8Array(await downloads.files.at(-1).arrayBuffer()), new TextEncoder().encode(copied))
  assert.equal(texts.length, 1)
  assert.equal(downloadFeedback(button, 'Download Markdown table').textContent, 'Markdown table download started · 2')
})

test('history Markdown table download distinguishes empty history and no matches in all languages', async t => {
  const { texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const { render, state, container, language, button, click } = setup(t, [], { noPreview: true })
  const labels = [
    ['en', 'Download Markdown table', 'No history to download.', 'No matching jobs to download.'],
    ['zh', '下载 Markdown 表格', '没有可下载的生成历史。', '没有符合条件的任务可下载。'],
    ['zh-TW', '下載 Markdown 表格', '沒有可下載的生成歷史。', '沒有符合條件的任務可下載。'],
  ]
  await render()
  for (const [lang, label, empty] of labels) {
    await language(lang)
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, empty)
  }
  state.rows = [job('one', 'failed')]
  await act(async () => globalThis.document.emit('visibilitychange'))
  await searchHistory(container, 'missing')
  for (const [lang, label, , noMatches] of labels) {
    await language(lang)
    await click(label)
    assert.equal(downloadFeedback(button, label).textContent, noMatches)
  }
  assert.deepEqual(downloads.files, [])
  assert.deepEqual(downloads.links, [])
  assert.deepEqual(texts, [])
})

test('history TSV follows live status, all four filters and the visible sort order', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const rows = [
    { ...job('current', 'queued'), params: { title: ' Z Moon ', provider: 'alpha', route_model: 'Slate', model: 'unused' } },
    { ...job('other', 'running'), params: { direction: { title: 'A 🎶' }, prompt: 'Moon glow', provider: ' alpha ', model: ' Slate ' } },
    { ...job('status', 'failed'), params: { title: 'Moon', provider: 'alpha', model: 'Slate' } },
    { ...job('search', 'running'), params: { title: 'Sun', provider: 'alpha', model: 'Slate' } },
    { ...job('provider', 'running'), params: { title: 'Moon', provider: 'beta', model: 'Slate' } },
    { ...job('model', 'running'), params: { title: 'Moon', provider: 'alpha', model: 'Lake' } },
  ].map((row, i) => ({ ...row, created_at: '2026-12-31T20:00:00.00000' + (6 - i) + '+02:00' }))
  const { render, state, container, button, click } = setup(t, rows)
  await render()
  assert.equal(button('Copy TSV').getAttribute('type'), 'button')
  assert.equal(button('Copy TSV').getAttribute('aria-describedby'), historySearch(container).getAttribute('aria-describedby'))
  const queued = clipboard.pending = Promise.withResolvers()
  await click('Copy TSV')
  assert.match(texts[0], /Z Moon\tqueued\talpha\tSlate/u)
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'running', attempts: 2 }))
  await act(async () => queued.resolve())
  assert.doesNotMatch(container.textContent, /TSV copied|Copying TSV/)
  clipboard.pending = undefined
  const reads = [state.historyReads, state.accountReads]
  await searchHistory(container, ' mOoN ')
  await click('Generating (4)')
  await chooseHistory(container, 'Provider', 'alpha')
  await chooseHistory(container, 'Model', 'Slate')
  assert.equal(historyResults(container), 'Matching jobs · 2 / 6')
  const z = 'Z Moon\trunning\talpha\tSlate\t2026-12-31T20:00:00.000006+02:00'
  const a = 'A 🎶\trunning\talpha\tSlate\t2026-12-31T20:00:00.000005+02:00'
  for (const [sort, first, second] of [['Newest first', z, a], ['Oldest first', a, z], ['Title A–Z', a, z]]) {
    await click(sort)
    assert.doesNotMatch(container.textContent, /TSV copied/)
    await click('Copy TSV')
    assert.equal(texts.at(-1), [historyTSVHeader, first, second].join('\n'))
    assert.match(container.textContent, /TSV copied · 2/)
  }
  assert.equal(texts.length, 4)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history TSV keeps five columns with tabs, CRLF, CR, LF and missing fields', async t => {
  const { texts } = historyClipboard(t)
  const rows = [
    { title: 'One\tTwo\r\nThree\rFour\nFive', provider: 'ex\tample', route_model: 'A\r\nB\tC' },
    { provider: 'left\nside', model: ' ', prompt: 'omit me' },
    { title: '🎶', provider: {}, model: 'right\rside' },
    { title: ' ', direction: { genre: 'omit me' } },
  ].map((params, i) => ({ ...job('row' + i, 'failed'), mock: false, params }))
  const { render, click } = setup(t, rows, { noPreview: true })
  await render()
  await click('Copy TSV')
  assert.deepEqual(texts, [[
    historyTSVHeader,
    'One Two Three Four Five\tfailed\tex ample\tA B C\t2026-12-31T20:00:00Z',
    '\tfailed\tleft side\t\t2026-12-31T20:00:00Z',
    '🎶\tfailed\t\tright side\t2026-12-31T20:00:00Z',
    '\tfailed\t\t\t2026-12-31T20:00:00Z',
  ].join('\n')])
})

for (const [format, header] of [['TSV', historyTSVHeader + '\n'], ['CSV', historyCSVHeader + '\r\n']]) {
  test(`history ${format} reports empty history, no matches, denied access and retry in all three languages`,
    t => checkHistoryCopyFeedback(t, format, header))
}

async function checkHistoryCopyFeedback(t, format, header, {
  zhSuffix = ' ' + format, twSuffix = zhSuffix, emptyFeedback = {},
} = {}) {
  const { clipboard, texts } = historyClipboard(t)
  const { render, state, container, language, button, click } = setup(t, [], { noPreview: true })
  const name = format[0].toUpperCase() + format.slice(1)
  const labels = [
    ['en', `Copy ${format}`, 'No saved generations for this song yet.', 'No jobs match your search.',
      'Nothing to copy. Clipboard unchanged.', `Copying ${format}…`, `Could not copy ${format}. Check clipboard access and try again.`, `${name} copied · 1`],
    ['zh', `复制${zhSuffix}`, '这首歌还没有保存的生成任务。', '没有匹配搜索词的任务。',
      '没有可复制的记录，剪贴板未更改。', `正在复制${zhSuffix}…`, `无法复制${zhSuffix}，请检查剪贴板权限后重试。`, `已复制${zhSuffix} · 1`],
    ['zh-TW', `複製${twSuffix}`, '這首歌還沒有保存的生成任務。', '沒有符合搜尋詞的任務。',
      '沒有可複製的紀錄，剪貼簿未變更。', `正在複製${twSuffix}…`, `無法複製${twSuffix}，請檢查剪貼簿權限後重試。`, `已複製${twSuffix} · 1`],
  ]
  const feedback = label => historyExportFeedback(button, label).textContent
  await render()
  for (const [lang, label, empty, , unchanged] of labels) {
    await language(lang)
    await click(label)
    assert.ok(historyResults(container).endsWith(empty))
    assert.equal(feedback(label), emptyFeedback[lang]?.empty ?? unchanged)
  }
  assert.deepEqual(texts, [])
  state.rows = [job('one', 'failed')]
  await act(async () => globalThis.document.emit('visibilitychange'))
  for (const [lang, label, , noMatches, unchanged, pending, denied, success] of labels) {
    await language(lang)
    await searchHistory(container, 'missing')
    const count = texts.length
    await click(label)
    assert.ok(historyResults(container).endsWith(noMatches))
    assert.equal(feedback(label), emptyFeedback[lang]?.noMatches ?? unchanged)
    assert.equal(texts.length, count)
    await searchHistory(container, '')
    clipboard.pending = Promise.withResolvers()
    await act(async () => {
      button(label).emit('click')
      button(label).emit('click')
    })
    assert.equal(texts.length, count + 1)
    assert.notEqual(button(label).getAttribute('disabled'), null)
    assert.equal(feedback(label), pending)
    await act(async () => clipboard.pending.reject(new Error('Synthetic denial')))
    assert.equal(historyExportFeedback(button, label).getAttribute('role'), 'alert')
    assert.equal(feedback(label), denied)
    assert.doesNotMatch(container.textContent, /Synthetic denial/)
    clipboard.pending = undefined
    await click(label)
    assert.equal(feedback(label), success)
    assert.equal(texts.length, count + 2)
  }
  assert.equal(texts.length, 6)
  assert.ok(texts.every(text => text.startsWith(header)))
}

test('history TSV ignores repeated clicks and stale results across identical views and accounts', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const options = { noPreview: true, accountId: 'first' }
  const { render, container, click, button } = setup(t, [job('same', 'failed')], options)
  await render()
  const stale = clipboard.pending = Promise.withResolvers()
  await act(async () => {
    button('Copy TSV').emit('click')
    button('Copy TSV').emit('click')
  })
  assert.equal(texts.length, 1)
  assert.notEqual(button('Copy TSV').getAttribute('disabled'), null)
  await click('Failed (1)')
  await click('All (1)')
  await act(async () => stale.resolve())
  assert.doesNotMatch(container.textContent, /TSV copied|Copying TSV/)
  const first = clipboard.pending = Promise.withResolvers()
  await click('Copy TSV')
  options.accountId = 'second'
  await render()
  assert.doesNotMatch(container.textContent, /TSV copied|Copying TSV|Could not copy TSV/)
  const second = clipboard.pending = Promise.withResolvers()
  await click('Copy TSV')
  await act(async () => first.reject(new Error('Previous account')))
  assert.doesNotMatch(container.textContent, /TSV copied|Could not copy TSV/)
  assert.match(container.textContent, /Copying TSV…/)
  await act(async () => second.resolve())
  assert.match(container.textContent, /TSV copied · 1/)
  options.accountId = 'first'
  await render()
  assert.doesNotMatch(container.textContent, /TSV copied|Copying TSV|Could not copy TSV/)
  assert.equal(texts.length, 3)
})

test('history compact JSON counts identical rows and ignores a late copy after refresh', async t => {
  const { clipboard, texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const rows = [2, 1].map(revision => ({
    ...job('take-' + revision, 'failed', revision),
    params: { title: 'A  B', prompt: 'take ' + revision },
  }))
  const { render, state, container, click, button } = setup(t, rows, { noPreview: true })
  const label = 'Copy compact JSON'
  const feedback = () => historyExportFeedback(button, label).textContent
  const row = { title: 'A  B', status: 'failed', provider: 'mock', created_at: rows[0].created_at }
  await render()
  await searchHistory(container, 'take')
  const pending = clipboard.pending = Promise.withResolvers()
  await click(label)
  assert.equal(feedback(), 'Copying compact JSON…')
  assert.deepEqual(texts, [JSON.stringify([row, row])])
  clipboard.pending = undefined
  for (const visible of [rows.slice(1), rows]) {
    state.rows = visible
    await act(async () => globalThis.document.emit('visibilitychange'))
    assert.deepEqual(historyRevisions(container), visible.map(item => item.revision))
    assert.equal(feedback(), '')
    await click(label)
    assert.equal(texts.at(-1), JSON.stringify(visible.map(() => row)))
    assert.equal(feedback(), 'Compact JSON copied · ' + visible.length)
  }
  await act(async () => pending.reject(new Error('Synthetic late denial')))
  assert.equal(feedback(), 'Compact JSON copied · 2')
  assert.equal(texts.length, 3)
  assert.deepEqual(downloads.files, [])
  assert.deepEqual(state.posts, [])
})

test('history JSON guards rapid clicks, reports clipboard errors locally and allows retry', async t => {
  const { clipboard, writes } = historyClipboard(t)
  const { render, container, button, click, language } = setup(t, [job('one', 'cancelled')], { noPreview: true })
  await render()
  clipboard.pending = Promise.withResolvers()
  await act(async () => {
    button('Copy JSON').emit('click')
    button('Copy JSON').emit('click')
  })
  assert.equal(writes.length, 1)
  assert.notEqual(button('Copy JSON').getAttribute('disabled'), null)
  assert.match(container.textContent, /Copying…/)
  assert.doesNotMatch(container.textContent, /JSON copied/)
  await act(async () => clipboard.pending.reject(new Error('Synthetic denial')))
  assert.match(container.textContent, /Could not copy JSON/)
  assert.doesNotMatch(container.textContent, /Synthetic denial|JSON copied/)
  clipboard.pending = undefined
  await click('Copy JSON')
  assert.match(container.textContent, /JSON copied · 1/)
  assert.doesNotMatch(container.textContent, /Could not copy JSON/)
  delete globalThis.navigator.clipboard
  await language('zh')
  await click('复制 JSON')
  assert.match(container.textContent, /无法复制 JSON/)
  assert.doesNotMatch(container.textContent, /已复制 JSON/)
  await language('zh-TW')
  await click('複製 JSON')
  assert.match(container.textContent, /無法複製 JSON/)
  assert.equal(writes.length, 2)
})

test('history JSON ignores late success and failure across filters, repeated views and account changes', async t => {
  const { clipboard, writes } = historyClipboard(t)
  const options = { noPreview: true, accountId: 'first' }
  const rows = [{ ...job('same', 'failed'), params: { title: 'First' } }]
  const { render, container, state, click, button } = setup(t, rows, options)
  await render()
  const stale = clipboard.pending = Promise.withResolvers()
  await click('Copy JSON')
  await click('Cancelled (0)')
  await click('Copy JSON')
  assert.match(container.textContent, /Nothing to copy/)
  assert.equal(writes.length, 1)
  await click('All (1)')
  await act(async () => stale.resolve())
  assert.doesNotMatch(container.textContent, /Nothing to copy|JSON copied|Copying…/)
  const first = clipboard.pending = Promise.withResolvers()
  await click('Copy JSON')
  options.accountId = 'second'
  state.rows = [{ ...rows[0], params: { title: 'Second' } }]
  await render()
  const second = clipboard.pending = Promise.withResolvers()
  await click('Copy JSON')
  await act(async () => first.reject(new Error('Previous account')))
  assert.doesNotMatch(container.textContent, /Could not copy JSON|JSON copied/)
  assert.notEqual(button('Copy JSON').getAttribute('disabled'), null)
  options.accountId = 'first'
  state.rows = rows
  await render()
  await act(async () => second.resolve())
  assert.doesNotMatch(container.textContent, /Could not copy JSON|JSON copied|Copying…/)
  assert.deepEqual(writes.map(items => items[0].title), ['First', 'First', 'Second'])
  assert.deepEqual(state.posts, [])
})

test('history sorting preserves server ties, handles untitled jobs and restores the original order without requests', async t => {
  const rows = [
    { ...job('latest', 'failed', 7), params: { title: ' Zulu ', direction: { title: 'Alpha' } } },
    { ...job('prompt', 'failed', 6), params: { prompt: 'Aardvark', direction: ['Alpha'] } },
    { ...job('ten', 'failed', 5), params: { direction: { title: 'Track 10' } } },
    { ...job('two', 'failed', 4), params: { title: '  ', direction: { title: ' Track 2 ' } } },
    { ...job('tie', 'failed', 3), params: { title: 'track 2' }, created_at: '2026-12-31T21:00:00+01:00' },
    { ...job('invalid', 'failed', 2), params: { title: 42, direction: { title: [] } }, created_at: '2026-12-31T19:30:00Z' },
    { ...job('earliest', 'failed', 1), params: { title: 'Echo' }, created_at: '2026-12-31T21:00:00+02:00' },
  ]
  const { render, state, container, button, click } = setup(t, rows, { noPreview: true })
  const original = structuredClone(rows)
  state.history = () => rows
  await render()
  const reads = [state.historyReads, state.accountReads]
  assertHistorySort(container, 0)
  assert.deepEqual(historyRevisions(container), [7, 6, 5, 4, 3, 2, 1])
  await click('Oldest first')
  assertHistorySort(container, 1)
  assert.deepEqual(historyRevisions(container), [1, 2, 7, 6, 5, 4, 3])
  await act(async () => {
    for (const label of ['Title A–Z', 'Newest first', 'Oldest first', 'Title A–Z', 'Title A–Z']) {
      button(label).emit('click')
    }
  })
  assertHistorySort(container, 2)
  assert.deepEqual(historyRevisions(container), [1, 4, 3, 5, 7, 6, 2])
  assert.equal(historyResults(container), 'Matching jobs · 7 / 7')
  await click('Newest first')
  assert.deepEqual(historyRevisions(container), [7, 6, 5, 4, 3, 2, 1])
  assert.deepEqual(rows, original)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history sorting distinguishes microseconds and keeps equivalent timestamps in server order', async t => {
  const rows = [
    '2027-01-01T10:00:00.123457Z',
    '2027-01-01T10:00:00.123456Z',
    '2027-01-01T11:00:00.123000+01:00',
    '2027-01-01T10:00:00.123Z',
  ].map((created_at, index) => ({ ...job('task-' + index, 'failed', 4 - index), created_at }))
  const { render, container, click } = setup(t, rows, { noPreview: true })
  await render()
  await click('Oldest first')
  assert.deepEqual(historyRevisions(container), [2, 1, 3, 4])
  await click('Newest first')
  assert.deepEqual(historyRevisions(container), [4, 3, 2, 1])
})

test('history sorting reorders just the visible matches and keeps all status counts and match text', async t => {
  const rows = [
    { ...job('new', 'failed', 5), params: { title: 'Blue Moon' } },
    { ...job('done', 'succeeded', 4), params: { direction: { title: 'Moonrise' } } },
    { ...job('other', 'failed', 3), params: { title: 'Amber' } },
    { ...job('middle', 'failed', 2), params: { direction: { title: 'Azure', mood: 'Moonlit' } } },
    { ...job('old', 'failed', 1), params: { prompt: 'Moon glow' } },
  ].map(row => ({ ...row, created_at: '2026-12-31T20:00:0' + row.revision + 'Z' }))
  const { render, state, container, button, click } = setup(t, rows, { noPreview: true })
  await render()
  await searchHistory(container, 'Moon')
  await click('Failed (3)')
  for (const [order, expected] of [['Oldest first', [1, 2, 5]], ['Newest first', [5, 2, 1]], ['Title A–Z', [2, 5, 1]]]) {
    await click(order)
    assert.deepEqual(historyRevisions(container), expected)
    assert.equal(historyResults(container), 'Matching jobs · 3 / 5')
    for (const label of ['All (4)', 'Queued (0)', 'Generating (0)', 'Completed (1)', 'Failed (3)', 'Cancelled (0)']) {
      assert.equal(button(label).getAttribute('aria-pressed'), String(label === 'Failed (3)'))
    }
  }
  assert.deepEqual(container.findAll('ARTICLE').map(row => row.findAll('P')[0].textContent),
    ['Moonlit', 'Blue Moon', 'Moon glow'])
  await click('All (4)')
  assert.deepEqual(historyRevisions(container), [2, 5, 4, 1])
  await click('Clear history search')
  assertHistorySort(container, 2)
  assert.deepEqual(historyRevisions(container), [3, 2, 5, 4, 1])
  assert.equal(historyResults(container), 'Matching jobs · 5 / 5')
  assert.deepEqual(state.posts, [])
})

test('history search matches title and prompt substrings once per job, excluding unrelated metadata', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rows = [
    { ...job('new', 'failed', 5), params: { direction: {
      title: 'Blue Moon', genre: 'Jazz', mood: 'Moonlit', instruments: ['銅管'], vocals: 'Alto', perspective: 'First person',
    } } },
    { ...job('done', 'succeeded', 4), params: { prompt: 'A mOOn over [雪]', title: 'Orbit' } },
    { ...job('old', 'failed', 3), params: { direction: { title: '雨夜', prompt: 'Moon rise' } } },
    { ...job('moon', 'failed', 2), params: { provider_profile_name: 'Moon', direction: { extra: 'Moon' } } },
    { ...job('bad', 'cancelled', 1), params: { title: 123, prompt: ['Moon'], direction: null } },
  ]
  const { render, container, state, click, button } = setup(t, rows, { noPreview: true })
  state.account = () => ({ queued_count: 3, failed_count: 3, retryable_count: 2, queue_version: 1 })
  await render()
  const reads = [state.historyReads, state.accountReads]
  const input = historySearch(container)
  assert.equal(input.closest('LABEL').textContent, 'Search history by title or prompt')
  assert.equal(input.value, '')
  assert.notEqual(button('Clear history search').getAttribute('disabled'), null)
  assert.equal(input.emit('keydown', { key: 'Enter' }).defaultPrevented, true)
  assert.ok(!input.emit('keydown', { key: 'Enter', isComposing: true }).defaultPrevented)
  await searchCopies(container, 'independent')
  await searchHistory(container, '  oON  ')
  assert.equal(historyResults(container), 'Matching jobs · 3 / 5')
  assert.deepEqual(container.findAll('ARTICLE').map(row => row.findAll('P')[0].textContent),
    ['Blue Moon', 'A mOOn over [雪]', 'Moon rise'])
  assert.equal(button('All (3)').getAttribute('aria-pressed'), 'true')
  await click('Failed (2)')
  assert.equal(historyResults(container), 'Matching jobs · 2 / 5')
  assert.deepEqual(container.findAll('ARTICLE').map(row => row.findAll('STRONG')[0].textContent),
    ['Revision 5', 'Revision 3'])
  assert.equal(button('Completed (1)').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Cancel all my queued jobs').getAttribute('disabled'), null)
  assert.equal(button('Retry all my failed jobs').getAttribute('disabled'), null)
  await click('Clear history search')
  assert.equal(input.ownerDocument.activeElement, input)
  assert.equal(input.value, '')
  assert.equal(copySearch(container).value, 'independent')
  assert.equal(button('Failed (3)').getAttribute('aria-pressed'), 'true')
  assert.equal(historyResults(container), 'Matching jobs · 3 / 5')
  await click('All (5)')
  for (const [term, count] of [
    ['雨', 1], ['[雪]', 1], ['銅', 1], ['orbit', 1], ['nLiT', 1], ['jazz', 1], ['ALTO', 1], ['person', 1],
    ['.*', 0], ['123', 0], ['[object Object]', 0], ['moonlit 銅', 0], ['   ', 5],
  ]) {
    await searchHistory(container, term)
    assert.equal(container.findAll('ARTICLE').length, count, term)
  }
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history search matches a final sigma and expanded uppercase letters in literal substrings', async t => {
  const rows = [
    { ...job('title', 'failed', 2), params: { direction: { title: 'Straße · ΦΩΣ' } } },
    { ...job('prompt', 'cancelled', 1), params: { prompt: 'STRAẞE · ήχος της πόλης' } },
  ]
  const { render, container, click, state } = setup(t, rows, { noPreview: true })
  await render()
  for (const term of ['Σ', 'σ', 'ς', 'STRASSE', 'rasse', 'Straße', 'Straẞe']) {
    await searchHistory(container, term)
    assert.equal(historyResults(container), 'Matching jobs · 2 / 2', term)
  }
  await click('Failed (1)')
  await searchHistory(container, 'ωσ')
  assert.equal(historyResults(container), 'Matching jobs · 1 / 2')
  assert.equal(container.findAll('ARTICLE')[0].findAll('P')[0].textContent, 'Straße · ΦΩΣ')
  await searchHistory(container, 'Σ ΤΗΣ')
  assert.equal(container.findAll('ARTICLE').length, 0)
  await click('Cancelled (1)')
  assert.equal(container.findAll('ARTICLE')[0].findAll('P')[0].textContent, 'STRAẞE · ήχος της πόλης')
  assert.deepEqual(state.posts, [])
})

test('history JSON download uses refreshed fields while a same-status copy is pending', async t => {
  const { clipboard, writes, texts } = historyClipboard(t)
  const downloads = historyDownloads(t)
  const initial = { ...job('same', 'failed'), params: { title: 'Before', provider: 'mock', route_model: 'one' } }
  const { render, state, container, click, button } = setup(t, [initial], { noPreview: true })
  const feedback = () => downloadFeedback(button, 'Download JSON').textContent
  await render()
  clipboard.pending = Promise.withResolvers()
  await click('Copy JSON')
  assert.equal(writes[0][0].title, 'Before')
  await checkHistoryDownload(click, downloads, texts, 'JSON')
  assert.equal(feedback(), 'JSON download started · 1')
  state.rows = [{ ...initial, params: { title: 'After', provider: 'example', route_model: 'two' } }]
  await act(async () => globalThis.document.emit('visibilitychange'))
  assert.doesNotMatch(container.textContent, /JSON copied|Copying…/)
  assert.equal(button('Copy JSON').getAttribute('disabled'), null)
  assert.equal(feedback(), '')
  await click('Download JSON')
  const expected = [{ title: 'After', status: 'failed', provider: 'example', model: 'two', created_at: initial.created_at }]
  const bytes = new Uint8Array(await downloads.files[1].arrayBuffer())
  assert.deepEqual(bytes, new TextEncoder().encode(JSON.stringify(expected, null, 2)))
  await act(async () => clipboard.pending.resolve())
  assert.doesNotMatch(container.textContent, /JSON copied|Could not copy JSON/)
  assert.equal(feedback(), 'JSON download started · 1')
  assert.equal(downloads.links.length, 2)
  assert.equal(texts.length, 1)
  assert.equal(writes.length, 1)
})

test('history JSON, history search and history sorting preserve empty and zero-match messages in all languages', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { writes } = historyClipboard(t)
  const { render, state, click, container, language, button } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 2, queue_version: 1 })
  await render()
  await searchHistory(container, 'Echo')
  await click('Failed (0)')
  await click('Oldest first')
  const sorts = {
    en: ['Sort history', 'Newest first', 'Oldest first', 'Title A–Z'],
    zh: ['历史排序', '最新优先', '最早优先', '标题 A–Z'],
    'zh-TW': ['歷史排序', '最新優先', '最早優先', '標題 A–Z'],
  }
  const actions = {
    en: ['Copy JSON', 'Nothing to copy. Clipboard unchanged.', 'JSON copied · 1'],
    zh: ['复制 JSON', '没有可复制的记录，剪贴板未更改。', '已复制 JSON · 1'],
    'zh-TW': ['複製 JSON', '沒有可複製的紀錄，剪貼簿未變更。', '已複製 JSON · 1'],
  }
  async function assertNoCopy(lang) {
    const count = writes.length
    await click(actions[lang][0])
    assert.ok(container.textContent.includes(actions[lang][1]))
    assert.equal(writes.length, count)
  }
  const languages = [
    ['en', 'Search history by title or prompt', 'Clear history search', 'Matching jobs', 'Failed',
      'No saved generations for this song yet.', 'No jobs match your search.', 'No matching jobs have this status.'],
    ['zh', '按标题或提示词搜索历史', '清空历史搜索', '匹配任务', '失败',
      '这首歌还没有保存的生成任务。', '没有匹配搜索词的任务。', '此状态下没有匹配的任务。'],
    ['zh-TW', '依標題或提示詞搜尋歷史', '清除歷史搜尋', '符合的任務', '失敗',
      '這首歌還沒有保存的生成任務。', '沒有符合搜尋詞的任務。', '此狀態下沒有符合的任務。'],
  ]
  for (const [lang, label, clear, count, , empty] of languages) {
    await language(lang)
    assertHistorySort(container, 1, sorts[lang])
    assert.equal(historySearch(container).closest('LABEL').textContent, label)
    assert.equal(historySearch(container).value, 'Echo')
    assert.equal(historyResults(container), count + ' · 0 / 0 · ' + empty)
    await assertNoCopy(lang)
    assert.equal(button(clear).getAttribute('disabled'), null)
  }
  state.rows = [{ ...job('other', 'queued'), params: { direction: { title: 'Echo' } } }, job('older', 'failed', 1)]
  await act(async () => t.mock.timers.tick(2000))
  for (const [lang, , clear, count, failed, , noHits, wrongStatus] of languages) {
    await language(lang)
    await click(sorts[lang][3])
    assertHistorySort(container, 2, sorts[lang])
    assert.equal(button(failed + ' (0)').getAttribute('aria-pressed'), 'true')
    assert.ok(historyResults(container).startsWith(count + ' · 0 / 2 · ' + wrongStatus))
    await assertNoCopy(lang)
    await searchHistory(container, 'missing')
    await click(sorts[lang][2])
    assert.equal(historyResults(container), count + ' · 0 / 2 · ' + noHits)
    await assertNoCopy(lang)
    await click(clear)
    assertHistorySort(container, 1, sorts[lang])
    assert.equal(button(failed + ' (1)').getAttribute('aria-pressed'), 'true')
    assert.equal(historyResults(container), count + ' · 1 / 2')
    await click(actions[lang][0])
    assert.ok(container.textContent.includes(actions[lang][2]))
    assert.equal(container.textContent.includes(actions[lang][1]), false)
    await searchHistory(container, 'Echo')
    assert.equal(container.textContent.includes(actions[lang][2]), false)
  }
  assert.deepEqual(writes.map(items => items.map(item => item.status)), [['failed'], ['failed'], ['failed']])
  assert.deepEqual(state.posts, [])
})

test('history search and history sorting keep the latest choices through superseded and failed polls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const old = { ...job('old', 'queued', 1), params: { title: 'Morning' } }
  const { render, state, container, click, button } = setup(t, [old], { noPreview: true })
  await render()
  await searchHistory(container, 'morning')
  await click('Queued (1)')
  const delayed = Promise.withResolvers()
  let oldSignal
  state.history = signal => { oldSignal = signal; return delayed.promise }
  await act(async () => t.mock.timers.tick(2000))
  await searchHistory(container, 'night')
  await click('Title A–Z')
  assert.equal(oldSignal.aborted, false)
  state.history = undefined
  state.rows = [
    { ...job('new', 'queued', 3), params: { title: 'Zenith', prompt: 'Midnight' }, created_at: '2026-12-31T22:00:00Z' },
    { ...job('second', 'queued', 2), params: { direction: { title: 'Night sky' } }, created_at: '2026-12-31T21:00:00Z' },
    old,
  ]
  await act(async () => globalThis.document.emit('visibilitychange'))
  assert.equal(oldSignal.aborted, true)
  assert.equal(historyResults(container), 'Matching jobs · 2 / 3')
  assert.deepEqual(historyRevisions(container), [2, 3])
  await act(async () => delayed.resolve([old]))
  assert.deepEqual(historyRevisions(container), [2, 3])
  state.historyError = true
  await act(async () => t.mock.timers.tick(2000))
  assert.ok(button('Retry history'))
  assert.equal(historySearch(container).value, 'night')
  assertHistorySort(container, 2)
  assert.equal(historyResults(container), 'Matching jobs · 2 / 3')
  assert.equal(button('Queued (2)').getAttribute('aria-pressed'), 'true')
  assert.match(container.findAll('ARTICLE')[1].textContent, /Midnight/)
  state.historyError = false
  await click('Oldest first')
  await click('Clear history search')
  await click('Retry history')
  assert.equal(historyResults(container), 'Matching jobs · 3 / 3')
  assert.deepEqual(historyRevisions(container), [1, 2, 3])
  assert.deepEqual(state.posts, [])
})

test('history provider and model filters, history JSON, history search and history sorting follow no-key simulated submissions and live progress', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { clipboard, writes } = historyClipboard(t)
  const { render, state, container, click, button } = setup(t, [], { tree: true })
  state.nodes = []
  const row = { ...job('new', 'queued'), mock_reason: 'missing_key',
    params: { direction: { title: 'Dawn' }, route_model: 'Demo' } }
  state.respond = () => { state.rows = [row]; return row }
  await render()
  await searchHistory(container, 'night')
  const input = historySearch(container)
  assert.ok(input.closest('FORM'))
  assert.equal(button('Copy JSON').getAttribute('type'), 'button')
  await click('Copy JSON')
  assert.deepEqual(writes, [])
  assert.equal(input.emit('keydown', { key: 'Enter' }).defaultPrevented, true)
  assert.equal(button('Clear history search').getAttribute('type'), 'button')
  await click('Queued (0)')
  await click('Title A–Z')
  assertHistorySort(container, 2)
  assert.deepEqual(state.posts, [])
  await click('Generate preview')
  assert.match(container.textContent, /Simulated provider · No provider key is configured/)
  assert.equal(container.findAll('ARTICLE').length, 0)
  assert.equal(button('All (0)').getAttribute('aria-pressed'), 'false')
  const stream = state.streams.at(-1)
  assert.equal(stream.path, '/api/jobs/new/events')
  await searchHistory(container, 'DAW')
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (1)', 'mock (1)'])
  await chooseHistory(container, 'Provider', 'mock')
  await chooseHistory(container, 'Model', 'Demo')
  assert.equal(historyResults(container), 'Matching jobs · 1 / 1')
  clipboard.pending = Promise.withResolvers()
  await click('Copy JSON')
  assert.equal(writes[0][0].status, 'queued')
  assert.equal(writes[0][0].provider, 'mock')
  assert.equal(writes[0][0].model, 'Demo')
  const pending = Promise.withResolvers()
  state.history = () => pending.promise
  await act(async () => stream.send({ job_id: 'new', status: 'running', attempts: 1 }))
  assert.equal(button('Queued (0)').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (0)', 'mock (0)'])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (0)', 'Demo (0)'])
  assert.equal(container.findAll('ARTICLE').length, 0)
  await click('Generating (1)')
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (1)', 'Demo (1)'])
  await click('Oldest first')
  await act(async () => clipboard.pending.resolve())
  assert.doesNotMatch(container.textContent, /JSON copied/)
  await click('Copy JSON')
  assert.equal(writes[1][0].status, 'running')
  assert.equal(writes[1][0].title, 'Dawn')
  await searchHistory(container, 'night')
  await act(async () => pending.resolve([{ ...row, status: 'running', attempts: 1 }]))
  assert.equal(historySearch(container).value, 'night')
  assert.equal(button('Generating (0)').getAttribute('aria-pressed'), 'true')
  await click('Clear history search')
  assert.equal(button('Generating (1)').getAttribute('aria-pressed'), 'true')
  assert.equal(stream.signal.aborted, false)
  const reads = state.treeReads
  await searchHistory(container, 'night')
  state.history = undefined
  state.rows = [{ ...row, status: 'succeeded', attempts: 1, version_number: 2, version_id: 'child',
    queue_position: null, estimated_wait_seconds: null, queue_version: 2, cost_credits: 5 }]
  await act(async () => stream.send({ job_id: 'new', status: 'succeeded', attempts: 1 }))
  assert.match(container.textContent, /V2 saved · 5 credits charged/)
  assert.equal(state.treeReads, reads + 1)
  assert.equal(historySearch(container).value, 'night')
  assert.equal(container.findAll('ARTICLE').length, 0)
  await click('Clear history search')
  assert.equal(button('Generating (0)').getAttribute('aria-pressed'), 'true')
  await click('Completed (1)')
  assertHistorySort(container, 1)
  assert.equal(container.findAll('ARTICLE').length, 1)
  await click('Copy JSON')
  assert.equal(writes[2][0].status, 'succeeded')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, provider_profile: 'balanced' }]])
})

test('history provider and model filters, history search and history sorting reset on reopening the same preview across accounts and ignore a late detail', async t => {
  const options = { accountId: 'a' }
  const initial = { ...job('current', 'failed'), mock: false,
    params: { direction: { title: 'Before' }, provider: 'OldProvider', route_model: 'OldModel' } }
  const { render, state, container, button, click } = setup(t, [initial], options)
  await render()
  await chooseHistory(container, 'Model', 'OldModel')
  await chooseHistory(container, 'Provider', 'OldProvider')
  await searchHistory(container, 'before')
  await click('Failed (1)')
  await click('Title A–Z')
  const pending = Promise.withResolvers()
  let oldSignal
  options.accountId = 'b'
  state.detail = (_, signal) => { oldSignal = signal; return pending.promise }
  await render()
  assert.match(container.textContent, /Loading preview/)
  assert.doesNotMatch(container.textContent, /Before|Matching jobs|OldProvider|OldModel/)
  options.accountId = 'a'
  state.rows = [{ ...job('current', 'cancelled'), params: { direction: { title: 'After' } } }]
  state.detail = () => job('current', 'cancelled')
  await render()
  assert.equal(oldSignal.aborted, true)
  assert.equal(historySearch(container).value, '')
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (1)', 'mock (1)'])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (1)'])
  assert.notEqual(button('Clear history filters').getAttribute('disabled'), null)
  assert.equal(button('All (1)').getAttribute('aria-pressed'), 'true')
  assertHistorySort(container, 0)
  await searchHistory(container, 'aft')
  await click('Cancelled (1)')
  await click('Oldest first')
  const reads = state.historyReads
  await act(async () => pending.resolve(initial))
  assert.equal(state.historyReads, reads)
  assertHistorySort(container, 1)
  assert.equal(historySearch(container).value, 'aft')
  assert.equal(historyResults(container), 'Matching jobs · 1 / 1')
  assert.equal(button('Cancelled (1)').getAttribute('aria-pressed'), 'true')
  const article = container.findAll('ARTICLE')[0]
  assert.equal(article.findAll('P')[0].textContent, 'After')
  assert.match(article.findAll('PRE')[0].textContent, /After/)
  assert.doesNotMatch(container.textContent, /Before|OldProvider|OldModel/)
  assert.deepEqual(state.posts, [])
})

test('history filters count all five statuses for this song and only change the visible rows', async t => {
  const rows = [
    job('newest', 'failed', 6), job('waiting', 'queued', 5), job('active', 'running', 4),
    job('done', 'succeeded', 3), job('stopped', 'cancelled', 2), job('oldest', 'failed', 1),
  ]
  const { render, state, container, button, click } = setup(t, rows, { noPreview: true })
  state.account = () => ({ paused: true, queued_count: 9, failed_count: 7, retryable_count: 4, queue_version: 1 })
  await render()
  const reads = [state.historyReads, state.accountReads]
  const revisions = () => container.findAll('ARTICLE').map(row => row.findAll('STRONG')[0].textContent)
  const all = rows.map(row => 'Revision ' + row.revision)
  assert.deepEqual(revisions(), all)
  assert.equal(button('All (6)').getAttribute('aria-pressed'), 'true')
  const filters = [
    ['Queued (1)', ['Revision 5']], ['Generating (1)', ['Revision 4']], ['Completed (1)', ['Revision 3']],
    ['Failed (2)', ['Revision 6', 'Revision 1']], ['Cancelled (1)', ['Revision 2']], ['All (6)', all],
  ]
  for (const [label, expected] of filters) {
    await click(label)
    assert.deepEqual(revisions(), expected)
    for (const [name] of filters) assert.equal(button(name).getAttribute('aria-pressed'), String(name === label))
    if (label === 'Queued (1)') assert.match(container.findAll('ARTICLE')[0].textContent, /Queued · Paused/)
    assert.equal(button('Cancel all my queued jobs').getAttribute('disabled'), null)
    assert.equal(button('Retry all my failed jobs').getAttribute('disabled'), null)
  }
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
  assert.deepEqual(state.streams, [])
})

test('history filters distinguish an empty song from no matches and keep the choice across languages', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, button, click, language } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 3, queue_version: 1 })
  await render()
  assert.equal(button('All (0)').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /No saved generations for this song yet/)
  await click('Failed (0)')
  assert.doesNotMatch(container.textContent, /No jobs match/)
  state.rows = [job('mine', 'queued')]
  await act(async () => t.mock.timers.tick(2000))
  assert.doesNotMatch(container.textContent, /No saved generations/)
  for (const [lang, legend, labels, message] of [
    ['en', 'Filter this song’s jobs by status', ['All', 'Queued', 'Generating', 'Completed', 'Failed', 'Cancelled'],
      'No jobs match this status.'],
    ['zh', '按状态筛选这首歌的任务', ['全部', '排队中', '生成中', '已完成', '失败', '已取消'], '没有符合此状态的任务。'],
    ['zh-TW', '依狀態篩選這首歌的任務', ['全部', '排隊中', '生成中', '已完成', '失敗', '已取消'], '沒有符合此狀態的任務。'],
  ]) {
    await language(lang)
    const group = container.findAll('LEGEND').find(el => el.textContent === legend).closest('FIELDSET')
    assert.deepEqual(group.findAll('BUTTON').map(el => el.textContent),
      labels.map((label, index) => label + (index < 2 ? ' (1)' : ' (0)')))
    assert.equal(button(labels[4] + ' (0)').getAttribute('aria-pressed'), 'true')
    assert.equal(container.findAll('ARTICLE').length, 0)
    assert.ok(container.findAll('P').some(p => p.getAttribute('role') === 'status' && p.textContent.includes(message)))
  }
  await click('全部 (1)')
  assert.equal(container.findAll('ARTICLE').length, 1)
  assert.doesNotMatch(container.textContent, /沒有符合此狀態的任務/)
  assert.deepEqual(state.posts, [])
})

test('history filters follow live preview progress and keep polling jobs hidden by the filter', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click, button } = setup(t, [job('current', 'queued'), job('older', 'running', 1)])
  await render()
  const stream = state.streams.at(-1)
  const reads = state.historyReads
  await click('Queued (1)')
  assert.equal(state.historyReads, reads)
  // The status change triggers a refresh. Hold it open to isolate the live update.
  const refresh = Promise.withResolvers()
  state.history = () => refresh.promise
  await act(async () => stream.send({ job_id: 'current', status: 'running', attempts: 1 }))
  assert.equal(button('Queued (0)').getAttribute('aria-pressed'), 'true')
  assert.equal(container.findAll('ARTICLE').length, 0)
  await click('Generating (2)')
  assert.equal(container.findAll('ARTICLE').length, 2)
  await click('Failed (0)')
  state.history = undefined
  await act(async () => refresh.resolve([job('current', 'running'), job('older', 'running', 1)]))
  state.rows = [job('current', 'running'), job('older', 'failed', 1)]
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(button('Failed (1)').getAttribute('aria-pressed'), 'true')
  assert.equal(container.findAll('ARTICLE').length, 1)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Revision 1/)
  assert.equal(button('Retry generation · Revision 1').getAttribute('disabled'), null)
  assert.equal(stream.signal.aborted, false)
  assert.deepEqual(state.posts, [])
})

test('history filters reject a late running frame for an already requeued attempt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const retry = { ...job('retry', 'queued', 1), attempts: 1, error_code: 'provider_timeout' }
  const { render, container, button, click, state } = setup(t, [retry], { noPreview: true })
  await render()
  const delayed = Promise.withResolvers()
  state.history = () => delayed.promise
  await act(async () => t.mock.timers.tick(2000))
  await click('Generating (0)')
  await act(async () => delayed.resolve([job('retry', 'running', 1)]))
  assert.equal(container.findAll('ARTICLE').length, 0)
  assert.equal(button('Generating (0)').getAttribute('aria-pressed'), 'true')
  assert.ok(button('Queued (1)'))
  state.history = undefined
  state.rows = [{ ...job('retry', 'running', 1), attempts: 2, queue_version: 2 }]
  await click('Retry history')
  assert.equal(button('Generating (1)').getAttribute('aria-pressed'), 'true')
  assert.ok(button('Queued (0)'))
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  assert.deepEqual(state.posts, [])
})

test('history filters do not count a partial response as an empty or complete song', async t => {
  const { render, container, click, button } = mount(t)
  let status = 206
  let rows = []
  const methods = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    methods.push(options.method ?? 'GET')
    if (path === historyPath) return Response.json(rows, { status })
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === copiesPath) return Response.json([])
    assert.equal(path, queuePath)
    return Response.json({ queued_count: 0, queue_version: 1 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: assert.fail })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  assert.doesNotMatch(container.textContent, /All \(0\)|No saved generations/)
  status = 200
  rows = [job('mine', 'failed'), job('other', 'cancelled', 1)]
  await click('Retry history')
  await click('Failed (1)')
  status = 206
  rows = rows.slice(1)
  await click('Refresh queue')
  assert.match(container.textContent, /Generation history could not be loaded/)
  assert.ok(button('All (2)'))
  assert.equal(button('Failed (1)').getAttribute('aria-pressed'), 'true')
  assert.match(container.findAll('ARTICLE')[0].textContent, /Failed/)
  status = 200
  rows = []
  await click('Retry history')
  assert.ok(button('All (0)'))
  assert.match(container.textContent, /No saved generations/)
  assert.doesNotMatch(container.textContent, /No jobs match|Generation history could not be loaded/)
  assert.ok(methods.every(method => method === 'GET'))
})

test('history filters handle repeated clicks and rapid changes without refetching or mutating jobs', async t => {
  const { render, container, button, state } = setup(t, [job('only', 'failed')], { noPreview: true })
  await render()
  const reads = [state.historyReads, state.accountReads]
  await act(async () => {
    for (const label of ['Failed (1)', 'Failed (1)', 'All (1)', 'Queued (0)', 'Queued (0)']) {
      button(label).emit('click')
    }
  })
  assert.equal(button('Queued (0)').getAttribute('aria-pressed'), 'true')
  assert.equal(container.findAll('ARTICLE').length, 0)
  assert.match(container.textContent, /No jobs match this status/)
  await act(async () => {
    button('All (1)').emit('click')
    button('All (1)').emit('click')
  })
  assert.equal(button('All (1)').getAttribute('aria-pressed'), 'true')
  assert.equal(container.findAll('ARTICLE').length, 1)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Failed/)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('history provider and model, history filters, history search and history sorting discard previous account state on switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const options = { accountId: 'account-a', noPreview: true }
  const rows = [{ ...job('first', 'failed', 9), mock: false,
    params: { title: 'Previous', provider: 'OldProvider', model: 'OldModel' } }, job('active', 'running', 8)]
  const { render, state, container, click, button } = setup(t, rows, options)
  await render()
  await searchHistory(container, 'previous')
  await click('Failed (1)')
  await chooseHistory(container, 'Provider', 'OldProvider')
  await chooseHistory(container, 'Model', 'OldModel')
  await click('Oldest first')
  const stale = Promise.withResolvers()
  let oldSignal
  state.history = signal => { oldSignal = signal; return stale.promise }
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(oldSignal.aborted, false)
  const pending = Promise.withResolvers()
  options.accountId = 'account-b'
  state.history = () => pending.promise
  await render()
  assert.equal(oldSignal.aborted, true)
  assert.match(container.textContent, /Loading generation history/)
  assert.doesNotMatch(container.textContent, /Revision 9|Failed \(1\)|All \(0\)|No jobs match/)
  assert.doesNotMatch(container.textContent, /Previous|Matching jobs|OldProvider|OldModel/)
  await act(async () => pending.resolve([
    { ...job('first', 'cancelled', 3), params: { title: 'Current Z' } },
    { ...job('second', 'cancelled', 2), params: { title: 'Current A' } },
  ]))
  assert.equal(historySearch(container).value, '')
  assertHistorySort(container, 0)
  assert.deepEqual(historyRevisions(container), [3, 2])
  assert.equal(historyResults(container), 'Matching jobs · 2 / 2')
  assert.deepEqual(historyOptions(container, 'Provider'), ['All providers (2)', 'mock (2)'])
  assert.deepEqual(historyOptions(container, 'Model'), ['All models (2)'])
  assert.notEqual(button('Clear history filters').getAttribute('disabled'), null)
  await searchHistory(container, 'current')
  await click('Title A–Z')
  await act(async () => stale.resolve(rows))
  assertHistorySort(container, 2)
  assert.equal(historySearch(container).value, 'current')
  assert.equal(historyResults(container), 'Matching jobs · 2 / 2')
  assert.equal(button('All (2)').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Failed (0)').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(historyRevisions(container), [2, 3])
  assert.doesNotMatch(container.textContent, /Revision 9|Previous|OldProvider|OldModel/)
  assert.deepEqual(state.posts, [])
})

test('pause an empty account, submit while paused and resume in all three languages', async t => {
  const { render, container, click, button, state, language } = setup(t, [], { noPreview: true })
  let snapshot = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 0 }
  state.account = () => snapshot
  await render()
  assert.match(container.textContent, /My queue is active/)
  const queueControls = container.findAll('SELECT').filter(el => el.closest('SECTION')?.getAttribute('class') !== 'generation-history')
  assert.equal(queueControls.length, 1) // Only the language selector before pausing.
  assert.equal(button('Pause my queue').getAttribute('role'), 'switch')
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  state.respond = () => (snapshot = { ...snapshot, paused: true, queue_version: 1 })
  await click('Pause my queue')
  assert.match(container.textContent, /New jobs will wait. Running jobs will continue/)
  state.respond = () => {
    snapshot = { ...snapshot, queued_count: 1, queue_version: 2 }
    state.rows = [{ ...job('new', 'queued'), estimated_wait_seconds: null, queue_version: 2 }]
    return state.rows[0]
  }
  await click('Generate preview')
  const stream = state.streams.at(-1)
  assert.equal(stream.path, '/api/jobs/new/events')
  for (const [lang, name, resume, status, position] of [
    ['en', 'Queue pause', 'Resume my queue', 'Queued · Paused', 'Queue position 3'],
    ['zh', '暂停队列', '恢复我的队列', '排队中 · 已暂停', '排队位置 3'],
    ['zh-Hant', '暫停佇列', '恢復我的佇列', '排隊中 · 已暫停', '排隊位置 3'],
  ]) {
    await language(lang)
    assert.equal(button(name).textContent, resume)
    assert.equal(button(name).getAttribute('aria-checked'), 'true')
    for (const text of [status, position]) assert.equal(container.textContent.split(text).length, 3)
    assert.doesNotMatch(container.textContent, /Estimated wait|预计等待|預計等待/)
  }
  state.respond = () => {
    state.rows = [{ ...state.rows[0], queue_version: 3, estimated_wait_seconds: 4 }]
    return (snapshot = { ...snapshot, paused: false, queue_version: 3 })
  }
  await click('恢復我的佇列')
  assert.match(container.textContent, /排隊位置 3 · 預計等待 4 秒/)
  assert.equal(button('暫停我的佇列').getAttribute('aria-checked'), 'false')
  assert.deepEqual(state.posts, [[pausePath, { paused: true, queue_version: 0 }],
    [base, { draft_id: 'draft', revision: 2, provider_profile: 'balanced' }], [pausePath, { paused: false, queue_version: 2 }]])
  assert.equal(stream.signal.aborted, false)
  assert.equal(state.streams.at(-1), stream)
})

test('pause interrupts a stale poll, serializes clicks and leaves running preview progress connected', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, container, state, button, language } = setup(t, [job('current', 'running'), job('other', 'queued')])
  const before = { paused: false, queued_count: 1, failed_count: 1, retryable_count: 1, queue_version: 1 }
  state.account = () => before
  await render()
  const stream = state.streams.at(-1)
  const poll = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  let signal
  state.account = s => { signal = s; return poll.promise }
  await act(async () => t.mock.timers.tick(2000))
  const reads = state.historyReads
  state.respond = () => receipt.promise
  await act(async () => {
    const toggle = button('Pause my queue')
    toggle.emit('click')
    toggle.emit('click')
  })
  assert.equal(signal.aborted, true)
  for (const label of ['Updating queue…', 'Move up', 'Retry all my failed jobs', 'Cancel all my queued jobs']) {
    assert.notEqual(button(label).getAttribute('disabled'), null)
  }
  await language('zh')
  assert.notEqual(button('正在更新队列…').getAttribute('disabled'), null)
  await language('zh-Hant')
  assert.notEqual(button('正在更新佇列…').getAttribute('disabled'), null)
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(state.historyReads, reads)
  const after = { ...before, paused: true, queue_version: 2 }
  state.account = () => after
  state.rows = state.rows.map(row => ({ ...row, queue_version: 2, estimated_wait_seconds: null }))
  await act(async () => receipt.resolve(after))
  await act(async () => poll.resolve(before))
  assert.equal(button('恢復我的佇列').getAttribute('aria-checked'), 'true')
  assert.match(container.findAll('ARTICLE')[0].textContent, /生成中/)
  assert.match(container.textContent, /排隊中 · 已暫停/)
  assert.equal(state.streams.at(-1), stream)
  assert.equal(stream.signal.aborted, false)
  assert.deepEqual(state.posts, [[pausePath, { paused: true, queue_version: 1 }]])
})

test('a running preview finishes over SSE while a pause receipt is pending', async t => {
  const { render, state, container, click, button } = setup(t, [job('current', 'running')])
  let snapshot = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 1 }
  state.account = () => snapshot
  await render()
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  const stream = state.streams.at(-1)
  const reads = state.historyReads
  await click('Pause my queue')
  state.rows = [{ ...job('current', 'succeeded'), cost_credits: 5, version_number: 8, queue_version: 2 }]
  await act(async () => stream.send({ job_id: 'current', status: 'succeeded', attempts: 1 }))
  assert.deepEqual(state.versions, [8])
  assert.match(container.textContent, /V8 saved · 5 credits charged/)
  assert.equal(state.historyReads, reads)
  assert.notEqual(button('Updating queue…').getAttribute('disabled'), null)
  snapshot = { ...snapshot, paused: true, queue_version: 2 }
  await act(async () => pending.resolve(snapshot))
  assert.deepEqual(state.versions, [8])
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  assert.match(container.textContent, /V8 saved/)
  assert.equal(state.posts.length, 1)
})

test('an older reread cannot undo a confirmed pause or regress a history priority version', async t => {
  const { render, state, container, button, click } = setup(t, [job('other', 'queued')], { noPreview: true })
  const before = { paused: false, queued_count: 1, failed_count: 0, retryable_count: 0, queue_version: 1 }
  state.account = () => before
  await render()
  state.respond = () => ({ ...before, paused: true, queue_version: 2 })
  await click('Pause my queue')
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(container.textContent, /Estimated wait/)
  assert.match(container.textContent, /Queue position 3/)
  state.account = () => ({ ...before, paused: true, queue_version: 3 })
  state.respond = () => {
    state.rows = [{ ...state.rows[0], queue_position: 1, queue_version: 3, estimated_wait_seconds: null }]
    return state.rows[0]
  }
  await click('Move to top')
  assert.deepEqual(state.posts[1], [base + '/other/priority', { action: 'top', queue_version: 2 }])
  assert.match(container.textContent, /Queue position 1/)
})

test('paused batch retries follow the receipt, allow priority changes and resume at the latest version', async t => {
  const source = job('current', 'failed')
  const { render, click, state, container } = setup(t, [source])
  let snapshot = { paused: true, queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 }
  state.account = () => snapshot
  await render()
  state.respond = () => {
    snapshot = { ...snapshot, queued_count: 1, retryable_count: 0, queue_version: 2 }
    state.rows = [{ ...job('replacement', 'queued'), estimated_wait_seconds: null, queue_version: 2 },
      { ...source, queue_version: 2 }]
    return { retried_count: 1, skipped_count: 0, failed_count: 0, queue_version: 2,
      retries: { current: 'replacement' } }
  }
  await click('Retry all my failed jobs')
  const stream = state.streams.at(-1)
  assert.equal(stream.path, '/api/jobs/replacement/events')
  assert.match(container.textContent, /Queued · Paused/)
  state.respond = () => {
    snapshot = { ...snapshot, queue_version: 3 }
    state.rows = state.rows.map(row => ({ ...row, queue_version: 3 }))
    return (state.rows[0] = { ...state.rows[0], queue_position: 1 })
  }
  await click('Move to top')
  assert.match(container.textContent, /Queue position 1/)
  assert.doesNotMatch(container.textContent, /Estimated wait/)
  state.respond = () => {
    state.rows = [{ ...state.rows[0], queue_version: 4, estimated_wait_seconds: 1 }, { ...source, queue_version: 4 }]
    return (snapshot = { ...snapshot, paused: false, queue_version: 4 })
  }
  await click('Resume my queue')
  assert.match(container.textContent, /Queue position 1 · Estimated wait 1 s/)
  assert.deepEqual(state.posts, [[retryFailedPath, { queue_version: 1 }],
    [base + '/replacement/priority', { action: 'top', queue_version: 2 }],
    [pausePath, { paused: false, queue_version: 3 }]])
  assert.equal(stream.signal.aborted, false)
  assert.deepEqual(state.versions, [])
})

test('pause conflicts reload both views through the workspace API without resending', async t => {
  const { render, container, button, click } = mount(t)
  const posts = []
  let queue = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 4 }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json(posts.length ? [job('new', 'queued')] : [])
    if (path === queuePath) return Response.json(queue)
    assert.equal(path, pausePath)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['content-type'], 'application/json')
    posts.push(JSON.parse(options.body))
    queue = { ...queue, paused: true, queued_count: 1, queue_version: 5 }
    return Response.json({ error: { code: 'generation_queue_conflict' } }, { status: 409 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: () => {} })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  await click('Pause my queue')
  assert.deepEqual(posts, [{ paused: true, queue_version: 4 }])
  assert.match(container.textContent, /The queue changed/)
  assert.equal(container.findAll('ARTICLE').length, 1)
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(container.textContent, /Could not confirm the change|Estimated wait/)
})

test('pause hides legacy controls and reconciles invalid or lost receipts without claiming success', async t => {
  const { render, click, container, button, state, language } = setup(t, [], { noPreview: true })
  await render()
  assert.doesNotMatch(container.textContent, /Pause my queue|Resume my queue/)
  state.account = () => ({ paused: 'yes', queued_count: 0, queue_version: 5 })
  await click('Refresh queue')
  assert.match(container.textContent, /Could not load your queue/)
  assert.doesNotMatch(container.textContent, /Pause my queue|Resume my queue/)
  const before = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 5 }
  state.account = () => before
  await click('Refresh queue')
  state.respond = () => ({ ...before, paused: true, queued_count: 1, queue_version: 6 })
  await click('Pause my queue')
  assert.match(container.textContent, /Could not confirm the change/)
  assert.equal(button('Pause my queue').getAttribute('aria-checked'), 'false')
  await language('zh')
  assert.match(container.textContent, /无法确认更改/)
  await language('zh-Hant')
  assert.match(container.textContent, /無法確認變更/)
  state.respond = () => {
    state.account = () => ({ ...before, paused: true, queue_version: 6 })
    throw new TypeError('lost acknowledgement')
  }
  await click('暫停我的佇列')
  assert.match(container.textContent, /無法確認變更/)
  assert.equal(button('恢復我的佇列').getAttribute('aria-checked'), 'true')
  assert.deepEqual(state.posts, Array(2).fill([pausePath, { paused: true, queue_version: 5 }]))
})

test('pause receipt keeps a confirmed rank and current priority version when history reload fails', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'queued')])
  let snapshot = { paused: false, queued_count: 1, failed_count: 0, retryable_count: 0, queue_version: 1 }
  state.account = () => snapshot
  await render()
  state.respond = () => {
    state.historyError = true
    return (snapshot = { ...snapshot, paused: true, queue_version: 2 })
  }
  await click('Pause my queue')
  assert.match(container.textContent, /Queue position 3/)
  assert.doesNotMatch(container.textContent, /Estimated wait/)
  state.respond = () => {
    state.historyError = false
    snapshot = { ...snapshot, queue_version: 3 }
    return (state.rows[0] = { ...state.rows[0], queue_version: 3, queue_position: 1, estimated_wait_seconds: null })
  }
  await click('Move to top')
  assert.deepEqual(state.posts[1], [base + '/current/priority', { action: 'top', queue_version: 2 }])
})

test('a pause receipt cannot advance an older job into a newer cancellation snapshot', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'queued')])
  let snapshot = { paused: false, queued_count: 1, failed_count: 0, retryable_count: 0, queue_version: 5 }
  state.account = () => snapshot
  await render()
  state.respond = () => {
    state.historyError = true
    return (snapshot = { ...snapshot, paused: true, queue_version: 6 })
  }
  await click('Pause my queue')
  state.respond = () => {
    snapshot = { ...snapshot, queued_count: 0, queue_version: 7 }
    return { cancelled_count: 1, refunded_credits: 5, queue_version: 7 }
  }
  await click('Cancel all my queued jobs')
  assert.match(container.textContent, /Cancelled 1 · Refunded 5 credits/)
  assert.match(container.textContent, /Queued · Paused/)
  assert.doesNotMatch(container.textContent, /Generate again/)
  assert.equal(state.streams.at(-1).signal.aborted, false)
  assert.deepEqual(state.posts, [[pausePath, { paused: true, queue_version: 5 }], [cancelAllPath, { queue_version: 6 }]])
})

test('confirmed pause survives repeated manual refreshes with an older queue response', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  const before = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 1 }
  state.account = () => before
  await render()
  state.respond = () => ({ ...before, paused: true, queue_version: 2 })
  await click('Pause my queue')
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  state.account = () => before
  await click('Refresh queue')
  await click('Refresh queue')
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  assert.match(container.textContent, /New jobs will wait\. Running jobs will continue/)
  assert.doesNotMatch(container.textContent, /Estimated wait/)
})

test('a confirmed pause remains visible through a failed reread and yields to a newer resume version', async t => {
  const { render, state, click, button } = setup(t, [], { noPreview: true })
  const before = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 1 }
  state.account = () => before
  await render()
  state.respond = () => ({ ...before, paused: true, queue_version: 2 })
  await click('Pause my queue')
  state.account = () => { throw new TypeError('synthetic queue read failure') }
  await click('Refresh queue')
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  state.respond = () => ({ ...before, paused: false, queue_version: 3 })
  state.account = () => ({ ...before, paused: false, queue_version: 3 })
  await click('Resume my queue')
  assert.equal(button('Pause my queue').getAttribute('aria-checked'), 'false')
})

function chooseResume(container, choice) {
  return act(async () => {
    const select = container.findAll('SELECT')[1]
    select.value = choice
    select.emit('change')
  })
}

function enterLocalTime(container, time) {
  return act(async () => {
    const input = container.findAll('INPUT').find(node => node.type === 'datetime-local')
    assert.ok(input, 'Missing resume time field')
    input.value = time
    input.emit('input')
  })
}

const clockStart = Date.parse('2030-01-01T00:00:00Z')
const emptyQueue = { queued_count: 0, failed_count: 0, retryable_count: 0,
  paused: false, resume_at: null, queue_version: 10 }

// Advance timers and monotonic time together. User changes to the system
// clock affect only Date.now(), independently of either source.
function queueClock(t) {
  let elapsed = 0
  let skew = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(Date, 'now', () => clockStart + elapsed + skew)
  t.mock.method(performance, 'now', () => elapsed)
  function tick(ms) {
    elapsed += ms
    t.mock.timers.tick(ms)
  }
  return {
    jump(ms) { skew += ms },
    tick,
    advance: ms => act(async () => tick(ms)),
  }
}

function overview(container) {
  return container.findAll('SECTION').find(el => el.getAttribute('class') === 'generation-queue-overview')
}

function queueWorkspace(t, respond) {
  const view = mount(t)
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    return respond(path, options)
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: assert.fail })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  return { ...view, render: () => view.render(h(Workspace)) }
}

test('queue deadline includes 75 seconds spent streaming the account body after the HTTP Date', async t => {
  const { advance } = queueClock(t)
  const timed = { ...emptyQueue, paused: true, resume_at: '2030-01-01T00:02:00Z' }
  const reads = []
  let stream
  const { render, container } = queueWorkspace(t, (path, options) => {
    assert.equal(path, queuePath)
    assert.equal(options.method ?? 'GET', 'GET')
    reads.push(performance.now())
    if (reads.length > 1) return Response.json({ ...emptyQueue, queue_version: 11 })
    const body = new ReadableStream({ start(controller) { stream = controller } })
    return new Response(body, { headers: { Date: new Date(clockStart).toUTCString() } })
  })
  await render()
  await advance(75_000)
  await act(async () => {
    stream.enqueue(new TextEncoder().encode(JSON.stringify(timed)))
    stream.close()
  })
  const timer = overview(container).findAll().find(el => el.getAttribute('role') === 'timer')
  const label = timer.textContent
  await advance(44_999)
  assert.deepEqual(reads, [0])
  await advance(1)
  const atDeadline = overview(container).textContent
  await advance(75_000)
  assert.deepEqual({ label, reads }, { label: 'Less than 1 minute left', reads: [0, 120_000] })
  assert.match(atDeadline, /My queue is active/)
})

test('queue deadline still refreshes the account when song history hangs for 600 seconds', async t => {
  const { advance } = queueClock(t)
  const { render, state, container } = setup(t, [], { noPreview: true })
  const timed = { ...emptyQueue, paused: true, resume_at: '2030-01-01T00:02:00Z' }
  state.account = () => timed
  await render()
  const pending = Promise.withResolvers()
  const reads = []
  const historyReads = []
  let historySignal
  state.history = signal => {
    historyReads.push(performance.now())
    historySignal = signal
    return pending.promise
  }
  state.account = () => {
    reads.push(performance.now())
    return reads.length === 1 ? timed : { ...emptyQueue, queue_version: 11 }
  }
  await advance(120_000)
  await advance(2000)
  await advance(598_000)
  assert.deepEqual(reads, [120_000, 122_000])
  assert.deepEqual(historyReads, [120_000], 'worker checks share a single pending history read')
  assert.equal(historySignal.aborted, true)
  assert.match(container.textContent, /Retry history/)
  assert.match(overview(container).textContent, /My queue is active/)
  await act(async () => pending.resolve([{ ...job('late', 'queued'), queue_version: 99 }]))
  assert.equal(container.findAll('ARTICLE').length, 0)
  assert.deepEqual(state.posts, [])
})

test('queue deadline rechecks an empty account if later history raises the version floor', async t => {
  const { advance } = queueClock(t)
  const { render, state, container, button } = setup(t, [], { noPreview: true })
  state.account = () => ({ ...emptyQueue, paused: true, resume_at: '2030-01-01T00:02:00Z' })
  await render()
  const pending = Promise.withResolvers()
  state.history = () => pending.promise
  state.account = () => ({ ...emptyQueue, queue_version: 11 })
  await advance(120_000)
  assert.match(overview(container).textContent, /My queue is active/)
  // Another tab paused again before the pending history query took its snapshot.
  state.rows = [{ ...job('older', 'failed'), queue_version: 12 }]
  state.history = undefined
  state.account = () => ({ ...emptyQueue, queue_version: 12, paused: true })
  await act(async () => pending.resolve(state.rows))
  assert.match(overview(container).textContent, /Last confirmed/)
  assert.notEqual(button('Queue pause').getAttribute('disabled'), null)
  await advance(2000)
  assert.match(overview(container).textContent, /My queue is paused/)
  assert.doesNotMatch(overview(container).textContent, /Last confirmed/)
  assert.equal(button('Queue pause').getAttribute('disabled'), null)
  const reads = state.accountReads
  await advance(60_000)
  assert.equal(state.accountReads, reads)
  assert.deepEqual(state.posts, [])
})

function queuePauseWorkspace(t) {
  let snapshot = emptyQueue
  const posts = []
  const view = queueWorkspace(t, (path, options) => {
    if (path === pausePath) {
      posts.push(JSON.parse(options.body))
      snapshot = { ...snapshot, ...posts.at(-1), queue_version: 11 }
    } else assert.equal(path, queuePath)
    const date = new Date(clockStart + performance.now()).toUTCString()
    return Response.json(snapshot, { headers: { Date: date } })
  })
  return { ...view, posts }
}

test('queue clock schedules one hour from server time after a two-hour device clock jump', async t => {
  const { jump, advance } = queueClock(t)
  const { render, container, click, posts } = queuePauseWorkspace(t)
  await render()
  jump(7_200_000)
  await chooseResume(container, 'hour')
  await advance(15_000)
  await click('Pause my queue')
  assert.deepEqual(posts, [{ paused: true, resume_at: '2030-01-01T01:00:15.000Z', queue_version: 10 }])
  assert.match(overview(container).textContent, /60 min 00 s left/)
})

test('queue overview loads after an initial history timeout and recovers on retry', async t => {
  const { advance } = queueClock(t)
  const { render, state, container, click } = setup(t, [], { noPreview: true })
  const pending = Promise.withResolvers()
  state.history = () => pending.promise
  state.account = () => emptyQueue
  await render()
  await advance(10_000)
  assert.equal(state.accountReads, 1)
  assert.match(overview(container).textContent, /My queue is active/)
  assert.match(container.textContent, /Retry history/)
  state.history = undefined
  await click('Retry history')
  assert.doesNotMatch(container.textContent, /Retry history/)
  await act(async () => pending.resolve([{ ...job('late', 'queued'), queue_version: 12 }]))
  assert.equal(container.findAll('ARTICLE').length, 0)
  assert.deepEqual(state.posts, [])
})

test('queue clock validates local dates against the server after backward and forward jumps', async t => {
  const { jump } = queueClock(t)
  jump(7_200_000)
  const { render, container, click, posts } = queuePauseWorkspace(t)
  function localMinute(utc) {
    const offset = new Date(utc).getTimezoneOffset() * 60_000
    return new Date(utc - offset).toISOString().slice(0, 16)
  }
  await render()
  jump(-14_400_000)
  await chooseResume(container, 'custom')
  await enterLocalTime(container, localMinute(clockStart - 60_000))
  await click('Pause my queue')
  assert.match(container.textContent, /Choose a future date and time/)
  assert.deepEqual(posts, [])
  jump(14_400_000)
  await enterLocalTime(container, localMinute(clockStart + 60_000))
  await click('Pause my queue')
  assert.deepEqual(posts, [{ paused: true, resume_at: '2030-01-01T00:01:00.000Z', queue_version: 10 }])
})

test('queue overview shows account totals across songs, empty and manually paused states without a timer', async t => {
  const { advance } = queueClock(t)
  const { render, container, state, click, language } = setup(t, [], { noPreview: true })
  state.account = () => emptyQueue
  await render()
  assert.equal(overview(container).getAttribute('aria-label'), 'My queue')
  assert.match(overview(container).textContent, /No queued jobs across your songs.*My queue is active/)
  assert.equal(overview(container).findAll('TIME').length, 0)
  state.account = () => ({ ...emptyQueue, paused: true, queued_count: 4, queue_version: 11 })
  await click('Refresh queue')
  for (const [lang, summary] of [
    ['en', /4 queued.*My queue is paused/],
    ['zh', /4 个任务排队中.*已暂停调度/],
    ['zh-Hant', /4 個任務排隊中.*已暫停排程/],
  ]) {
    await language(lang)
    assert.match(overview(container).textContent, summary)
    assert.equal(overview(container).findAll('TIME').length, 0)
    assert.ok(!overview(container).findAll().some(el => el.getAttribute('role') === 'timer'))
  }
  state.account = () => ({ ...emptyQueue, paused: true, queue_version: 12 })
  await advance(2000)
  assert.match(overview(container).textContent, /沒有排隊中的任務.*已暫停排程/)
  const reads = state.accountReads
  await advance(120_000)
  assert.equal(state.accountReads, reads)
  assert.deepEqual(state.posts, [])
})

test('queue overview restores a legacy active switch after a failed refresh without adding a timer', async t => {
  queueClock(t)
  const { render, state, container, click, button } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 0, failed_count: 0, retryable_count: 0, paused: false, queue_version: 5 })
  await render()
  state.account = () => { throw new TypeError('synthetic read failure') }
  await click('Refresh queue')
  assert.match(overview(container).textContent, /Last confirmed.*No queued jobs.*My queue is active/)
  assert.match(container.textContent, /Could not load your queue/)
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  assert.equal(overview(container).findAll('TIME').length, 0)
  assert.deepEqual(state.posts, [])
})

test('queue overview counts down locally through clock jumps, retains failed reads and waits for a worker', async t => {
  const { jump, advance } = queueClock(t)
  const { render, state, container, language, button } = setup(t, [], { noPreview: true })
  const timed = { ...emptyQueue, paused: true, resume_at: '2030-01-01T00:02:05Z' }
  state.account = () => timed
  await render()
  const reads = state.accountReads
  assert.match(overview(container).textContent, /2 min 05 s left/)
  jump(86_400_000)
  await advance(60_000)
  assert.match(overview(container).textContent, /1 min 05 s left/)
  jump(-172_800_000)
  await advance(5000)
  assert.match(overview(container).textContent, /1 min 00 s left/)
  await advance(1)
  for (const [lang, soon] of [['en', /Less than 1 minute left/], ['zh', /剩余不足 1 分钟/], ['zh-Hant', /剩餘不足 1 分鐘/]]) {
    await language(lang)
    assert.match(overview(container).textContent, soon)
    assert.equal(overview(container).findAll('TIME')[0].textContent,
      new Date(timed.resume_at).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'long' }))
  }
  await advance(59_998)
  assert.equal(state.accountReads, reads)
  state.account = () => { throw new TypeError('synthetic read failure') }
  await advance(1)
  assert.equal(state.accountReads, reads + 1)
  for (const [lang, last, due, error] of [
    ['zh-Hant', /上次確認/, /等待伺服器確認/, /無法讀取我的佇列/],
    ['zh', /上次确认/, /等待服务端确认/, /无法读取我的队列/],
    ['en', /Last confirmed/, /Waiting for the server/, /Could not load your queue/],
  ]) {
    await language(lang)
    assert.match(overview(container).textContent, last)
    assert.match(overview(container).textContent, due)
    assert.match(container.textContent, error)
    assert.equal(overview(container).findAll('TIME').length, 1)
  }
  state.account = () => timed
  await advance(2000)
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(container.textContent, /Could not load your queue|Last confirmed/)
  assert.match(overview(container).textContent, /Waiting for the server/)
  state.account = () => ({ ...emptyQueue, queue_version: 11 })
  await advance(2000)
  assert.match(overview(container).textContent, /My queue is active/)
  assert.equal(overview(container).findAll('TIME').length, 0)
  const after = state.accountReads
  await advance(60_000)
  assert.equal(state.accountReads, after)
  assert.deepEqual(state.posts, [])
})

test('queue deadline crossed before React commits still refreshes an empty queue exactly once', async t => {
  const { tick, advance } = queueClock(t)
  const { render, state, container } = setup(t, [], { noPreview: true })
  const pending = Promise.withResolvers()
  const timed = { ...emptyQueue, paused: true, resume_at: '2030-01-01T00:00:00.100Z' }
  state.account = () => pending.promise
  await render()
  const reads = state.accountReads
  state.account = () => timed
  await act(async () => {
    pending.resolve(timed)
    // Drain the read before React commits its result, then stall rendering.
    await new Promise(resolve => setImmediate(resolve))
    tick(150)
  })
  assert.equal(state.accountReads, reads + 1)
  assert.match(overview(container).textContent, /Waiting for the server/)
  await advance(1999)
  assert.equal(state.accountReads, reads + 1)
  state.account = () => ({ ...emptyQueue, queue_version: 11 })
  await advance(1)
  assert.equal(state.accountReads, reads + 2)
  assert.match(overview(container).textContent, /My queue is active/)
  assert.deepEqual(state.posts, [])
})

test('queue deadline supersedes an in-flight poll and rejects stale history, versions and pause state', async t => {
  const { advance } = queueClock(t)
  const row = { ...job('other', 'queued'), queue_version: 10, estimated_wait_seconds: null }
  const { render, state, container, button } = setup(t, [row], { noPreview: true })
  const timed = { ...emptyQueue, queued_count: 3, paused: true, resume_at: '2030-01-01T00:00:02.500Z' }
  state.account = () => timed
  await render()
  const delayed = Promise.withResolvers()
  let first
  state.account = signal => { first = signal; return delayed.promise }
  await advance(2000)
  const reads = state.accountReads
  state.rows = [{ ...row, queue_version: 9, queue_position: 1 }]
  state.account = () => ({ ...emptyQueue, queue_version: 9 })
  await advance(500)
  assert.ok(first.aborted)
  assert.equal(state.accountReads, reads + 1)
  assert.match(overview(container).textContent, /3 queued.*My queue is paused.*Waiting for the server/)
  assert.match(container.textContent, /Queue position 3/)
  assert.doesNotMatch(container.textContent, /Queue position 1|Cancel all my queued jobs/)
  state.rows = [{ ...row, queue_version: 12, queue_position: 2, estimated_wait_seconds: 3 }]
  state.account = () => ({ ...emptyQueue, queue_version: 12, queued_count: 2 })
  await advance(2000)
  await act(async () => delayed.resolve({ ...timed, queue_version: 13 }))
  state.rows = [row]
  state.account = () => timed
  await advance(2000)
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  assert.match(overview(container).textContent, /2 queued.*My queue is active/)
  assert.match(container.textContent, /Queue position 2 · Estimated wait 3 s/)
  assert.doesNotMatch(container.textContent, /Queue position 3|Scheduled to resume/)
  assert.deepEqual(state.posts, [])
})

test('queue overview uses only accepted HTTP dates and replaces a different tab’s timer on visibility', async t => {
  const { jump, advance } = queueClock(t)
  jump(3_600_000)
  const { render, container } = mount(t)
  let snapshot = { ...emptyQueue, paused: true, resume_at: '2030-01-01T00:01:30Z' }
  let serverTime = clockStart
  const reads = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    reads.push([path, options.method ?? 'GET'])
    if (path === historyPath) return Response.json([])
    assert.equal(path, queuePath)
    assert.equal(Object.hasOwn(options, 'onServerTime'), false)
    return Response.json(snapshot, { headers: { Date: new Date(serverTime).toUTCString() } })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: assert.fail })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  const revisit = () => act(async () => globalThis.document.emit('visibilitychange'))
  await render(h(Workspace))
  assert.match(overview(container).textContent, /1 min 30 s left/)
  snapshot = { ...snapshot, queue_version: 9 }
  serverTime += 86_400_000
  await revisit()
  assert.match(overview(container).textContent, /1 min 30 s left/)
  snapshot = { ...snapshot, queue_version: 10, queued_count: 12 }
  await revisit()
  assert.match(overview(container).textContent, /No queued jobs.*1 min 30 s left/)
  serverTime = clockStart + 30_000
  snapshot = { ...snapshot, queue_version: 11, queued_count: 0, resume_at: '2030-01-01T00:03:30Z' }
  await revisit()
  assert.match(overview(container).textContent, /3 min 00 s left/)
  const before = reads.length
  await advance(90_000)
  assert.equal(reads.length, before, 'old deadline did not trigger another GET')
  assert.match(overview(container).textContent, /1 min 30 s left/)
  snapshot = { ...snapshot, queue_version: 12, resume_at: null }
  await revisit()
  const after = reads.length
  await advance(90_000)
  assert.equal(reads.length, after)
  assert.equal(overview(container).findAll('TIME').length, 0)
  assert.ok(reads.every(([path, method]) => [queuePath, historyPath].includes(path) && method === 'GET'))
})

test('a one-hour pause retains rank and hides ETA until a worker reports a newer resume', async t => {
  const now = Date.parse('2030-01-01T00:00:00Z')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  t.mock.method(performance, 'now', () => Date.now() - now)
  const { render, container, click, button, state, language } = setup(t, [job('current', 'queued')])
  const before = { paused: false, resume_at: null, queued_count: 1, failed_count: 0, retryable_count: 0, queue_version: 1 }
  const timed = { ...before, paused: true, resume_at: '2030-01-01T01:00:00Z', queue_version: 2 }
  state.account = () => before
  await render()
  assert.match(container.textContent, /ManuallyIn 1 hourChoose date and time/)
  await chooseResume(container, 'hour')
  state.respond = () => {
    state.rows[0] = { ...state.rows[0], queue_version: 2, estimated_wait_seconds: null }
    state.account = () => timed
    return timed
  }
  await click('Pause my queue')
  assert.deepEqual(state.posts, [[pausePath, { paused: true, resume_at: '2030-01-01T01:00:00.000Z', queue_version: 1 }]])
  for (const [lang, label, position, eta] of [
    ['en', 'Scheduled to resume at', 'Queue position 3', 'Estimated wait'],
    ['zh', '计划恢复时间', '排队位置 3', '预计等待'],
    ['zh-Hant', '預定恢復時間', '排隊位置 3', '預計等待'],
  ]) {
    await language(lang)
    assert.ok(container.textContent.includes(label))
    assert.ok(container.textContent.includes(position))
    assert.ok(!container.textContent.includes(eta))
    assert.equal(overview(container).findAll('TIME')[0].textContent,
      new Date(timed.resume_at).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'long' }))
  }
  await language('en')
  await act(async () => t.mock.timers.tick(3_600_000))
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(container.textContent, /Estimated wait/)
  state.rows[0] = { ...state.rows[0], queue_version: 3, estimated_wait_seconds: 5 }
  state.account = () => ({ ...before, queue_version: 3 })
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  assert.match(container.textContent, /Queue position 3 · Estimated wait 5 s/)
  assert.equal(overview(container).findAll('TIME').length, 0)
  assert.equal(state.posts.length, 1)
})

test('custom local times can replace or clear a timer without resuming or accepting a stale receipt', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2030, 0, 1, 17).getTime() })
  const { render, container, click, state, language, button } = setup(t, [], { noPreview: true })
  let snapshot = { paused: false, resume_at: null, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 8 }
  state.account = () => snapshot
  await render()
  await chooseResume(container, 'custom')
  await enterLocalTime(container, '2030-01-01T16:30')
  await click('Pause my queue')
  assert.match(container.textContent, /Choose a future date and time/)
  await language('zh')
  assert.match(container.textContent, /请按本地时区选择未来/)
  await language('zh-Hant')
  assert.match(container.textContent, /請依本機時區選擇未來/)
  assert.deepEqual(state.posts, [])
  await language('en')
  await enterLocalTime(container, '2030-01-01T21:30')
  const first = new Date(2030, 0, 1, 21, 30).toISOString()
  state.respond = () => (snapshot = { ...snapshot, paused: true, resume_at: first, queue_version: 9 })
  await click('Pause my queue')
  assert.deepEqual(state.posts[0], [pausePath, { paused: true, resume_at: first, queue_version: 8 }])
  assert.doesNotMatch(container.textContent, /Choose a future/)
  const old = snapshot
  await chooseResume(container, 'custom')
  await enterLocalTime(container, '2030-01-01T22:15')
  const second = new Date(2030, 0, 1, 22, 15).toISOString()
  state.respond = () => ({ ...old, queue_version: 10 })
  await click('Set resume time')
  assert.match(container.textContent, /Could not confirm the change/)
  assert.equal(state.posts.length, 2)
  state.respond = () => (snapshot = { ...snapshot, resume_at: second, queue_version: 10 })
  await click('Set resume time')
  assert.deepEqual(state.posts[2], [pausePath, { paused: true, resume_at: second, queue_version: 9 }])
  assert.doesNotMatch(container.textContent, /Could not confirm/)
  const time = overview(container).findAll('TIME')[0].textContent
  for (const stale of [old, { ...old, queue_version: 10 }, { ...snapshot, resume_at: null }]) {
    state.account = () => stale
    await click('Refresh queue')
    assert.equal(overview(container).findAll('TIME')[0].textContent, time)
  }
  await chooseResume(container, 'manual')
  state.respond = () => (snapshot = { ...snapshot, resume_at: null, queue_version: 11 })
  await click('Remove timer and stay paused')
  assert.deepEqual(state.posts[3], [pausePath, { paused: true, queue_version: 10 }])
  assert.equal(overview(container).findAll('TIME').length, 0)
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'true')
  state.account = () => snapshot
  state.respond = () => (snapshot = { ...snapshot, paused: false, queue_version: 12 })
  await click('Resume my queue')
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  assert.deepEqual(state.posts[4], [pausePath, { paused: false, queue_version: 11 }])
})

test('an empty timed queue rereads on expiry, survives a read failure and ignores older pauses after resume', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2030-01-01T00:00:00Z') })
  t.mock.method(performance, 'now', () => Date.now() - clockStart)
  const { render, container, state, button, click } = setup(t, [], { noPreview: true })
  const timed = { paused: true, resume_at: '2030-01-01T00:01:00Z', queued_count: 0,
    failed_count: 0, retryable_count: 0, queue_version: 11 }
  state.account = () => timed
  await render()
  const reads = state.accountReads
  state.account = () => { throw new TypeError('synthetic failure') }
  await act(async () => t.mock.timers.tick(59_999))
  assert.equal(state.accountReads, reads)
  await act(async () => t.mock.timers.tick(1))
  assert.equal(state.accountReads, reads + 1)
  assert.match(container.textContent, /Scheduled to resume/)
  state.account = () => ({ ...timed, paused: false, resume_at: null, queue_version: 12 })
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  for (const stale of [timed, { ...timed, queue_version: 12 }]) {
    state.account = () => stale
    await click('Refresh queue')
    assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
    assert.equal(overview(container).findAll('TIME').length, 0)
  }
  assert.deepEqual(state.posts, [])
})

test('a confirmed manual resume survives a failed read and stale timer without exposing stale batch counts', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  const timed = { paused: true, resume_at: '2030-01-01T00:01:00Z', queued_count: 2,
    failed_count: 1, retryable_count: 1, queue_version: 7 }
  state.account = () => timed
  await render()
  state.respond = () => ({ ...timed, paused: false, resume_at: null, queue_version: 8 })
  state.account = () => { throw new TypeError('synthetic read failure') }
  await click('Resume my queue')
  assert.equal(button('Pause my queue').getAttribute('aria-checked'), 'false')
  assert.match(container.textContent, /Could not load your queue/)
  assert.doesNotMatch(container.textContent, /Scheduled to resume|Cancel all my queued jobs|Retry all my failed jobs/)
  state.account = () => timed
  await click('Refresh queue')
  assert.equal(button('Pause my queue').getAttribute('aria-checked'), 'false')
  assert.doesNotMatch(container.textContent, /Cancel all my queued jobs|Retry all my failed jobs/)
  state.account = () => ({ ...timed, paused: false, resume_at: null, queue_version: 8 })
  await click('Refresh queue')
  assert.match(container.textContent, /Cancel all my queued jobs/)
  assert.doesNotMatch(container.textContent, /Could not load your queue/)
  assert.equal(overview(container).findAll('TIME').length, 0)
  state.respond = state.account = () => ({ ...timed, resume_at: null, queue_version: 9 })
  await click('Pause my queue')
  assert.equal(button('Resume my queue').getAttribute('aria-checked'), 'true')
  assert.deepEqual(state.posts, [[pausePath, { paused: false, queue_version: 7 }],
    [pausePath, { paused: true, queue_version: 8 }]])
})

test('newer history rejects a stale account resume until a matching snapshot confirms the switch', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2030-01-01T00:00:00Z') })
  const row = { ...job('other', 'queued'), queue_version: 10, estimated_wait_seconds: null }
  const { render, state, click, button, container } = setup(t, [row], { noPreview: true })
  const timed = { paused: true, resume_at: '2030-01-01T01:00:00Z', queued_count: 1,
    failed_count: 0, retryable_count: 0, queue_version: 10 }
  state.account = () => timed
  await render()
  const deadline = overview(container).findAll('TIME')[0].textContent
  const delayed = Promise.withResolvers()
  state.rows = [{ ...row, queue_position: 2, queue_version: 12 }]
  state.account = () => delayed.promise
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Queue position 2/)
  assert.notEqual(button('Resume my queue').getAttribute('disabled'), null)
  assert.doesNotMatch(container.textContent, /Could not load your queue|Cancel all my queued jobs/)
  await act(async () => delayed.resolve({ ...timed, paused: false, resume_at: null, queue_version: 11 }))
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'true')
  assert.equal(overview(container).findAll('TIME')[0].textContent, deadline)
  assert.match(container.textContent, /Could not load your queue/)
  assert.notEqual(button('Resume my queue').getAttribute('disabled'), null)
  await act(async () => button('Resume my queue').emit('click'))
  assert.doesNotMatch(container.textContent, /Estimated wait|Cancel all my queued jobs/)
  assert.deepEqual(state.posts, [])

  const current = { ...timed, queue_version: 12, resume_at: '2030-01-01T02:00:00Z' }
  state.account = () => current
  await act(async () => t.mock.timers.tick(2000))
  assert.notEqual(overview(container).findAll('TIME')[0].textContent, deadline)
  state.respond = () => {
    state.rows = [{ ...row, queue_position: 2, estimated_wait_seconds: 3, queue_version: 13 }]
    state.account = () => ({ ...current, paused: false, resume_at: null, queue_version: 13 })
    return state.account()
  }
  await click('Resume my queue')
  assert.deepEqual(state.posts, [[pausePath, { paused: false, queue_version: 12 }]])
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  assert.match(container.textContent, /Queue position 2 · Estimated wait 3 s/)
})

test('a stale first account read and immediate stale reads after a move recover without another POST', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const row = { ...job('other', 'queued'), queue_version: 12, estimated_wait_seconds: null }
  const { render, state, click, button, container } = setup(t, [row], { noPreview: true })
  const paused = { paused: true, resume_at: null, queued_count: 1,
    failed_count: 0, retryable_count: 0, queue_version: 12 }
  state.account = () => ({ ...paused, paused: false, queue_version: 11 })
  await render()
  assert.match(container.textContent, /Could not load your queue/)
  assert.doesNotMatch(container.textContent, /My queue is active|Pause my queue|Cancel all my queued jobs/)

  state.account = () => paused
  await click('Refresh queue')
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'true')
  const moved = { ...row, queue_position: 1, queue_version: 13 }
  state.respond = () => moved
  await click('Move to top')
  assert.match(container.textContent, /Queue position 1/)
  assert.notEqual(button('Resume my queue').getAttribute('disabled'), null)
  state.rows = [moved]
  state.account = () => ({ ...paused, queue_version: 13 })
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(button('Resume my queue').getAttribute('disabled'), null)
  assert.doesNotMatch(container.textContent, /Could not load your queue|Retry history|Queue position 3/)
  assert.deepEqual(state.posts, [[base + '/other/priority', { action: 'top', queue_version: 12 }]])
})

test('an aborted account read cannot revive a timer after manual resume and a new pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, container, state, click, button } = setup(t, [], { noPreview: true })
  const timed = { paused: true, resume_at: '2030-01-01T00:01:00Z', queued_count: 1,
    failed_count: 0, retryable_count: 0, queue_version: 8 }
  state.account = () => timed
  await render()
  const pending = Promise.withResolvers()
  let signal
  state.account = s => { signal = s; return pending.promise }
  await act(async () => t.mock.timers.tick(2000))
  const active = { ...timed, paused: false, resume_at: null, queue_version: 9 }
  state.respond = state.account = () => active
  await click('Resume my queue')
  assert.ok(signal.aborted)
  const manual = { ...active, paused: true, queue_version: 10 }
  state.respond = state.account = () => manual
  await click('Pause my queue')
  await act(async () => pending.resolve({ ...timed, queue_version: 11 }))
  state.account = () => active
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'true')
  assert.equal(overview(container).findAll('TIME').length, 0)
  assert.deepEqual(state.posts, [[pausePath, { paused: false, queue_version: 8 }],
    [pausePath, { paused: true, queue_version: 9 }]])
})

test('batch retry across songs uses one account snapshot and follows only the mapped failed preview', async t => {
  const failed = job('current', 'failed')
  const { render, state, language, container, button, click } = setup(t, [failed, job('old', 'queued', 1)], { dirty: true })
  state.account = () => ({ queued_count: 2, failed_count: 4, retryable_count: 3, queue_version: 17 })
  await render()
  assert.match(container.textContent, /4 failed · 3 to retry. Each new job reserves 5 credits/)
  assert.ok(button('Retry all my failed jobs'))
  await click('Failed (1)')
  await language('zh')
  assert.match(container.textContent, /4 个失败任务，其中 3 个待重试。每个新任务冻结 5 积分/)
  assert.ok(button('重试我的全部失败任务'))
  await language('zh-Hant')
  assert.match(container.textContent, /4 個失敗任務，其中 3 個待重試。每個新任務凍結 5 積分/)
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await act(async () => {
    const target = button('重試我的全部失敗任務')
    target.emit('click')
    target.emit('click')
  })
  assert.deepEqual(state.posts, [[retryFailedPath, { queue_version: 17 }]])
  for (const [lang, pendingLabel, cancel, retry] of [
    ['en', 'Retrying failed jobs…', 'Cancel all my queued jobs', 'Retry generation'],
    ['zh', '正在批量重试…', '取消我的全部排队任务', '重试生成'],
    ['zh-Hant', '正在批次重試…', '取消我的全部排隊任務', '重試生成'],
  ]) {
    await language(lang)
    for (const label of [pendingLabel, cancel, retry]) assert.notEqual(button(label).getAttribute('disabled'), null)
  }
  state.account = () => ({ queued_count: 4, failed_count: 4, retryable_count: 1, queue_version: 18 })
  state.rows = [job('same-revision', 'queued'), job('replacement', 'queued'), ...state.rows]
    .map(row => ({ ...row, queue_version: 18 }))
  await act(async () => pending.resolve({
    retried_count: 2, skipped_count: 1, failed_count: 1, queue_version: 18,
    retries: { current: 'replacement', another: 'elsewhere' },
  }))
  assert.deepEqual(state.streams.map(s => s.path), ['/api/jobs/replacement/events'])
  // A hidden replacement still confirms the receipt for the visible failed source.
  assert.equal(container.findAll('ARTICLE').length, 1)
  assert.equal(button('重試生成 · 修訂 2').getAttribute('disabled'), null)
  await click('全部 (4)')
  assert.match(container.findAll('ARTICLE')[2].textContent, /失敗/)
  assert.match(container.textContent, /已排隊 2 個，略過 1 個，排隊失敗 1 個。 請先核對可用積分/)
  await language('zh')
  assert.match(container.textContent, /已入队 2 个，跳过 1 个，入队失败 1 个。 请先核对可用积分/)
  await language('en')
  assert.match(container.textContent, /Queued 2 · Skipped 1 · Failed to queue 1\. Check your available credits/)
  assert.equal(state.posts.length, 1)
  assert.deepEqual(state.versions, [])
})

test('batch retry blocks unavailable history until a read-only recovery confirms empty history', async t => {
  const { render, state, click, button, container, language } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 5 })
  state.historyError = true
  await render()
  for (const [lang, label, hint] of [
    ['en', 'Retry all my failed jobs', /Retry history.*only reloads records/],
    ['zh', '重试我的全部失败任务', /重试读取历史.*只会重新读取记录/],
    ['zh-Hant', '重試我的全部失敗任務', /重試讀取歷史.*只會重新讀取紀錄/],
  ]) {
    await language(lang)
    assert.notEqual(button(label).getAttribute('disabled'), null)
    await act(async () => button(label).emit('click'))
    assert.match(container.textContent, hint)
  }
  state.historyError = false
  await click('重試讀取歷史')
  assert.deepEqual(state.posts, [])
  assert.equal(button('重試我的全部失敗任務').getAttribute('disabled'), null)
  state.respond = () => ({ retried_count: 1, skipped_count: 0, failed_count: 0,
    queue_version: 6, retries: { remote: 'remote-new' } })
  await click('重試我的全部失敗任務')
  assert.deepEqual(state.posts, [[retryFailedPath, { queue_version: 5 }]])
  assert.match(container.textContent, /已排隊 1 個/)
})

test('batch retry also blocks stale history after a later failed poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, button, click } = setup(t, [job('current', 'running'), job('old', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  state.historyError = true
  await act(async () => t.mock.timers.tick(2000))
  assert.notEqual(button('Retry all my failed jobs').getAttribute('disabled'), null)
  state.historyError = false
  await click('Retry history')
  assert.equal(button('Retry all my failed jobs').getAttribute('disabled'), null)
  assert.deepEqual(state.posts, [])
})

test('batch retry interrupts an in-flight poll until the receipt confirms an immediate success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, click } = setup(t, [job('current', 'running'), job('old', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  const stream = state.streams.at(-1)
  const poll = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  let signal
  state.history = s => { signal = s; return poll.promise }
  await act(async () => t.mock.timers.tick(2000))
  const beforePost = state.historyReads
  state.respond = () => receipt.promise
  await click('Retry all my failed jobs')
  assert.equal(signal.aborted, true)
  state.rows.unshift({ ...job('instant', 'succeeded'), queue_version: 3, version_number: 12 })
  state.history = undefined
  await act(async () => poll.resolve(structuredClone(state.rows)))
  await act(async () => t.mock.timers.tick(2000))
  const waitingReads = state.historyReads
  assert.deepEqual(state.versions, [])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 3 })
  await act(async () => receipt.resolve({ retried_count: 1, skipped_count: 0, failed_count: 0,
    queue_version: 2, retries: { old: 'instant' } }))
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [12])
  assert.equal(waitingReads, beforePost)
  assert.ok(state.historyReads >= beforePost + 2)
  assert.equal(stream.signal.aborted, false)
  assert.equal(state.streams.at(-1), stream)
  assert.equal(state.posts.length, 1)
})

test('batch retry rejects duplicate replacement IDs and recovers the right version on reread', async t => {
  const source = job('current', 'failed')
  const { render, state, click, container } = setup(t, [source])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  const valid = { ...job('next', 'succeeded'), queue_version: 3, version_number: 13, cost_credits: 5 }
  state.respond = () => {
    state.rows = [{ ...valid, revision: 9, version_number: 99 }, valid, source]
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 3 })
    return { retried_count: 1, skipped_count: 0, failed_count: 0, queue_version: 2, retries: { current: 'next' } }
  }
  await click('Retry all my failed jobs')
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Retry history/)
  assert.doesNotMatch(container.textContent, /V99 saved/)
  state.rows = [valid, source]
  await click('Retry history')
  assert.deepEqual(state.versions, [13])
  assert.match(container.textContent, /V13 saved/)
  assert.deepEqual(state.streams, [])
  assert.equal(state.posts.length, 1)
})

test('batch retry is available with no local history and hides fully superseded failures', async t => {
  const { render, state, container, click } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 0, failed_count: 2, retryable_count: 3, queue_version: 2 })
  await render()
  assert.match(container.textContent, /Could not load your queue/)
  assert.doesNotMatch(container.textContent, /Retry all my failed jobs/)
  state.account = () => ({ queued_count: 0, failed_count: 2, retryable_count: 1, queue_version: 3 })
  await click('Refresh queue')
  state.respond = () => {
    state.account = () => ({ queued_count: 1, failed_count: 2, retryable_count: 0, queue_version: 4 })
    return { retried_count: 1, skipped_count: 1, failed_count: 0, queue_version: 4, retries: { old: 'fresh' } }
  }
  await click('Retry all my failed jobs')
  assert.deepEqual(state.posts, [[retryFailedPath, { queue_version: 3 }]])
  assert.deepEqual(state.streams, [])
  assert.match(container.textContent, /Queued 1 · Skipped 1 · Failed to queue 0/)
  assert.match(container.textContent, /All failed previews already have a newer attempt/)
  assert.match(container.textContent, /No saved generations for this song yet/)
  assert.doesNotMatch(container.textContent, /Retry all my failed jobs|Check your available credits/)
})

test('batch retry preserves unrelated streams on invalid receipts, lost replies and insufficient credits', async t => {
  const { render, state, container, click } = setup(t, [job('current', 'running'), job('old', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 8 })
  await render()
  const stream = state.streams.at(-1)
  for (const reply of [() => ({ retried_count: 1, failed_count: 0, skipped_count: 0,
    queue_version: 8, retries: { old: 'wrong-version' } }), () => { throw new TypeError() }]) {
    state.respond = reply
    const reads = [state.historyReads, state.accountReads]
    await click('Retry all my failed jobs')
    assert.match(container.textContent, /Could not confirm retries/)
    assert.doesNotMatch(container.textContent, /Skipped|Failed to queue/)
    assert.ok(state.historyReads > reads[0] && state.accountReads > reads[1])
  }
  state.respond = () => ({ retried_count: 0, failed_count: 1, skipped_count: 0, queue_version: 8, retries: {} })
  await click('Retry all my failed jobs')
  assert.match(container.textContent, /Queued 0 · Skipped 0 · Failed to queue 1/)
  assert.doesNotMatch(container.textContent, /Could not confirm retries/)
  assert.equal(stream.signal.aborted, false)
  assert.equal(state.streams.at(-1), stream)
  assert.equal(state.posts.length, 3)
})

test('batch retry waits for confirmed history after a read failure without replaying the POST', async t => {
  const { render, state, container, click } = setup(t, [job('current', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  state.respond = () => {
    state.historyError = true
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 3 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 2, retries: { current: 'next' } }
  }
  await click('Retry all my failed jobs')
  assert.match(container.textContent, /Waiting for the new preview/)
  assert.match(container.textContent, /Queued 1 · Skipped 0 · Failed to queue 0/)
  assert.match(container.textContent, /Retry history/)
  assert.deepEqual(state.streams, [])
  state.historyError = false
  state.rows.unshift({ ...job('next', 'succeeded'), queue_version: 3, version_number: 7, cost_credits: 5 })
  await click('Retry history')
  assert.match(container.textContent, /V7 saved/)
  assert.doesNotMatch(container.textContent, /Waiting for the new preview/)
  assert.deepEqual(state.versions, [7])
  assert.equal(state.posts.length, 1)
})

test('batch retry updates the version tree for an immediate success without replacing an unrelated preview', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'running'), job('old', 'failed', 1)])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 3 })
  await render()
  const stream = state.streams.at(-1)
  state.respond = () => {
    state.rows.unshift({ ...job('fresh', 'succeeded', 1), queue_version: 5, version_number: 8 })
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 5 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 4, retries: { old: 'fresh' } }
  }
  await click('Retry all my failed jobs')
  await click('Refresh queue')
  assert.doesNotMatch(container.textContent, /Retry history/)
  assert.deepEqual(state.versions, [8])
  assert.equal(state.streams.at(-1), stream)
  assert.equal(stream.signal.aborted, false)
})

test('batch retry rejects an existing success even when its revision and refreshed queue version match', async t => {
  const unrelated = { ...job('unrelated', 'succeeded'), version_number: 9 }
  const { render, state, click, container } = setup(t, [job('current', 'failed'), unrelated])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  state.respond = () => {
    state.rows = state.rows.map(row => ({ ...row, queue_version: 2 }))
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 2 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 2,
      retries: { current: 'unrelated' } }
  }
  await click('Retry all my failed jobs')
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Could not confirm retries/)
  assert.doesNotMatch(container.textContent, /V9 saved|Waiting for the new preview|Queued 1 · Skipped/)
  assert.deepEqual(state.streams, [])
  assert.deepEqual(state.posts, [[retryFailedPath, { queue_version: 1 }]])
})

test('batch retry requires the open failed source in refreshed history before switching streams', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  state.respond = () => {
    state.rows = [{ ...job('next', 'queued'), queue_version: 2 }]
    state.account = () => ({ queued_count: 1, failed_count: 1, retryable_count: 0, queue_version: 2 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 2, retries: { current: 'next' } }
  }
  await click('Retry all my failed jobs')
  assert.deepEqual(state.streams, [])
  assert.match(container.textContent, /Retry history/)
  assert.doesNotMatch(container.textContent, /Queue position/)
  state.rows.push({ ...job('current', 'failed'), queue_version: 2 })
  await click('Retry history')
  assert.doesNotMatch(container.textContent, /Retry history|Waiting for the new preview/)
  assert.deepEqual(state.streams.map(stream => stream.path), ['/api/jobs/next/events'])
  assert.deepEqual(state.versions, [])
  assert.equal(state.posts.length, 1)
})

test('batch retry rejects a new success without a matching failed source in this song', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'running')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  const original = state.streams.at(-1)
  state.respond = () => {
    state.rows.unshift({ ...job('fresh', 'succeeded'), queue_version: 2, version_number: 10 })
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 2 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 2, retries: { missing: 'fresh' } }
  }
  await click('Retry all my failed jobs')
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Retry history/)
  assert.equal(state.streams.at(-1), original)
  assert.equal(original.signal.aborted, false)
  assert.equal(state.posts.length, 1)
})

test('batch retry waits for every known local pair before applying a mixed receipt', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'failed'), job('older', 'failed', 1)])
  state.account = () => ({ queued_count: 0, failed_count: 2, retryable_count: 2, queue_version: 1 })
  await render()
  state.respond = () => {
    state.rows = [
      { ...job('fresh', 'succeeded'), queue_version: 2, version_number: 11 },
      { ...job('current', 'failed'), queue_version: 2 },
    ]
    state.account = () => ({ queued_count: 1, failed_count: 2, retryable_count: 0, queue_version: 2 })
    return { retried_count: 2, failed_count: 0, skipped_count: 0, queue_version: 2,
      retries: { current: 'fresh', older: 'older-next' } }
  }
  await click('Retry all my failed jobs')
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Retry history/)
  assert.doesNotMatch(container.textContent, /V11 saved/)
  state.rows.push(
    { ...job('older-next', 'queued', 1), queue_version: 2 },
    { ...job('older', 'failed', 1), queue_version: 2 },
  )
  await click('Retry history')
  assert.deepEqual(state.versions, [11])
  assert.doesNotMatch(container.textContent, /Retry history/)
  assert.equal(state.posts.length, 1)
})

test('batch retry rejects a stale replacement row and pauses explicit replay until history catches up', async t => {
  const { render, state, click, button, container } = setup(t, [job('current', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 3 })
  await render()
  state.respond = () => {
    state.rows.unshift({ ...job('next', 'queued'), queue_version: 3 })
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 5 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 4, retries: { current: 'next' } }
  }
  await click('Retry all my failed jobs')
  assert.match(container.textContent, /Waiting for the new preview/)
  assert.doesNotMatch(container.textContent, /Queue position/)
  assert.notEqual(button('Retry generation').getAttribute('disabled'), null)
  assert.deepEqual(state.streams, [])
  state.rows[0] = { ...job('next', 'running'), queue_version: 5 }
  await click('Retry history')
  assert.doesNotMatch(container.textContent, /Waiting for the new preview/)
  assert.equal(state.streams.at(-1).path, '/api/jobs/next/events')
  assert.equal(state.posts.length, 1)
})

test('batch retry follows a failure observed by the account before the open stream', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'running')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 5 })
  await render()
  const original = state.streams.at(-1)
  state.respond = () => {
    state.rows = [job('replacement', 'queued'), job('current', 'failed')].map(row => ({ ...row, queue_version: 6 }))
    state.account = () => ({ queued_count: 1, failed_count: 1, retryable_count: 0, queue_version: 6 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 6,
      retries: { current: 'replacement' } }
  }
  await click('Retry all my failed jobs')
  assert.ok(original.signal.aborted)
  assert.equal(state.streams.at(-1).path, '/api/jobs/replacement/events')
  assert.doesNotMatch(container.textContent, /could not be loaded|Waiting for the new preview/)
  assert.equal(state.posts.length, 1)
})

test('batch retry on a stale version refreshes both views and never resends automatically', async t => {
  const { render, container, click } = mount(t)
  const posts = []
  let queue = { queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 4 }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json(posts.length ? [job('new-failure', 'failed')] : [])
    if (path === queuePath) return Response.json(queue)
    assert.equal(path, retryFailedPath)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['content-type'], 'application/json')
    posts.push(JSON.parse(options.body))
    queue = { ...queue, failed_count: 2, retryable_count: 2, queue_version: 5 }
    return Response.json({ error: { code: 'generation_queue_conflict' } }, { status: 409 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: () => {} })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  await click('Retry all my failed jobs')
  assert.deepEqual(posts, [{ queue_version: 4 }])
  assert.match(container.textContent, /The queue changed/)
  assert.match(container.textContent, /2 failed · 2 to retry/)
  assert.equal(container.findAll('ARTICLE').length, 1)
  assert.doesNotMatch(container.textContent, /Skipped|Failed to queue|Could not confirm retries/)
})

test('cancel all uses the account version once, reconciles the preview and localizes actual ledger totals', async t => {
  const current = job('current', 'queued')
  const running = job('other', 'running', 1)
  const { render, state, language, container, button } = setup(t, [current, running], { dirty: true })
  state.account = () => ({ queued_count: 3, queue_version: 17 })
  await render()
  assert.match(container.textContent, /Across all my songs · 3 queued. Running jobs will continue/)
  assert.ok(button('Cancel all my queued jobs'))
  await language('zh')
  assert.match(container.textContent, /我的所有歌曲共 3 个任务排队中/)
  assert.ok(button('取消我的全部排队任务'))
  await language('zh-Hant')
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  const stream = state.streams.at(-1)
  await act(async () => {
    const cancel = button('取消我的全部排隊任務')
    cancel.emit('click')
    cancel.emit('click')
  })
  assert.deepEqual(state.posts, [[cancelAllPath, { queue_version: 17 }]])
  assert.notEqual(button('正在批次取消…').getAttribute('disabled'), null)
  assert.notEqual(button('取消排隊').getAttribute('disabled'), null)
  assert.notEqual(button('下移').getAttribute('disabled'), null)
  state.rows = [{ ...job('current', 'cancelled'), queue_version: 18 }, running]
  state.account = () => ({ queued_count: 0, queue_version: 18 })
  await act(async () => pending.resolve({ cancelled_count: 3, refunded_credits: 16, queue_version: 18 }))
  assert.match(container.textContent, /已取消 3 個任務，已退回 16 積分/)
  assert.doesNotMatch(container.textContent, /全部排隊任務|排隊位置|正在批次取消/)
  assert.match(container.findAll('ARTICLE')[1].textContent, /生成中/)
  assert.ok(stream.signal.aborted)
  assert.deepEqual(state.versions, [])
  await language('zh')
  assert.match(container.textContent, /已取消 3 个任务，已退回 16 积分/)
  await language('en')
  assert.match(container.textContent, /Cancelled 3 · Refunded 16 credits/)
  assert.ok(button('Generate again'))
})

test('bulk cancellation leaves a failed preview ready for an explicit retry in all three languages', async t => {
  const { render, state, container, click, button, language } = setup(t, [
    job('current', 'failed'), job('other', 'queued', 1),
  ])
  await render()
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await click('Cancel all my queued jobs')
  assert.match(container.textContent, /Queue position/)
  for (const [lang, cancelling, retry] of [
    ['en', 'Cancelling queued jobs…', 'Retry generation'],
    ['zh', '正在批量取消…', '重试生成'],
    ['zh-Hant', '正在批次取消…', '重試生成'],
  ]) {
    await language(lang)
    assert.ok(button(cancelling))
    assert.doesNotMatch(container.textContent, /Retrying…|正在重试…|正在重試…/)
    const retries = container.findAll('BUTTON').filter(el => el.textContent === retry)
    assert.equal(retries.length, 2, 'Both preview and history should offer ' + retry)
    assert.ok(retries.every(el => el.getAttribute('disabled') !== null))
  }
  state.rows = [job('current', 'failed'), job('other', 'cancelled', 1)].map(row => ({ ...row, queue_version: 2 }))
  await act(async () => pending.resolve({ cancelled_count: 1, refunded_credits: 5, queue_version: 2 }))
  assert.deepEqual(state.posts, [[cancelAllPath, { queue_version: 1 }]])
  const retry = Promise.withResolvers()
  state.respond = () => retry.promise
  await click('重試生成')
  assert.ok(button('正在重試…'))
  assert.deepEqual(state.posts[1], [base, { draft_id: 'draft', revision: 2, provider_profile: 'balanced', retry_of: 'current' }])
  state.rows.unshift({ ...job('retry', 'queued'), queue_version: 3 })
  await act(async () => retry.resolve(state.rows[0]))
})

test('bulk cancellation clears matching queued rows before a failed history refresh and offers Retry history', async t => {
  const { render, state, container, click, button, language } = setup(t, [
    job('current', 'queued'), { ...job('old', 'queued', 1), attempts: 1 }, job('other', 'running'),
  ])
  await render()
  const stream = state.streams.at(-1)
  const history = Promise.withResolvers()
  state.history = () => history.promise
  state.respond = () => {
    state.account = () => ({ queued_count: 0, queue_version: 2 })
    return { cancelled_count: 2, refunded_credits: 12, queue_version: 2 }
  }
  await click('Cancel all my queued jobs')
  function checkCancelled() {
    assert.match(container.textContent, /Cancelled 2 · Refunded 12 credits/)
    assert.doesNotMatch(container.textContent, /Your 5 credits were returned/)
    assert.doesNotMatch(container.textContent, /Queue position|Estimated wait|Move up|Move down|Move to top|Cancel queued job/)
    assert.ok(button('Generate again'))
    const [current, old, other] = container.findAll('ARTICLE')
    assert.match(current.textContent, /Cancelled/)
    assert.match(old.textContent, /Cancelled/)
    assert.ok(button('Replay parameters · Revision 1'))
    assert.match(other.textContent, /Generating/)
    assert.ok(stream.signal.aborted)
  }
  checkCancelled()
  await act(async () => history.reject(new TypeError()))
  checkCancelled()
  assert.match(container.textContent, /Retry history.*older records/)
  await language('zh')
  assert.match(container.textContent, /重试读取历史.*核对较旧记录/)
  await language('zh-Hant')
  assert.match(container.textContent, /重試讀取歷史.*核對較舊紀錄/)
  await language('en')
  state.history = undefined
  state.rows = [job('current', 'cancelled'), job('old', 'cancelled', 1), job('other', 'failed')]
    .map(row => ({ ...row, queue_version: 2 }))
  await click('Retry history')
  assert.doesNotMatch(container.textContent, /Retry history|Queue position/)
  assert.match(container.findAll('ARTICLE')[2].textContent, /Failed/)
  assert.deepEqual(state.posts, [[cancelAllPath, { queue_version: 1 }]])
})

test('bulk cancellation of a newer queue snapshot cannot cancel a stale preview when history fails', async t => {
  const { render, state, container, click, button, language } = setup(t, [job('current', 'queued'), job('old', 'queued', 1)])
  state.account = () => ({ queued_count: 1, queue_version: 2 })
  await render()
  const stream = state.streams.at(-1)
  state.historyError = true
  state.respond = () => {
    state.account = () => ({ queued_count: 0, queue_version: 3 })
    return { cancelled_count: 1, refunded_credits: 5, queue_version: 3 }
  }
  await click('Cancel all my queued jobs')
  assert.match(container.textContent, /Cancelled 1 · Refunded 5 credits/)
  assert.match(container.textContent, /Queue position 3/)
  assert.match(container.textContent, /Last confirmed · Queue position 3/)
  assert.doesNotMatch(container.textContent, /Estimated wait/)
  for (const label of ['Move up', 'Move down', 'Move to top']) {
    assert.notEqual(button(label).getAttribute('disabled'), null)
  }
  await language('zh')
  assert.match(container.textContent, /上次确认 · 排队位置 3/)
  await language('zh-Hant')
  assert.match(container.textContent, /上次確認 · 排隊位置 3/)
  await language('en')
  assert.doesNotMatch(container.textContent, /credits were returned|Generate again/)
  for (const row of container.findAll('ARTICLE')) assert.doesNotMatch(row.textContent, /Cancelled/)
  assert.equal(stream.signal.aborted, false)
  state.historyError = false
  state.rows = [job('current', 'running'), job('old', 'cancelled', 1)].map(row => ({ ...row, queue_version: 3 }))
  await click('Retry history')
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  assert.match(container.findAll('ARTICLE')[1].textContent, /Cancelled/)
  assert.doesNotMatch(container.textContent, /Queue position|Cancel queued job|Generate again/)
  assert.equal(state.streams.at(-1), stream)
  assert.deepEqual(state.posts, [[cancelAllPath, { queue_version: 2 }]])
})

test('empty song history still exposes other songs, with no POST on empty or invalid account data', async t => {
  const { render, state, container, click } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 2, queue_version: -1 })
  await render()
  assert.match(container.textContent, /No saved generations for this song yet/)
  assert.match(container.textContent, /Could not load your queue/)
  assert.doesNotMatch(container.textContent, /Cancel all my queued jobs/)
  state.account = () => ({ queued_count: 0, queue_version: 8 })
  await click('Refresh queue')
  assert.match(container.textContent, /No queued jobs across your songs/)
  assert.doesNotMatch(container.textContent, /Cancel all my queued jobs/)
  state.account = () => ({ queued_count: 1, queue_version: 9 })
  await click('Refresh queue')
  state.respond = () => {
    state.account = () => ({ queued_count: 0, queue_version: 10 })
    return { cancelled_count: 1, refunded_credits: 5, queue_version: 10 }
  }
  await click('Cancel all my queued jobs')
  assert.deepEqual(state.posts, [[cancelAllPath, { queue_version: 9 }]])
  assert.match(container.textContent, /Cancelled 1 · Refunded 5 credits/)
  assert.deepEqual(state.streams, [])
})

test('a late account poll cannot resurrect cancelled jobs on an empty song', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 2, queue_version: 10 })
  await render()
  const late = Promise.withResolvers()
  let oldSignal
  state.account = signal => {
    oldSignal = signal
    return late.promise
  }
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(oldSignal.aborted, false)
  state.respond = () => {
    state.account = () => ({ queued_count: 0, queue_version: 11 })
    return { cancelled_count: 2, refunded_credits: 10, queue_version: 11 }
  }
  await click('Cancel all my queued jobs')
  assert.ok(oldSignal.aborted)
  const reads = state.accountReads
  await act(async () => late.resolve({ queued_count: 2, queue_version: 10 }))
  await act(async () => t.mock.timers.tick(6000))
  assert.equal(state.accountReads, reads)
  assert.match(container.textContent, /Cancelled 2 · Refunded 10 credits/)
  assert.doesNotMatch(container.textContent, /Cancel all my queued jobs/)
})

test('invalid batch receipts and lost replies never announce a refund or interrupt a running stream', async t => {
  const { render, state, container, click } = setup(t, [job('current', 'running'), job('old', 'queued')])
  await render()
  const stream = state.streams.at(-1)
  const reads = state.accountReads
  state.respond = () => ({ cancelled_count: 2, refunded_credits: 10, queue_version: 2 })
  await click('Cancel all my queued jobs')
  assert.match(container.textContent, /Could not confirm cancellation/)
  assert.ok(state.accountReads > reads)
  state.respond = () => {
    state.rows[1] = job('old', 'cancelled')
    throw new TypeError()
  }
  await click('Cancel all my queued jobs')
  assert.match(container.textContent, /Could not confirm cancellation/)
  assert.doesNotMatch(container.textContent, /Refunded|credits were returned|Cancel all my queued jobs/)
  assert.equal(stream.signal.aborted, false)
  assert.equal(state.streams.at(-1), stream)
  assert.equal(state.posts.length, 2)
})

test('a stale account version refreshes both views and needs another explicit click', async t => {
  const { render, container, click } = mount(t)
  const rows = [job('old', 'queued')]
  const posts = []
  let queue = { queued_count: 2, queue_version: 4 }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json(rows)
    if (path === queuePath) return Response.json(queue)
    assert.equal(path, cancelAllPath)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['content-type'], 'application/json')
    posts.push(JSON.parse(options.body))
    if (posts.length === 1) {
      rows[0] = job('old', 'running')
      queue = { queued_count: 1, queue_version: 5 }
      return Response.json({ error: { code: 'generation_queue_conflict' } }, { status: 409 })
    }
    queue = { queued_count: 0, queue_version: 6 }
    return Response.json({ cancelled_count: 1, refunded_credits: 5, queue_version: 6 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: () => {} })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  await click('Cancel all my queued jobs')
  assert.deepEqual(posts, [{ queue_version: 4 }])
  assert.match(container.textContent, /The queue changed/)
  assert.match(container.textContent, /1 queued/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  assert.doesNotMatch(container.textContent, /Refunded|Queue position/)
  await click('Cancel all my queued jobs')
  assert.deepEqual(posts, [{ queue_version: 4 }, { queue_version: 5 }])
  assert.match(container.textContent, /Cancelled 1 · Refunded 5 credits/)
  assert.doesNotMatch(container.textContent, /The queue changed|Cancel all my queued jobs/)
})

test('queued preview cancels once, keeps Traditional Chinese, stops SSE and allows explicit resubmission', async t => {
  const { render, container, click, button, state, language } = setup(t, [job('current', 'queued')])
  await render()
  assert.match(container.textContent, /Queue position 3 · Estimated wait 4 s/)
  await language('zh-Hant')
  assert.match(container.textContent, /排隊位置 3 · 預計等待 4 秒/)
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await act(async () => {
    const cancel = button('取消排隊')
    cancel.emit('click')
    cancel.emit('click')
  })
  assert.equal(state.posts.length, 1)
  assert.notEqual(button('正在取消…').getAttribute('disabled'), null)
  state.rows = [job('current', 'cancelled')]
  await act(async () => pending.resolve(state.rows[0]))
  assert.deepEqual(state.posts[0], [base + '/current/cancel', undefined])
  assert.match(container.textContent, /已取消，5 積分已退回/)
  assert.doesNotMatch(container.textContent, /排隊位置|預計等待|取消排隊|正在取消/)
  assert.equal(state.streams.at(-1).signal.aborted, true)
  assert.deepEqual(state.versions, [])
  state.respond = () => {
    state.rows.unshift(job('again', 'queued'))
    return state.rows[0]
  }
  await click('重新生成')
  assert.deepEqual(state.posts[1], [base, { draft_id: draft.id, revision: 2, provider_profile: 'balanced', retry_of: 'current' }])
  assert.equal(state.streams.at(-1).path, '/api/jobs/again/events')
  assert.match(container.textContent, /排隊位置 3/)
  assert.equal(container.findAll('ARTICLE').length, 2)
})

const priorityItems = [
  { id: 'dawn', song_title: 'Dawn', revision: 2, queue_position: 1, estimated_wait_seconds: 1 },
  { id: 'lake', song_title: 'Lake', revision: 3, queue_position: 4, estimated_wait_seconds: 10 },
]

test('queue priority works across songs from empty history and keeps paused order in three languages', async t => {
  const { render, state, click, container, button, language } = setup(t, [], { noPreview: true })
  let snapshot = { ...emptyQueue, items: [] }
  state.account = () => snapshot
  await render()
  assert.match(container.textContent, /Queue priority.*No queued jobs across your songs/)
  snapshot = { ...snapshot, queued_count: 2, queue_version: 11, items: priorityItems }
  await click('Refresh queue')
  assert.match(container.textContent, /Dawn.*Queue position 1 · Estimated wait 1 s.*Lake.*Queue position 4 · Estimated wait 10 s/)
  assert.notEqual(button('Raise priority · Dawn · Revision 2 · #1').getAttribute('disabled'), null)
  assert.notEqual(button('Lower priority · Lake · Revision 3 · #4').getAttribute('disabled'), null)
  state.respond = path => {
    if (path === pausePath) {
      snapshot = { ...snapshot, paused: true, queue_version: 13,
        items: snapshot.items.map(item => ({ ...item, estimated_wait_seconds: null })) }
      return snapshot
    }
    const items = snapshot.items.map((item, index) => ({
      ...snapshot.items[1 - index], queue_position: item.queue_position, estimated_wait_seconds: item.estimated_wait_seconds,
    }))
    snapshot = { ...snapshot, queue_version: snapshot.queue_version + 1, items }
    return { ...job('lake', 'queued', 3), ...items.find(item => item.id === 'lake'), queue_version: snapshot.queue_version }
  }
  await click('Raise priority · Lake · Revision 3 · #4')
  assert.match(container.textContent, /Lake.*Queue position 1.*Dawn.*Queue position 4/)
  await click('Pause my queue')
  await language('zh')
  assert.match(container.textContent, /队列优先级.*提升优先级.*降低优先级/)
  assert.doesNotMatch(container.textContent, /预计等待/)
  await click('降低优先级 · Lake · 修订 3 · #1')
  await language('zh-TW')
  assert.match(container.textContent, /佇列優先順序.*Dawn.*提高優先順序.*降低優先順序.*Lake.*排隊位置 4/)
  assert.doesNotMatch(container.textContent, /預計等待/)
  assert.deepEqual(state.posts, [
    [base + '/lake/priority', { action: 'raise', queue_version: 11 }],
    [pausePath, { paused: true, queue_version: 12 }],
    [base + '/lake/priority', { action: 'lower', queue_version: 13 }],
  ])
})

test('queue priority rejects malformed lists and never retries a stale or unauthorized move', async t => {
  const { state, click, container } = await priorityWorkspace(t, [], { ...emptyQueue, queued_count: 2, items: priorityItems })
  state.account.queue_version++
  await click('Lower priority')
  assert.match(container.textContent, /The queue changed/)
  state.move = () => {
    state.account = { ...emptyQueue, queue_version: 12, items: [] }
    return Response.json({ error: { code: 'not_found' } }, { status: 404 })
  }
  await click('Lower priority')
  assert.match(container.textContent, /unavailable in your queue.*No queued jobs/)
  assert.doesNotMatch(container.textContent, /Dawn|Lake/)
  state.account = { ...emptyQueue, queue_version: 13, queued_count: 2, items: [priorityItems[0], priorityItems[0]] }
  await click('Refresh queue')
  assert.match(container.textContent, /Could not load your queue/)
  assert.deepEqual(state.posts, [10, 11].map(queue_version =>
    [base + '/dawn/priority', { action: 'lower', queue_version }]))
})

test('priority controls move a queued row with its latest version in all three languages', async t => {
  const current = job('current', 'queued')
  const older = { ...job('older', 'queued', 1), queue_position: 4, estimated_wait_seconds: 5 }
  const { render, container, click, button, language, state } = setup(t, [current, older])
  await render()
  const stream = state.streams.at(-1)
  for (const label of ['Move up', 'Move down', 'Move to top']) {
    assert.equal(button(label + ' · Revision 2').getAttribute('disabled'), null)
  }
  function moved(position, version) {
    state.rows = [
      { ...current, queue_position: position, estimated_wait_seconds: position + 1, queue_version: version },
      { ...older, queue_version: version },
    ]
    return state.rows[0]
  }
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await click('Move up')
  assert.notEqual(button('Moving…').getAttribute('disabled'), null)
  assert.notEqual(button('Move down').getAttribute('disabled'), null)
  await act(async () => pending.resolve(moved(2, 2)))
  assert.match(container.textContent, /Queue position 2 · Estimated wait 3 s/)
  await language('zh')
  for (const label of ['上移', '下移', '置顶']) assert.ok(button(label + ' · 修订 2'))
  state.respond = () => moved(3, 3)
  await click('下移')
  assert.match(container.textContent, /排队位置 3 · 预计等待 4 秒/)
  await language('zh-Hant')
  state.respond = () => moved(1, 4)
  await click('置頂')
  assert.match(container.textContent, /排隊位置 1 · 預計等待 2 秒/)
  assert.notEqual(button('置頂 · 修訂 2').getAttribute('disabled'), null)
  assert.notEqual(button('上移 · 修訂 2').getAttribute('disabled'), null)
  assert.equal(button('下移 · 修訂 2').getAttribute('disabled'), null)
  assert.deepEqual(state.posts, [
    [base + '/current/priority', { action: 'up', queue_version: 1 }],
    [base + '/current/priority', { action: 'down', queue_version: 2 }],
    [base + '/current/priority', { action: 'top', queue_version: 3 }],
  ])
  assert.equal(stream.signal.aborted, false)
  assert.deepEqual(state.versions, [])
})

test('a priority receipt protects rank and the next move from a late history read', async t => {
  const row = { ...job('other', 'queued'), queue_version: 10 }
  const { render, state, click, button, container } = setup(t, [row], { noPreview: true })
  await render()
  const delayed = Promise.withResolvers()
  state.history = () => delayed.promise
  state.respond = () => ({ ...row, queue_position: 1, estimated_wait_seconds: 2, queue_version: 11 })
  await click('Move to top')
  assert.match(container.textContent, /Queue position 1 · Estimated wait 2 s/)
  await act(async () => delayed.resolve([row]))
  assert.match(container.textContent, /Queue position 1 · Estimated wait 2 s/)
  assert.doesNotMatch(container.textContent, /Queue position 3/)
  assert.notEqual(button('Move to top').getAttribute('disabled'), null)

  state.history = undefined
  state.respond = () => {
    state.rows = [{ ...row, queue_position: 2, estimated_wait_seconds: 3, queue_version: 12 }]
    return state.rows[0]
  }
  await click('Move down')
  assert.deepEqual(state.posts, [
    [base + '/other/priority', { action: 'top', queue_version: 10 }],
    [base + '/other/priority', { action: 'down', queue_version: 11 }],
  ])
  assert.match(container.textContent, /Queue position 2 · Estimated wait 3 s/)
})

async function priorityWorkspace(t, rows, account) {
  const view = mount(t)
  const state = { rows, account, posts: [] }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json(state.rows)
    if (path === queuePath) return Response.json(state.account)
    assert.equal(options.method, 'POST')
    const body = JSON.parse(options.body)
    state.posts.push([path, body])
    if (body.queue_version !== state.account.queue_version) {
      return Response.json({ error: { code: 'generation_queue_conflict' } }, { status: 409 })
    }
    const result = state.move()
    return result instanceof Response ? result : Response.json(result)
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: assert.fail })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await view.render(h(Workspace))
  return { ...view, state }
}

test('a move invalidates sibling ranks until history confirms the new order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const a = { ...job('a', 'queued'), queue_version: 10 }
  const b = { ...job('b', 'queued', 1), queue_version: 10, queue_position: 1, estimated_wait_seconds: 2 }
  const { click, container, button, state } = await priorityWorkspace(t, [a, b], {
    paused: false, resume_at: null, queued_count: 2, failed_count: 0, retryable_count: 0, queue_version: 10,
  })
  const first = { ...a, queue_version: 11, queue_position: 1, estimated_wait_seconds: 2 }
  state.move = () => {
    state.account.queue_version = 11
    return first // The next history read still returns both v10 rows.
  }
  await click('Move to top · Revision 2')
  const [moved, sibling] = container.findAll('ARTICLE')
  assert.match(moved.textContent, /Queue position 1 · Estimated wait 2 s/)
  assert.equal(button('Move down · Revision 2').getAttribute('disabled'), null)
  const down = button('Move down · Revision 1')
  const rank = sibling.textContent.match(/Queue position \d+/)?.[0]
  const disabled = down.getAttribute('disabled') !== null
  await act(async () => down.emit('click'))
  assert.deepEqual({ rank, disabled, posts: state.posts }, {
    rank: undefined, disabled: true, posts: [[base + '/a/priority', { action: 'top', queue_version: 10 }]],
  })

  const second = { ...b, queue_version: 11, queue_position: 2, estimated_wait_seconds: 3 }
  state.rows = [first, second]
  await act(async () => t.mock.timers.tick(2000))
  assert.match(sibling.textContent, /Queue position 2 · Estimated wait 3 s/)
  state.move = () => {
    state.account.queue_version = 12
    state.rows = [{ ...first, queue_version: 12 }, { ...b, queue_version: 12, queue_position: 3, estimated_wait_seconds: 4 }]
    return state.rows[1]
  }
  await click('Move down · Revision 1')
  assert.equal(state.posts.length, 2)
  assert.deepEqual(state.posts[1], [base + '/b/priority', { action: 'down', queue_version: 11 }])
})

test('a worker resume between history and account reads blocks moves until ranks catch up', async t => {
  const now = Date.parse('2030-01-01T00:00:00Z')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const row = { ...job('waiting', 'queued'), queue_version: 30, estimated_wait_seconds: null }
  const { click, container, button, state } = await priorityWorkspace(t, [row], {
    paused: true, resume_at: new Date(now + 2000).toISOString(), queued_count: 1,
    failed_count: 0, retryable_count: 0, queue_version: 30,
  })
  assert.match(container.textContent, /Queue position 3/)
  assert.equal(button('Move up').getAttribute('disabled'), null)
  state.account = { ...state.account, paused: false, resume_at: null, queue_version: 31 }
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(button('Queue pause').getAttribute('aria-checked'), 'false')
  assert.doesNotMatch(container.textContent, /Queue position 3|Estimated wait/)
  const moves = ['Move up', 'Move down', 'Move to top'].map(button)
  const disabled = moves.every(move => move.getAttribute('disabled') !== null)
  await act(async () => moves[0].emit('click'))
  assert.deepEqual({ disabled, posts: state.posts }, { disabled: true, posts: [] })

  state.rows = [{ ...row, queue_version: 31 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Queue position 3/)
  assert.doesNotMatch(container.textContent, /Estimated wait/)
  state.rows = [{ ...row, queue_version: 31, estimated_wait_seconds: 4 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Queue position 3 · Estimated wait 4 s/)
  state.move = () => {
    state.account.queue_version = 32
    state.rows = [{ ...row, queue_version: 32, queue_position: 2, estimated_wait_seconds: 3 }]
    return state.rows[0]
  }
  await click('Move up')
  assert.deepEqual(state.posts, [[base + '/waiting/priority', { action: 'up', queue_version: 31 }]])
  assert.match(container.textContent, /Queue position 2 · Estimated wait 3 s/)
})

test('a sibling move also protects the open preview until its position is known in every language', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const current = { ...job('current', 'queued'), queue_position: 1, estimated_wait_seconds: 2 }
  const other = job('other', 'queued', 1)
  const { render, click, container, button, language, state } = setup(t, [current, other])
  await render()
  const stream = state.streams.at(-1)
  const delayed = Promise.withResolvers()
  const first = { ...other, queue_position: 1, estimated_wait_seconds: 2, queue_version: 2 }
  state.history = () => delayed.promise
  state.respond = () => first
  await click('Move to top · Revision 1')
  assert.equal(container.textContent.match(/Queue position 1/g)?.length, 1)
  assert.notEqual(button('Move down · Revision 2').getAttribute('disabled'), null)
  state.account = () => ({ queued_count: 2, queue_version: 2 })
  await act(async () => delayed.resolve([current, other]))
  for (const [lang, pending, down] of [
    ['en', 'Waiting for an updated queue position…', 'Move down · Revision 2'],
    ['zh', '正在等待排队位置更新…', '下移 · 修订 2'],
    ['zh-Hant', '正在等待排隊位置更新…', '下移 · 修訂 2'],
  ]) {
    await language(lang)
    assert.equal(container.textContent.split(pending).length, 3) // Preview and history.
    assert.notEqual(button(down).getAttribute('disabled'), null)
  }
  await language('en')
  state.history = undefined
  state.rows = [{ ...current, queue_version: 2, queue_position: null, estimated_wait_seconds: null }, first]
  await act(async () => t.mock.timers.tick(2000))
  assert.notEqual(button('Move down · Revision 2').getAttribute('disabled'), null)
  state.rows[0] = { ...current, queue_version: 2, queue_position: 2, estimated_wait_seconds: 3 }
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(container.textContent.match(/Queue position 2 · Estimated wait 3 s/g)?.length, 2)
  assert.equal(button('Move down · Revision 2').getAttribute('disabled'), null)
  assert.equal(stream.signal.aborted, false)
  assert.deepEqual(state.posts, [[base + '/other/priority', { action: 'top', queue_version: 1 }]])
})

test('a click before React commits a newer history version cannot submit the previous version', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const row = job('waiting', 'queued')
  const { render, button, state, container } = setup(t, [row], { noPreview: true })
  await render()
  const up = button('Move up')
  state.rows = [{ ...row, queue_position: 2, queue_version: 2 }]
  let enabled
  state.account = () => {
    // receive() has already observed v2, but the committed button still holds v1.
    state.account = undefined
    enabled = up.getAttribute('disabled') === null
    up.emit('click')
    return accountQueue(state.rows)
  }
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(enabled, true)
  assert.deepEqual(state.posts, [])
  assert.match(container.textContent, /Queue position 2/)
  assert.equal(button('Move up').getAttribute('disabled'), null)
})

test('priority conflicts refresh the list without replaying a move or exposing terminal controls', async t => {
  const { render, container, click } = mount(t)
  const rows = [job('old', 'queued', 1), job('active', 'running'),
    job('done', 'succeeded'), job('failed', 'failed'), job('cancelled', 'cancelled')]
  const posts = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json(rows)
    if (path === queuePath) return Response.json(accountQueue(rows))
    assert.equal(path, base + '/old/priority')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['content-type'], 'application/json')
    posts.push(JSON.parse(options.body))
    if (posts.length === 1) {
      rows[0] = { ...rows[0], queue_version: 7, queue_position: 2 }
      return Response.json({ error: { code: 'generation_queue_conflict' } }, { status: 409 })
    }
    rows[0] = job('old', 'running', 1)
    return Response.json({ error: { code: 'generation_not_reorderable' } }, { status: 409 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: () => {} })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  for (const row of container.findAll('ARTICLE').slice(1)) {
    assert.doesNotMatch(row.textContent, /Move up|Move down|Move to top|Cancel queued job/)
  }
  await click('Move to top · Revision 1')
  assert.match(container.textContent, /The queue changed/)
  assert.match(container.textContent, /Queue position 2/)
  assert.deepEqual(posts, [{ action: 'top', queue_version: 1 }])
  await act(async () => {
    const select = container.findAll('SELECT')[0]
    select.value = 'zh-Hant'
    select.emit('change')
  })
  assert.match(container.textContent, /佇列已變更/)
  await click('上移')
  assert.deepEqual(posts[1], { action: 'up', queue_version: 7 })
  assert.equal(posts.length, 2)
  assert.match(container.textContent, /任務已離開佇列/)
  assert.doesNotMatch(container.textContent, /佇列已變更|上移|下移|置頂|取消排隊/)
})

test('a failed earlier revision retries from its own snapshot even with unsaved edits', async t => {
  const current = job('current', 'running')
  const previous = job('previous', 'failed', 1)
  const { render, state, language, click, container } = setup(t, [current, previous], { dirty: true })
  await render()
  await language('zh')
  assert.doesNotMatch(container.textContent, /取消排队/)
  state.respond = () => {
    state.rows.unshift(job('retry', 'queued', 1))
    return state.rows[0]
  }
  await click('重试生成')
  assert.deepEqual(state.posts, [[base + '/previous/replay', undefined]])
  assert.equal(state.streams.at(-1).path, '/api/jobs/retry/events')
  assert.equal(container.findAll('ARTICLE').length, 3)
  assert.match(container.textContent, /排队位置 3/)
  assert.match(container.findAll('ARTICLE').at(-1).textContent, /失败/)
})

test('history cancellation does not replace a different running preview or discard its stream', async t => {
  const { render, click, container, state, button } = setup(t, [job('current', 'running'), job('old', 'queued', 1)])
  await render()
  const stream = state.streams.at(-1)
  state.respond = () => {
    state.rows[1] = job('old', 'cancelled', 1)
    return state.rows[1]
  }
  await click('Queued (1)')
  assert.deepEqual(state.posts, [])
  await click('Cancel queued job')
  assert.deepEqual(state.posts, [[base + '/old/cancel', undefined]])
  assert.equal(stream.signal.aborted, false)
  assert.equal(button('Queued (0)').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /No jobs match this status/)
  assert.ok(button('Cancelled (1)'))
  await click('All (2)')
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  assert.match(container.findAll('ARTICLE')[1].textContent, /Cancelled/)
  assert.doesNotMatch(container.textContent, /Generate again|Queue position/)
})

test('history can cancel a running simulated preview and shows the refunded terminal state', async t => {
  const { render, click, container, state, button } = setup(t, [job('current', 'running')])
  await render()
  const stream = state.streams.at(-1)
  state.respond = () => {
    state.rows = [{ ...job('current', 'cancelled'), queue_version: 2 }]
    return state.rows[0]
  }
  assert.ok(button('Cancel running job'))
  await click('Cancel running job')
  assert.deepEqual(state.posts, [[base + '/current/cancel', undefined]])
  assert.equal(stream.signal.aborted, true)
  assert.match(container.textContent, /Cancelled\. Your 5 credits were returned\./)
  assert.ok(button('Cancelled (1)'))
  assert.doesNotMatch(container.findAll('ARTICLE')[0].textContent, /Cancel running job|Generating|Queue position/)
})

test('running cancellation labels are complete in all three history languages', async t => {
  for (const [lang, label] of [
    ['en', 'Cancel running job'], ['zh', '取消生成中任务'], ['zh-TW', '取消生成中的任務'],
  ]) {
    const { render, language, button } = setup(t, [job('current', 'running')])
    await render()
    await language(lang)
    assert.ok(button(label))
  }
})

test('polling updates rank without SSE frames, recovers a disconnected preview and stops at completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, container, state } = setup(t, [job('current', 'queued')], { disconnect: true })
  await render()
  assert.match(container.textContent, /Reconnect to progress/)
  state.rows[0].queue_position = 1
  state.rows[0].estimated_wait_seconds = 1
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Queue position 1 · Estimated wait 1 s/)
  assert.doesNotMatch(container.textContent, /Queue position 3/)
  state.rows = [{ ...job('current', 'succeeded'), version_number: 7, cost_credits: 5 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /V7 saved/)
  assert.doesNotMatch(container.textContent, /Queue position|Cancel queued job|Reconnect to progress/)
  assert.deepEqual(state.versions, [7])
  const reads = state.historyReads
  await act(async () => t.mock.timers.tick(6000))
  assert.equal(state.historyReads, reads)
})

test('a claim during cancellation refreshes stale controls and never promises a refund', async t => {
  const { render, container, state, click } = setup(t, [job('current', 'queued')])
  await render()
  state.respond = () => {
    state.rows = [job('current', 'running')]
    throw new Error('failed request')
  }
  await click('Cancel queued job')
  assert.match(container.textContent, /Could not confirm the change/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  assert.doesNotMatch(container.textContent, /Queue position|Cancel queued job|credits were returned/)
  assert.deepEqual(state.versions, [])
})

test('a 409 claim conflict and 402 retry failure use the selected language through the workspace API', async t => {
  const { render, container, click } = mount(t)
  const rows = [job('waiting', 'queued'), job('failed', 'failed', 1)]
  const posts = []
  // All fetch calls stay in this test. No session or external service is needed.
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json(rows)
    if (path === queuePath) return Response.json(accountQueue(rows))
    assert.equal(options.method, 'POST')
    assert.equal(options.body, undefined)
    posts.push(path)
    if (path === base + '/waiting/cancel') {
      rows[0] = job('waiting', 'running')
      return Response.json({ error: { code: 'generation_not_queued', message: 'Conflict' } }, { status: 409 })
    }
    assert.equal(path, base + '/failed/replay')
    return Response.json({ error: { code: 'insufficient_credits' } }, { status: 402 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: () => {} })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  await act(async () => {
    const select = container.findAll('SELECT')[0]
    select.value = 'zh-Hant'
    select.emit('change')
  })
  await click('取消排隊')
  assert.match(container.textContent, /任務已離開佇列，請查看最新狀態/)
  assert.doesNotMatch(container.textContent, /取消排隊|已退回|排隊位置/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /生成中/)
  await click('重試生成')
  assert.match(container.textContent, /產生試聽需要 5 個可用積分/)
  assert.doesNotMatch(container.textContent, /已離開佇列/)
  assert.equal(container.findAll('ARTICLE').length, 2)
  assert.deepEqual(posts, [base + '/waiting/cancel', base + '/failed/replay'])
})

test('a replay that fails can be retried from the preview without submitting the open draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, click, container } = setup(t, [job('current', 'succeeded'), job('old', 'failed', 1)])
  await render()
  state.respond = () => {
    state.rows.unshift(job('first-retry', 'queued', 1))
    return state.rows[0]
  }
  await click('Retry generation')
  state.rows[0] = job('first-retry', 'failed', 1)
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Generation failed/)
  state.respond = () => {
    state.rows.unshift(job('next-retry', 'queued', 1))
    return state.rows[0]
  }
  await click('Retry generation')
  assert.deepEqual(state.posts, [[base + '/old/replay', undefined], [base + '/first-retry/replay', undefined]])
  assert.equal(state.streams.at(-1).path, '/api/jobs/next-retry/events')
})

test('a history refresh error keeps the queue usable and a manual refresh reconciles cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, click, container, language } = setup(t, [job('current', 'queued')])
  await render()
  await language('zh')
  state.historyError = true
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /生成历史读取失败/)
  assert.match(container.textContent, /取消排队/)
  state.historyError = false
  state.rows = [job('current', 'cancelled')]
  await click('重试读取历史')
  assert.doesNotMatch(container.textContent, /生成历史读取失败|取消排队|排队位置/)
  assert.match(container.textContent, /已取消，5 积分已退回/)
  assert.deepEqual(state.posts, [])
})

test('simulated provider submits a saved draft and publishes the committed child to the real version list', async t => {
  const { render, container, click, state, language } = setup(t, [], { tree: true })
  const original = { id: 'original', version_number: 1, parent_version_id: null, is_draft: true,
    status: null, mock: null, favorite: false, is_release: false, rating: null, created_at: '2030-01-01T00:00:00Z' }
  state.nodes = [original]
  await render()
  const reads = state.treeReads
  const stage = () => container.findAll('PROGRESS')[0]
  assert.match(container.textContent, /Simulated provider/)
  assert.equal(stage(), undefined)
  state.respond = () => {
    state.rows = [{ ...job('test', 'queued'), mock_reason: 'missing_key' }]
    return state.rows[0]
  }
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: 'draft', revision: 2, provider_profile: 'balanced' }]])
  assert.match(container.textContent, /Simulated provider · No provider key is configured/)
  assert.equal(stage().getAttribute('value'), '1')
  assert.equal(stage().getAttribute('max'), '3')
  const stream = state.streams.at(-1)
  state.rows = [{ ...job('test', 'running'), mock_reason: 'missing_key', queue_version: 2 }]
  await act(async () => stream.send({ job_id: 'test', status: 'running', attempts: 1 }))
  assert.equal(stage().getAttribute('value'), '2')
  assert.equal(state.treeReads, reads)
  for (const [lang, label, reason] of [
    ['zh', '模拟供应商', '未配置供应商密钥。'],
    ['zh-Hant', '模擬供應商', '未設定供應商金鑰。'],
    ['en', 'Simulated provider', 'No provider key is configured.'],
  ]) {
    await language(lang)
    assert.ok(container.textContent.includes(label + ' · ' + reason))
    assert.ok(container.findAll('ARTICLE')[0].textContent.includes(label))
  }
  assert.equal(state.streams.at(-1), stream)
  state.nodes.push({ ...original, id: 'child', version_number: 2, parent_version_id: 'original',
    status: 'succeeded', is_draft: false, mock: true, change_summary: 'Synthetic child' })
  state.rows = [{ ...state.rows[0], status: 'succeeded', version_number: 2, version_id: 'child',
    cost_credits: 5, audio_url: '/api/generations/test/audio' }]
  await act(async () => stream.send({ job_id: 'test', status: 'succeeded', attempts: 1 }))
  assert.equal(stage().getAttribute('value'), '3')
  assert.equal(state.treeReads, reads + 1)
  assert.match(container.textContent, /V2 saved · 5 credits charged/)
  assert.match(container.findAll('LI').find(row => row.textContent.includes('Synthetic child')).textContent,
    /V2.*V1.*Succeeded.*Simulated provider/)
  assert.equal(state.audio, '/api/generations/test/audio')
  const players = container.findAll('AUDIO')
  assert.equal(players.length, 1)
  assert.notEqual(players[0].getAttribute('controls'), null)
  assert.match(players[0].getAttribute('src'), /^blob:/)
  await language('zh-Hant')
  assert.match(container.textContent, /已儲存 V2 · 已扣 5 點積分/)
  assert.match(container.findAll('LI').find(row => row.textContent.includes('Synthetic child')).textContent,
    /已完成 · 模擬供應商/)
  assert.equal(container.findAll('AUDIO')[0].getAttribute('aria-label'), '音樂試聽')
  assert.equal(state.treeReads, reads + 1)
})

function profileStorage(t, initial) {
  const values = new Map([['quya.providerProfile', initial]])
  globalThis.window.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
  t.after(() => { delete globalThis.window.localStorage })
  return values
}

const firstFast = { provider_profile: 'fast', provider_profile_copy: 1, name: 'Fast (copy)' }
const secondFast = { provider_profile: 'fast', provider_profile_copy: 2, name: 'Fast (copy 2)' }

const fastRef = { provider_profile: 'fast', provider_profile_copy: 1 }
const namedFast = name => ({ ...fastRef, name, renamed: true })
const deletedFast = { ...fastRef, deleted: true }

function copySearch(container) {
  const input = container.findAll('INPUT').find(node => node.type === 'search' &&
    node.closest('FIELDSET')?.getAttribute('class') === 'generation-profiles')
  assert.ok(input, 'Missing profile copy search')
  return input
}

function searchCopies(container, value) {
  return act(async () => {
    const input = copySearch(container)
    input.value = value
    input.emit('input')
  })
}

function copyResults(container) {
  const id = copySearch(container).getAttribute('aria-describedby')
  const status = container.findAll('P').find(node => node.getAttribute('id') === id)
  assert.equal(status?.getAttribute('role'), 'status')
  return status.textContent
}

function assertCopyFilters(container, counts, active = 0, labels = [
  'Filter copies by status', 'All', 'Default only', 'Selected only',
]) {
  assertCopyControls(container, 'profile-filters', active, labels[0],
    counts.map((count, i) => labels[i + 1] + ' · ' + count))
}

function assertCopySort(container, active, labels = [
  'Sort copies', 'Original order', 'Name A–Z', 'Default and selected first',
]) {
  assertCopyControls(container, 'profile-sort', active, labels[0], labels.slice(1))
}

function assertCopyControls(container, className, active, label, choices) {
  const picker = copySearch(container).closest('FIELDSET')
  const group = picker.findAll('DIV').find(el => el.getAttribute('class') === className)
  assert.equal(group?.getAttribute('role'), 'group')
  const title = group.findAll('SPAN').find(el => el.getAttribute('id') === group.getAttribute('aria-labelledby'))
  assert.equal(title?.textContent, label)
  const buttons = group.findAll('BUTTON')
  assert.deepEqual(buttons.map(el => el.textContent), choices)
  for (const [index, button] of buttons.entries()) {
    assert.equal(button.getAttribute('type'), 'button')
    assert.equal(button.getAttribute('aria-pressed'), String(index === active))
    assert.equal(button.getAttribute('aria-describedby'), copySearch(container).getAttribute('aria-describedby'))
    assert.equal(button.getAttribute('disabled'), null)
  }
}

function profileChoices(container) {
  return copySearch(container).closest('FIELDSET').findAll('BUTTON')
    .filter(node => node.getAttribute('aria-pressed') !== null &&
      !['profile-filters', 'profile-sort'].includes(node.closest('DIV').getAttribute('class')))
    .map(node => node.textContent)
}

function assertNoDefaultBadge(container) {
  assert.equal(container.findAll('SPAN').some(node => node.getAttribute('class') === 'profile-default'), false)
}

test('profile copy sorting is stable, reversible and leaves the manual choice and submission intact', async t => {
  const storage = profileStorage(t, 'balanced')
  const { render, state, click, button, container } = setup(t, [], { noPreview: true, accountId: 'a' })
  const manual = { provider_profile: 'balanced', provider_profile_copy: 1 }
  const copies = [
    { ...namedFast('Moon 10'), provider_profile_copy: 3 }, { ...namedFast('Dawn'), ...manual },
    { ...namedFast('Moon 2'), provider_profile_copy: 2 }, namedFast('Zenith'),
    { ...namedFast('moon 2'), provider_profile_copy: 4 },
  ]
  let reads = 0
  state.copies = () => { reads++; return { copies, default_profile: fastRef } }
  await render()
  const initialReads = reads
  const builtIns = ['Fast', 'Balanced', 'High quality']
  const original = [...builtIns, 'Moon 10', 'Dawn', 'Moon 2', 'Zenith Default', 'moon 2']
  assertCopySort(container, 0)
  assert.deepEqual(profileChoices(container), original)
  await click('Default and selected first')
  assertCopySort(container, 2)
  assert.deepEqual(profileChoices(container), [...builtIns, 'Zenith Default', 'Moon 10', 'Dawn', 'Moon 2', 'moon 2'])
  await click('Dawn')
  const priority = [...builtIns, 'Zenith Default', 'Dawn', 'Moon 10', 'Moon 2', 'moon 2']
  assert.deepEqual(profileChoices(container), priority)
  const byName = button('Name A–Z')
  await act(async () => { byName.emit('click'); byName.emit('click') })
  assertCopySort(container, 1)
  assert.deepEqual(profileChoices(container), [...builtIns, 'Dawn', 'Moon 2', 'moon 2', 'Moon 10', 'Zenith Default'])
  await searchCopies(container, '  mOOn ')
  assertCopyFilters(container, [3, 0, 0])
  assert.equal(copyResults(container), 'Matching copies · 3 / 5')
  assert.deepEqual(profileChoices(container), [...builtIns, 'Moon 2', 'moon 2', 'Moon 10', 'Dawn', 'Zenith Default'])
  await click('Selected only · 0')
  await click('Default and selected first')
  assertCopyFilters(container, [3, 0, 0], 2)
  assert.equal(copySearch(container).value, '  mOOn ')
  assert.match(copyResults(container), /0 \/ 5 · No copies match these filters/)
  assert.deepEqual(profileChoices(container), [...builtIns, 'Zenith Default', 'Dawn'])
  await click('Clear filters')
  assertCopySort(container, 2)
  assert.deepEqual(profileChoices(container), priority)
  await click('Original order')
  assertCopySort(container, 0)
  assert.deepEqual(profileChoices(container), original)
  await searchCopies(container, 'dawn')
  await click('Default only · 0')
  await click('Name A–Z')
  assertCopyFilters(container, [1, 0, 1], 1)
  assert.equal(button('Dawn').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Zenith Default').getAttribute('aria-pressed'), 'false')
  assert.equal(reads, initialReads)
  assert.equal(storage.get('quya.providerProfile:a'), 'balanced:1')
  assert.deepEqual(state.posts, [])
  state.respond = () => ({ ...job('new', 'queued'), ...manual, provider_profile_name: 'Dawn' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, ...manual }]])
})

test('profile copy sorting follows localized display names and survives a zero-result search', async t => {
  const { render, state, click, container, language } = setup(t, [], { noPreview: true })
  const quality = { provider_profile: 'high_quality', provider_profile_copy: 1, name: 'High quality (copy)' }
  state.copies = () => [quality, firstFast]
  await render()
  await click('Name A–Z')
  assert.deepEqual(profileChoices(container).slice(3), ['Fast (copy)', 'High quality (copy)'])
  for (const [lang, labels, names, empty, clear] of [
    ['zh', ['副本排序', '原顺序', '名称 A–Z', '默认与已选优先'], ['高质量（副本）', '快速（副本）'],
      '匹配副本 · 0 / 2 · 没有匹配的副本。', '清空搜索'],
    ['zh-TW', ['副本排序', '原順序', '名稱 A–Z', '預設與所選優先'], ['快速（副本）', '高品質（副本）'],
      '符合的副本 · 0 / 2 · 沒有符合的副本。', '清除搜尋'],
  ]) {
    await language(lang)
    assertCopySort(container, 1, labels)
    assert.deepEqual(profileChoices(container).slice(3), names)
    await searchCopies(container, 'missing')
    await click(labels[3])
    assert.equal(copyResults(container), empty)
    await click(labels[2])
    await click(clear)
    assertCopySort(container, 1, labels)
    assert.deepEqual(profileChoices(container).slice(3), names)
  }
  await language('en')
  assertCopySort(container, 1)
  assert.deepEqual(state.posts, [])
})

test('profile copy sorting keeps zero counts on an empty account and never ranks built-ins', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [], default_profile: { provider_profile: 'high_quality' } })
  await render()
  await click('Fast')
  await click('Default only · 0')
  const orders = ['Original order', 'Name A–Z', 'Default and selected first']
  for (const index of [1, 2, 2, 0]) {
    await click(orders[index])
    assertCopySort(container, index)
    assertCopyFilters(container, [0, 0, 0], 1)
    assert.equal(copyResults(container), 'Matching copies · 0 / 0 · No saved copies yet.')
    assert.deepEqual(profileChoices(container), ['Fast', 'Balanced', 'High quality Default'])
    assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  }
  assert.deepEqual(state.posts, [])
})

test('profile copy sorting reorders retained copies and keeps a same-numbered choice after a late deletion', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  const manual = { provider_profile: 'balanced', provider_profile_copy: 1 }
  state.copies = () => ({
    copies: [namedFast('Zulu'), { ...namedFast('Noon'), provider_profile_copy: 2 }, { ...namedFast('Amber'), ...manual }],
    default_profile: fastRef,
  })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Delete copy')
  await click('Name A–Z')
  await click('Confirm deletion')
  await click('Amber')
  await searchCopies(container, 'noon')
  assert.deepEqual(profileChoices(container).slice(3), ['Noon', 'Amber', 'Zulu Default'])
  await click('Selected only · 0')
  assert.deepEqual(profileChoices(container).slice(3), ['Amber', 'Zulu Default'])
  await click('Default and selected first')
  assert.deepEqual(profileChoices(container).slice(3), ['Zulu Default', 'Amber'])
  await act(async () => pending.resolve(deletedFast))
  assertCopySort(container, 2)
  assertCopyFilters(container, [1, 0, 0], 2)
  assert.match(copyResults(container), /0 \/ 2 · No copies match these filters/)
  assert.deepEqual(profileChoices(container).slice(3), ['Amber'])
  assert.equal(button('Amber').getAttribute('aria-pressed'), 'true')
  assertNoDefaultBadge(container)
  await click('Clear filters')
  assert.deepEqual(profileChoices(container).slice(3), ['Amber', 'Noon'])
  await click('Original order')
  assert.deepEqual(profileChoices(container).slice(3), ['Noon', 'Amber'])
  state.respond = () => ({ ...job('new', 'queued'), ...manual, provider_profile_name: 'Amber' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[deletePath, fastRef], [base, { draft_id: draft.id, revision: 2, ...manual }]])
})

test('profile copy sorting uses the latest choice and order when a default or rename arrives late', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => [secondFast, namedFast('Zenith'), { ...namedFast('Amber'), provider_profile_copy: 3 }]
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Zenith')
  await click('Set as default')
  await click('Amber')
  await click('Default and selected first')
  assert.deepEqual(profileChoices(container).slice(3), ['Amber', 'Fast (copy 2)', 'Zenith'])
  await act(async () => pending.resolve(fastRef))
  assert.deepEqual(profileChoices(container).slice(3), ['Zenith Default', 'Amber', 'Fast (copy 2)'])
  const rename = Promise.withResolvers()
  state.respond = () => rename.promise
  await click('Rename copy')
  await enterCopyName(container, 'Winter')
  await click('Save name')
  await click('Name A–Z')
  await click('Fast (copy 2)')
  await act(async () => rename.resolve({ ...namedFast('Winter'), provider_profile_copy: 3 }))
  assertCopySort(container, 1)
  assertCopyFilters(container, [3, 1, 1])
  assert.deepEqual(profileChoices(container).slice(3), ['Fast (copy 2)', 'Winter', 'Zenith Default'])
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  await click('Original order')
  assert.deepEqual(profileChoices(container).slice(3), ['Fast (copy 2)', 'Zenith Default', 'Winter'])
  assert.deepEqual(state.posts, [[defaultPath, fastRef], [renamePath, { ...fastRef, provider_profile_copy: 3, name: 'Winter' }]])
})

test('profile copy filters count name matches by stable ID and keep the selected copy in the payload', async t => {
  const storage = profileStorage(t, 'balanced')
  const { render, state, click, button, container } = setup(t, [], { noPreview: true, accountId: 'a' })
  const manual = { provider_profile: 'balanced', provider_profile_copy: 1 }
  let reads = 0
  state.copies = () => {
    reads++
    return { copies: [namedFast('Moonrise'), { ...namedFast('Moonlit'), ...manual }, secondFast],
      default_profile: fastRef }
  }
  await render()
  const initialReads = reads
  const builtIns = ['Fast', 'Balanced', 'High quality']
  const original = [...builtIns, 'Moonrise Default', 'Moonlit', 'Fast (copy 2)']
  assert.deepEqual(profileChoices(container), original)
  assertCopyFilters(container, [3, 1, 1])
  await click('Moonlit')
  await searchCopies(container, '  mOOn　')
  await click('Default only · 1')
  assertCopyFilters(container, [2, 1, 1], 1)
  assert.equal(copyResults(container), 'Matching copies · 1 / 3')
  assert.deepEqual(profileChoices(container), [...builtIns, 'Moonrise Default', 'Moonlit'])
  await click('Selected only · 1')
  assertCopyFilters(container, [2, 1, 1], 2)
  assert.deepEqual(profileChoices(container), [...builtIns, 'Moonlit', 'Moonrise Default'])
  await searchCopies(container, 'rise')
  assertCopyFilters(container, [1, 1, 0], 2)
  assert.equal(copyResults(container), 'Matching copies · 0 / 3 · No copies match these filters. Clear filters to see all copies.')
  const retained = container.findAll('DIV').find(el => el.getAttribute('class') === 'profile-retained')
  assert.equal(retained.getAttribute('role'), 'group')
  assert.equal(retained.findAll('SPAN')[0].textContent, 'Outside filtered results')
  assert.deepEqual(retained.findAll('BUTTON').map(el => el.textContent), ['Moonrise Default', 'Moonlit'])
  assert.equal(button('Moonlit').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Moonrise Default').getAttribute('aria-pressed'), 'false')
  await click('All · 1')
  assert.equal(copySearch(container).value, 'rise')
  assert.equal(copyResults(container), 'Matching copies · 1 / 3')
  await click('Selected only · 0')
  const clear = button('Clear filters')
  await act(async () => { clear.emit('click'); clear.emit('click') })
  assert.equal(copySearch(container).value, '')
  assert.equal(copySearch(container).ownerDocument.activeElement, copySearch(container))
  assertCopyFilters(container, [3, 1, 1])
  assert.deepEqual(profileChoices(container), original)
  assert.equal(copyResults(container), 'Matching copies · 3 / 3')
  await click('Default only · 1')
  await searchCopies(container, 'missing')
  assertCopyFilters(container, [0, 0, 0], 1)
  assert.equal(reads, initialReads)
  assert.deepEqual(state.posts, [])
  assert.equal(storage.get('quya.providerProfile:a'), 'balanced:1')
  state.respond = () => ({ ...job('new', 'queued'), ...manual, provider_profile_name: 'Moonlit' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, ...manual }]])
})

test('profile copy filters keep zero counts clickable on an empty account and exclude built-ins', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [], default_profile: { provider_profile: 'fast' } })
  await render()
  assertCopyFilters(container, [0, 0, 0])
  const zero = button('Default only · 0')
  await act(async () => { zero.emit('click'); zero.emit('click') })
  assertCopyFilters(container, [0, 0, 0], 1)
  assert.equal(copyResults(container), 'Matching copies · 0 / 0 · No saved copies yet.')
  await click('Clear filters')
  assertCopyFilters(container, [0, 0, 0])
  assert.notEqual(button('Clear search').getAttribute('disabled'), null)
  await click('Selected only · 0')
  assert.equal(button('Fast Default').getAttribute('aria-pressed'), 'true')
  await click('High quality')
  assertCopyFilters(container, [0, 0, 0], 2)
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [])
  state.respond = () => ({ ...job('new', 'queued'), provider_profile: 'high_quality' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, provider_profile: 'high_quality' }]])
})

test('profile copy filters follow translated names and distinguish no matches from no copies', async t => {
  const { render, state, click, container, language } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [firstFast, secondFast], default_profile: fastRef })
  await render()
  await searchCopies(container, 'fast')
  await click('Default only · 1')
  assertCopyFilters(container, [2, 1, 1], 1)
  assert.deepEqual(profileChoices(container), ['Fast', 'Balanced', 'High quality', 'Fast (copy) Default'])
  for (const [lang, labels, empty, clear] of [
    ['zh', ['按状态筛选副本', '全部', '仅默认', '仅当前已选'],
      '匹配副本 · 0 / 2 · 没有符合筛选条件的副本。清空筛选可查看全部副本。', '清空筛选'],
    ['zh-TW', ['依狀態篩選副本', '全部', '僅預設', '僅目前所選'],
      '符合的副本 · 0 / 2 · 沒有符合篩選條件的副本。清除篩選可查看全部副本。', '清除篩選'],
    ['zh-Hant', ['依狀態篩選副本', '全部', '僅預設', '僅目前所選'],
      '符合的副本 · 0 / 2 · 沒有符合篩選條件的副本。清除篩選可查看全部副本。', '清除篩選'],
  ]) {
    await language(lang)
    assert.equal(copySearch(container).value, 'fast')
    assertCopyFilters(container, [0, 0, 0], 1, labels)
    assert.equal(copyResults(container), empty)
    assert.equal(profileChoices(container).length, 4)
    await searchCopies(container, '副本')
    assertCopyFilters(container, [2, 1, 1], 1, labels)
    await click(labels[3] + ' · 1')
    await searchCopies(container, '副本 2')
    assertCopyFilters(container, [1, 0, 0], 2, labels)
    assert.equal(copyResults(container), empty)
    await click(clear)
    assertCopyFilters(container, [2, 1, 1], 0, labels)
    await click(labels[2] + ' · 1')
    await searchCopies(container, 'fast')
  }
  await language('en')
  assertCopyFilters(container, [2, 1, 1], 1)
  assert.deepEqual(state.posts, [])
})

test('profile copy filters honor the latest search and manual choice when a default receipt arrives late', async t => {
  const { render, state, click, button, container } = setup(t, [], { tree: true })
  state.nodes = []
  state.copies = () => ({ copies: [firstFast, secondFast], default_profile: { provider_profile: 'fast' } })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  assert.ok(copySearch(container).closest('FORM'))
  assertCopyFilters(container, [2, 0, 0])
  await click('Fast (copy)')
  await click('Set as default')
  await click('Fast (copy 2)')
  await click('Default only · 0')
  await searchCopies(container, '(copy)')
  assertCopyFilters(container, [1, 0, 0], 1)
  assert.match(copyResults(container), /0 \/ 2 · No copies match these filters/)
  assert.equal(button('Fast Default').getAttribute('aria-pressed'), 'false')
  await act(async () => pending.resolve(fastRef))
  assertCopyFilters(container, [1, 1, 0], 1)
  assert.equal(copyResults(container), 'Matching copies · 1 / 2')
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  await click('Selected only · 0')
  await searchCopies(container, 'copy 2')
  assertCopyFilters(container, [1, 0, 1], 2)
  assert.equal(copyResults(container), 'Matching copies · 1 / 2')
  assert.deepEqual(state.posts, [[defaultPath, fastRef]])
})

test('profile copy filters ignore a duplicate receipt after leaving and reopening the same account', async t => {
  const storage = profileStorage(t, 'balanced')
  const options = { noPreview: true, accountId: 'a' }
  const { render, state, click, button, container } = setup(t, [], options)
  state.copies = () => ({ copies: [namedFast('Dawn')], default_profile: fastRef })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Default only · 1')
  await click('Name A–Z')
  await searchCopies(container, 'dawn')
  const duplicate = button('Duplicate profile')
  await act(async () => { duplicate.emit('click'); duplicate.emit('click') })
  options.accountId = 'b'
  state.copies = () => [namedFast('Night')]
  await render()
  assertCopySort(container, 0)
  assertCopyFilters(container, [1, 0, 0])
  assert.equal(copySearch(container).value, '')
  await click('Night')
  await click('Name A–Z')
  options.accountId = 'a'
  state.copies = () => ({ copies: [namedFast('Dawn')], default_profile: fastRef })
  await render()
  assertCopySort(container, 0)
  await click('High quality')
  await click('Default and selected first')
  await click('Selected only · 0')
  await searchCopies(container, 'copy')
  await act(async () => pending.resolve(secondFast))
  assertCopySort(container, 2)
  assertCopyFilters(container, [0, 0, 0], 2)
  assert.equal(copySearch(container).value, 'copy')
  assert.match(copyResults(container), /0 \/ 1 · No copies match these filters/)
  assert.deepEqual(profileChoices(container), ['Fast', 'Balanced', 'High quality', 'Dawn Default'])
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile:a'), 'high_quality')
  assert.equal(storage.get('quya.providerProfile:b'), 'fast:1')
  assert.deepEqual(state.posts, [[duplicatePath, fastRef]])
})

test('profile copy filters reconcile a rename, a late duplicate and deletion without changing the filter', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [firstFast], default_profile: fastRef })
  await render()
  await click('Rename copy')
  await enterCopyName(container, 'Dawn')
  await click('Selected only · 1')
  await searchCopies(container, 'copy')
  state.respond = () => namedFast('Dawn')
  await click('Save name')
  assertCopyFilters(container, [0, 0, 0], 2)
  assert.deepEqual(profileChoices(container), ['Fast', 'Balanced', 'High quality', 'Dawn Default'])
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await click('Duplicate profile')
  await click('Balanced')
  await act(async () => pending.resolve(secondFast))
  assertCopyFilters(container, [1, 0, 0], 2)
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Created Fast \(copy 2\)\./)
  assert.deepEqual(profileChoices(container), ['Fast', 'Balanced', 'High quality', 'Dawn Default'])
  await click('Dawn Default')
  await click('Delete copy')
  await searchCopies(container, '')
  assertCopyFilters(container, [2, 1, 1], 2)
  state.respond = () => deletedFast
  await click('Confirm deletion')
  assertCopyFilters(container, [1, 0, 0], 2)
  assert.match(copyResults(container), /0 \/ 1 · No copies match these filters/)
  assert.deepEqual(profileChoices(container), ['Fast', 'Balanced', 'High quality'])
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts.map(([path]) => path), [renamePath, duplicatePath, deletePath])
})

test('profile copy search counts only matches and preserves the default, manual choice and submission', async t => {
  const storage = profileStorage(t, 'balanced')
  const { render, state, click, container, button } = setup(t, [], { noPreview: true, accountId: 'a' })
  const manual = { provider_profile: 'balanced', provider_profile_copy: 1 }
  let reads = 0
  state.copies = () => {
    reads++
    return { copies: [
      namedFast('Dawn'), { ...namedFast('Moon'), ...manual }, secondFast,
      { ...namedFast('Orbit [A]'), provider_profile: 'high_quality' },
    ], default_profile: fastRef }
  }
  await render()
  const initialReads = reads
  const choices = () => profileChoices(container)
  const initialChoices = choices()
  assert.equal(copyResults(container), 'Matching copies · 4 / 4')
  await click('Moon')
  await searchCopies(container, '  BiT [a]　')
  assert.equal(copyResults(container), 'Matching copies · 1 / 4')
  assert.ok(choices().includes('Orbit [A]'))
  assert.ok(!choices().includes('Fast (copy 2)'))
  await searchCopies(container, '   ')
  assert.deepEqual(choices(), initialChoices)
  await searchCopies(container, 'nothing')
  assert.equal(copyResults(container), 'Matching copies · 0 / 4 · No copies match your search.')
  assert.match(container.textContent, /Outside search results/)
  assert.doesNotMatch(container.textContent, /Orbit|Fast \(copy 2\)/)
  for (const label of ['Fast', 'Balanced', 'High quality', 'Dawn Default']) {
    assert.equal(button(label).getAttribute('aria-pressed'), 'false')
  }
  assert.equal(button('Moon').getAttribute('aria-pressed'), 'true')
  await click('Clear search')
  assert.equal(copySearch(container).value, '')
  assert.equal(copySearch(container).ownerDocument.activeElement, copySearch(container))
  assert.doesNotMatch(container.textContent, /Outside search results/)
  assert.deepEqual(choices(), initialChoices)
  assert.equal(copyResults(container), 'Matching copies · 4 / 4')
  await searchCopies(container, 'Orbit')
  assert.equal(reads, initialReads)
  assert.deepEqual(state.posts, [])
  assert.equal(storage.get('quya.providerProfile:a'), 'balanced:1')
  state.respond = () => ({ ...job('new', 'queued'), ...manual, provider_profile_name: 'Moon' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, ...manual }]])
})

test('profile copy search leaves the draft form alone and honors choices during a slow default change', async t => {
  const { render, state, container, click, button } = setup(t, [], { tree: true })
  state.nodes = []
  state.copies = () => ({ copies: [firstFast, secondFast, { ...namedFast('Sky'), provider_profile: 'balanced' }],
    default_profile: { provider_profile: 'balanced', provider_profile_copy: 1 } })
  await render()
  await searchCopies(container, 'copy')
  const input = copySearch(container)
  assert.ok(input.closest('FORM'))
  assert.ok(input.emit('keydown', { key: 'Enter' }).defaultPrevented)
  assert.ok(!input.emit('keydown', { key: 'Enter', isComposing: true }).defaultPrevented)
  assert.equal(copyResults(container), 'Matching copies · 2 / 3')
  assert.equal(button('Sky Default').getAttribute('aria-pressed'), 'true')
  await click('Fast (copy)')
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await click('Set as default')
  await click('Fast (copy 2)')
  await searchCopies(container, 'sky')
  await act(async () => pending.resolve(fastRef))
  assert.equal(copyResults(container), 'Matching copies · 1 / 3')
  assert.equal(button('Sky').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [[defaultPath, fastRef]])
})

test('profile copy search follows localized display names and excludes tier names and badges', async t => {
  const { render, state, container, click, language, button } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [namedFast('星光'), secondFast], default_profile: { provider_profile: 'fast' } })
  await render()
  assert.equal(copySearch(container).closest('LABEL').textContent, 'Search copies by name')
  await searchCopies(container, 'fast')
  assert.equal(copyResults(container), 'Matching copies · 1 / 2')
  assert.equal(button('Fast Default').getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(container.textContent, /星光/)
  for (const [lang, label, count, empty, clear] of [
    ['zh', '按名称搜索副本', '匹配副本', '没有匹配的副本。', '清空搜索'],
    ['zh-TW', '依名稱搜尋副本', '符合的副本', '沒有符合的副本。', '清除搜尋'],
    ['zh-Hant', '依名稱搜尋副本', '符合的副本', '沒有符合的副本。', '清除搜尋'],
  ]) {
    await language(lang)
    assert.equal(copySearch(container).closest('LABEL').textContent, label)
    assert.equal(copySearch(container).value, 'fast')
    assert.equal(copyResults(container), count + ' · 0 / 2 · ' + empty)
    await searchCopies(container, '副本 2')
    assert.equal(copyResults(container), count + ' · 1 / 2')
    assert.equal(button('快速（副本 2）').getAttribute('aria-pressed'), 'false')
    await searchCopies(container, '星')
    assert.equal(button('星光').getAttribute('aria-pressed'), 'false')
    assert.doesNotMatch(container.textContent, /快速（副本 2）/)
    await click(clear)
    assert.equal(copyResults(container), count + ' · 2 / 2')
    await searchCopies(container, 'fast')
  }
  await language('en')
  await searchCopies(container, 'default')
  assert.match(copyResults(container), /0 \/ 2/)
})

test('profile copy search tracks edits, duplicates and deletion without filtering name validation', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [firstFast, { ...namedFast('Night'), provider_profile: 'balanced' }],
    default_profile: fastRef })
  await render()
  await searchCopies(container, 'copy')
  await click('Rename copy')
  await enterCopyName(container, 'Night')
  await click('Save name')
  assert.match(container.textContent, /This name is taken/)
  assert.deepEqual(state.posts, [])
  await enterCopyName(container, 'Sunrise')
  state.respond = () => namedFast('Sunrise')
  await click('Save name')
  assert.match(copyResults(container), /0 \/ 2/)
  assert.equal(button('Sunrise Default').getAttribute('aria-pressed'), 'true')
  state.respond = () => secondFast
  await click('Duplicate profile')
  assert.match(copyResults(container), /1 \/ 3/)
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  await click('Delete copy')
  await searchCopies(container, 'Sun')
  state.respond = () => ({ ...deletedFast, provider_profile_copy: 2 })
  await click('Confirm deletion')
  assert.match(copyResults(container), /1 \/ 2/)
  assert.equal(button('Sunrise Default').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts.at(-1), [deletePath, { ...fastRef, provider_profile_copy: 2 }])
})

test('profile copy search resets across accounts and ignores a late reload for the same copy number', async t => {
  const options = { noPreview: true, accountId: 'a' }
  const { render, state, click, button, container } = setup(t, [], options)
  state.copies = () => [namedFast('Orbit A'), secondFast]
  await render()
  await searchCopies(container, 'Orbit A')
  await click('Orbit A')
  state.respond = () => ({ provider_profile: 'fast' })
  await click('Set as default')
  const pending = Promise.withResolvers()
  state.copies = () => pending.promise
  await click('Reload copies')
  await click('Name A–Z')
  await click('Default only · 0')
  assertCopyFilters(container, [1, 0, 1], 1)
  options.accountId = 'b'
  state.copies = () => ({ copies: [namedFast('Moon B')], default_profile: fastRef })
  await render()
  assertCopySort(container, 0)
  assertCopyFilters(container, [1, 1, 1])
  await click('Default and selected first')
  await click('Selected only · 1')
  await act(async () => pending.resolve({ copies: [namedFast('Orbit A'), secondFast], default_profile: fastRef }))
  assertCopySort(container, 2)
  assertCopyFilters(container, [1, 1, 1], 2)
  assert.equal(copySearch(container).value, '')
  assert.equal(copyResults(container), 'Matching copies · 1 / 1')
  await searchCopies(container, 'orbit')
  assert.match(copyResults(container), /0 \/ 1/)
  assert.equal(button('Moon B Default').getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(container.textContent, /Orbit A|Fast \(copy 2\)/)
})

test('profile copy search distinguishes an empty account from loading and failed reads', async t => {
  const { render, state, click, container } = setup(t, [], { noPreview: true })
  const pending = Promise.withResolvers()
  state.copies = () => pending.promise
  await render()
  assert.doesNotMatch(container.textContent, /Matching copies|No saved copies|Filter copies by status|Sort copies/)
  await act(async () => pending.resolve({ copies: [firstFast, firstFast] }))
  assert.match(container.textContent, /Saved copies are unavailable/)
  assert.doesNotMatch(container.textContent, /Matching copies|No saved copies|Filter copies by status|Sort copies/)
  state.copies = () => []
  await click('Reload copies')
  assertCopySort(container, 0)
  assert.equal(copyResults(container), 'Matching copies · 0 / 0 · No saved copies yet.')
})

function copySearchWorkspace(t, respond) {
  const view = mount(t)
  const writes = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    if (options.method === 'POST') writes.push([path, JSON.parse(options.body)])
    return respond(path)
  })
  return { ...view, writes, render: () => view.render(h(ProfileWorkspace)) }
}

test('profile copy search keeps a confirmed empty list searchable during a slow or failed reload', async t => {
  const { render, click, container, state, language } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [] })
  await render()
  await searchCopies(container, 'moon')
  state.respond = () => { throw new TypeError() }
  await click('Duplicate profile')
  const pending = Promise.withResolvers()
  state.copies = () => pending.promise
  await click('Reload copies')
  assert.equal(copySearch(container).value, 'moon')
  assert.match(copyResults(container), /0 \/ 0/)
  await click('Clear search')
  await act(async () => pending.reject(new TypeError()))
  assert.equal(copySearch(container).value, '')
  assert.match(container.textContent, /Results and counts use the last confirmed list/)
  await language('zh')
  assert.match(container.textContent, /搜索结果和计数沿用上次确认的列表/)
  await language('zh-TW')
  assert.match(container.textContent, /搜尋結果和計數沿用上次確認的清單/)
  await searchCopies(container, 'morning')
  state.copies = () => [namedFast('Morning')]
  await click('重新載入副本')
  assert.equal(copyResults(container), '符合的副本 · 1 / 1')
  assert.doesNotMatch(container.textContent, /上次確認的清單/)
  assert.deepEqual(state.posts, [[duplicatePath, { provider_profile: 'balanced' }]])
})

test('profile copy search keeps zero counts on a late HTTP 202 duplicate and counts a confirmed HTTP 201 once', async t => {
  const pending = Promise.withResolvers()
  let receipt = pending.promise
  const { render, click, button, container, writes } = copySearchWorkspace(t, path => {
    if (path === copiesPath) return Response.json({ copies: [], default_profile: { provider_profile: 'fast' } })
    assert.equal(path, duplicatePath)
    return receipt
  })
  await render()
  await searchCopies(container, 'Fast')
  const duplicate = button('Duplicate profile')
  await act(async () => { duplicate.emit('click'); duplicate.emit('click') })
  await click('Balanced')
  await searchCopies(container, 'copy 2')
  await click('Default and selected first')
  await click('Selected only · 0')
  await act(async () => pending.resolve(Response.json(secondFast, { status: 202 })))
  assertCopySort(container, 2)
  assertCopyFilters(container, [0, 0, 0], 2)
  assert.equal(copyResults(container), 'Matching copies · 0 / 0 · No saved copies yet.')
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Could not confirm the copy/)
  await click('Reload copies')
  assert.deepEqual(writes, [[duplicatePath, { provider_profile: 'fast' }]])
  assertCopyFilters(container, [0, 0, 0], 2)
  assert.equal(copySearch(container).value, 'copy 2')
  await click('Fast Default')
  receipt = Response.json(secondFast, { status: 201 })
  await click('Duplicate profile')
  assertCopySort(container, 2)
  assertCopyFilters(container, [1, 0, 1], 2)
  assert.equal(copyResults(container), 'Matching copies · 1 / 1')
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  assert.equal(writes.length, 2)
})

test('profile copy search ignores a partial rename and reload without losing the filter or manual choice', async t => {
  const pending = Promise.withResolvers()
  let listStatus = 200
  let receipt = pending.promise
  const list = { copies: [namedFast('Evening'), secondFast], default_profile: fastRef }
  const { render, click, button, container, writes } = copySearchWorkspace(t, path => {
    if (path === copiesPath) return Response.json(listStatus === 206 ? [] : list, { status: listStatus })
    assert.equal(path, renamePath)
    return receipt
  })
  await render()
  await searchCopies(container, 'eve')
  await click('Rename copy')
  await enterCopyName(container, 'Morning')
  await click('Save name')
  await click('High quality')
  await click('Name A–Z')
  await searchCopies(container, 'morn')
  await act(async () => pending.resolve(Response.json(namedFast('Morning'), { status: 206 })))
  assert.equal(copyResults(container), 'Matching copies · 0 / 2 · No copies match your search.')
  assert.equal(button('Evening Default').getAttribute('aria-pressed'), 'false')
  assert.match(container.textContent, /Could not confirm the new name/)
  await click('Default only · 0')
  listStatus = 206
  await click('Reload copies')
  assert.match(container.textContent, /Could not reload copies. Results and counts use the last confirmed list/)
  assertCopySort(container, 1)
  assert.match(copyResults(container), /0 \/ 2/)
  assertCopyFilters(container, [0, 0, 0], 1)
  listStatus = 200
  list.copies[0] = namedFast('Morning')
  await click('Reload copies')
  assert.equal(copySearch(container).value, 'morn')
  assertCopyFilters(container, [1, 1, 0], 1)
  assert.equal(copyResults(container), 'Matching copies · 1 / 2')
  assert.equal(button('Morning Default').getAttribute('aria-pressed'), 'false')
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(writes, [[renamePath, { ...fastRef, name: 'Morning' }]])
  await click('Clear filters')
  assertCopySort(container, 1)
  assert.deepEqual(profileChoices(container).slice(3), ['Fast (copy 2)', 'Morning Default'])
  await click('Original order')
  assert.deepEqual(profileChoices(container).slice(3), ['Morning Default', 'Fast (copy 2)'])
  await searchCopies(container, 'morn')
  await click('Default only · 1')
  await click('Morning Default')
  await click('Rename copy')
  await enterCopyName(container, 'Noon')
  receipt = Response.json(namedFast('Noon'), { status: 200 })
  await click('Save name')
  assert.match(copyResults(container), /0 \/ 2/)
  assert.equal(button('Noon Default').getAttribute('aria-pressed'), 'true')
})

test('profile copy search handles repeated clears and a late deletion of the last copy in all languages', async t => {
  const { render, state, click, button, container, language } = setup(t, [], { noPreview: true })
  const pending = Promise.withResolvers()
  state.copies = () => ({ copies: [firstFast], default_profile: fastRef })
  state.respond = () => pending.promise
  await render()
  await searchCopies(container, 'missing')
  assert.equal(container.findAll('BUTTON').filter(el => el.textContent === 'Fast (copy) Default').length, 1)
  await click('Delete copy')
  await click('Confirm deletion')
  const clear = button('Clear search')
  await act(async () => { clear.emit('click'); clear.emit('click') })
  assert.notEqual(clear.getAttribute('disabled'), null)
  assert.equal(copyResults(container), 'Matching copies · 1 / 1')
  await searchCopies(container, 'copy')
  await click('Balanced')
  await act(async () => pending.resolve(deletedFast))
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assertNoDefaultBadge(container)
  assert.doesNotMatch(container.textContent, /Outside search results/)
  for (const [lang, message] of [
    ['en', 'Matching copies · 0 / 0 · No saved copies yet.'],
    ['zh', '匹配副本 · 0 / 0 · 还没有保存的副本。'],
    ['zh-TW', '符合的副本 · 0 / 0 · 尚未儲存任何副本。'],
  ]) {
    await language(lang)
    assert.equal(copySearch(container).value, 'copy')
    assert.equal(copyResults(container), message)
  }
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('default profile switches from a built-in to a copy, localizes and survives a browser override', async t => {
  const storage = profileStorage(t, 'balanced')
  const options = { noPreview: true, accountId: 'a' }
  const panel = setup(t, [], options)
  const { state, click, button, container, language } = panel
  const list = { copies: [namedFast('Orbit $&'), secondFast] }
  state.copies = () => list
  state.respond = path => {
    assert.equal(path, defaultPath)
    list.default_profile = state.posts.at(-1)[1]
    return list.default_profile
  }
  await panel.render()
  await click('High quality')
  await click('Set as default')
  assert.equal(button('High quality Default').getAttribute('aria-pressed'), 'true')
  assert.notEqual(button('Set as default').getAttribute('disabled'), null)
  await click('Orbit $&')
  assert.equal(button('High quality Default').getAttribute('aria-pressed'), 'false')
  await click('Set as default')
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Orbit $& Default').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /New previews will use “Orbit \$&”/)
  assert.deepEqual(state.posts, [[defaultPath, { provider_profile: 'high_quality' }], [defaultPath, fastRef]])
  for (const [lang, badge, label] of [
    ['zh', '默认', '设为默认档位'], ['zh-TW', '預設', '設為預設檔位'], ['zh-Hant', '預設', '設為預設檔位'],
  ]) {
    await language(lang)
    assert.equal(button('Orbit $& ' + badge).getAttribute('aria-pressed'), 'true')
    assert.notEqual(button(label).getAttribute('disabled'), null)
  }
  await language('en')
  await click('Balanced')
  state.respond = () => ({ ...job('manual', 'queued'), provider_profile: 'balanced' })
  await click('Generate preview')
  assert.deepEqual(state.posts.at(-1), [base, { draft_id: draft.id, revision: 2, provider_profile: 'balanced' }])
  assert.equal(storage.get('quya.providerProfile:a'), 'balanced')
  const next = setup(t, [], options)
  next.state.copies = () => list
  next.state.respond = () => ({ ...job('auto', 'queued'), ...fastRef, provider_profile_name: 'Orbit $&' })
  await next.render()
  assert.equal(next.button('Orbit $& Default').getAttribute('aria-pressed'), 'true')
  await next.click('Generate preview')
  assert.deepEqual(next.state.posts, [[base, { draft_id: draft.id, revision: 2, ...fastRef }]])
  assert.match(next.container.textContent, /Task profile · Orbit \$&/)
})

test('default profile clears on confirmed deletion without marking the fallback or sending a stale number', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [firstFast, secondFast], default_profile: fastRef })
  state.respond = () => deletedFast
  await render()
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'true')
  await click('Delete copy')
  assert.match(container.textContent, /without a default profile/)
  await click('Confirm deletion')
  assertNoDefaultBadge(container)
  assert.doesNotMatch(container.textContent, /without a default profile|Could not/)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Set as default').getAttribute('disabled'), null)
  state.respond = () => ({ ...job('fresh', 'queued'), provider_profile: 'fast' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[deletePath, fastRef], [base, {
    draft_id: draft.id, revision: 2, provider_profile: 'fast',
  }]])
})

test('default profile follows rename and stays on the original after duplicating and deleting a different copy', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [firstFast], default_profile: fastRef })
  await render()
  await click('Rename copy')
  await enterCopyName(container, 'Orbit')
  state.respond = () => namedFast('Orbit')
  await click('Save name')
  assert.equal(button('Orbit Default').getAttribute('aria-pressed'), 'true')
  state.respond = () => secondFast
  await click('Duplicate profile')
  assert.equal(button('Orbit Default').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  await click('Delete copy')
  assert.doesNotMatch(container.textContent, /without a default profile/)
  state.respond = () => ({ ...deletedFast, provider_profile_copy: 2 })
  await click('Confirm deletion')
  assert.equal(button('Orbit Default').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [
    [renamePath, { ...fastRef, name: 'Orbit' }], [duplicatePath, fastRef],
    [deletePath, { ...fastRef, provider_profile_copy: 2 }],
  ])
})

test('default profile never changes the frozen identity of a retry', async t => {
  const failed = { ...job('current', 'failed'), ...fastRef, provider_profile_name: 'Original' }
  const { render, state, click, button, container } = setup(t, [failed])
  state.copies = () => ({ copies: [], default_profile: { provider_profile: 'high_quality' } })
  await render()
  assert.equal(button('High quality Default').getAttribute('aria-pressed'), 'true')
  await click('Selected only · 0')
  await searchCopies(container, 'Original')
  await click('Default and selected first')
  assertCopySort(container, 2)
  assertCopyFilters(container, [0, 0, 0], 2)
  assert.equal(copyResults(container), 'Matching copies · 0 / 0 · No saved copies yet.')
  assert.match(container.textContent, /Task profile · Original/)
  state.respond = () => ({ ...job('second', 'queued'), ...fastRef, provider_profile_name: 'Original' })
  await click('Retry generation')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: draft.revision, retry_of: 'current', ...fastRef }]])
})

test('default profile honors later choices during a slow list and a slow save', async t => {
  const { render, state, click, button } = setup(t, [], { noPreview: true })
  const load = Promise.withResolvers()
  state.copies = () => load.promise
  await render()
  assert.notEqual(button('Generate preview').getAttribute('disabled'), null)
  await click('High quality')
  assert.equal(button('Generate preview').getAttribute('disabled'), null)
  await act(async () => load.resolve({ copies: [firstFast], default_profile: fastRef }))
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'false')
  const save = Promise.withResolvers()
  state.respond = () => save.promise
  await click('Set as default')
  assert.notEqual(button('Setting default…').getAttribute('disabled'), null)
  await click('Balanced')
  await act(async () => save.resolve({ provider_profile: 'high_quality' }))
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.equal(button('High quality Default').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(state.posts, [[defaultPath, { provider_profile: 'high_quality' }]])
})

test('default profile ignores mismatched receipts, reloads read-only and preserves later manual choices', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  const list = { copies: [firstFast, secondFast], default_profile: { provider_profile: 'balanced' } }
  state.copies = () => list
  state.respond = () => ({ ...fastRef, provider_profile_copy: 2 })
  await render()
  await click('Fast (copy)')
  await click('Set as default')
  assert.match(container.textContent, /Could not confirm the default/)
  assert.equal(button('Balanced Default').getAttribute('aria-pressed'), 'false')
  await click('High quality')
  list.default_profile = fastRef
  await click('Reload copies')
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'false')
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [[defaultPath, fastRef]])
})

test('default profile and outstanding requests are isolated across account switches with matching ordinals', async t => {
  const options = { noPreview: true, accountId: 'a' }
  const { render, state, click, button, container } = setup(t, [], options)
  state.copies = () => ({ copies: [namedFast('Orbit A')], default_profile: fastRef })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Fast')
  await click('Set as default')
  options.accountId = 'b'
  state.copies = () => ({ copies: [namedFast('Orbit B')] })
  await render()
  await act(async () => pending.resolve({ provider_profile: 'fast' }))
  assertNoDefaultBadge(container)
  assert.doesNotMatch(container.textContent, /Orbit A|New previews will use/)
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Orbit B').getAttribute('aria-pressed'), 'false')
})

test('default profile rejects unconfirmed copy references and accepts a repair from an older list', async t => {
  const { render, state, click, container, button } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [secondFast], default_profile: fastRef })
  await render()
  assert.match(container.textContent, /Saved copies are unavailable/)
  assert.notEqual(button('Set as default').getAttribute('disabled'), null)
  state.copies = () => [firstFast]
  await click('Reload copies')
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Set as default').getAttribute('disabled'), null)
  assert.deepEqual(state.posts, [])
})

test('delete copy requires a second action, supports cancellation and dismisses when the choice changes', async t => {
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true })
  state.copies = () => [namedFast('Night $&'), secondFast]
  const present = text => container.findAll('BUTTON').some(b => b.textContent === text)
  await render()
  for (const tier of ['Balanced', 'Fast', 'High quality']) {
    await click(tier)
    assert.equal(present('Delete copy'), false)
  }
  await click('Night $&')
  await click('Delete copy')
  assert.match(container.textContent, /Permanently delete “Night \$&”\?/)
  assert.notEqual(button('Duplicate profile').getAttribute('disabled'), null)
  assert.equal(present('Rename copy'), false)
  await click('Cancel')
  assert.equal(present('Confirm deletion'), false)
  await click('Delete copy')
  await act(async () => button('Confirm deletion').emit('keydown', { key: 'Escape' }))
  assert.equal(present('Confirm deletion'), false)
  await click('Delete copy')
  await click('Fast (copy 2)')
  assert.equal(present('Confirm deletion'), false)
  await click('Rename copy')
  assert.equal(present('Delete copy'), false)
  await click('Cancel')
  await language('zh')
  await click('删除副本')
  assert.match(container.textContent, /确定要永久删除「快速（副本 2）」/)
  await language('zh-Hant')
  assert.match(container.textContent, /確定要永久刪除「快速（副本 2）」/)
  await click('取消')
  assert.equal(button('刪除副本').getAttribute('disabled'), null)
  assert.deepEqual(state.posts, [])
})

test('delete copy removes only its reference, persists the matching built-in and submits without the number', async t => {
  const storage = profileStorage(t, 'balanced')
  storage.set('quya.providerProfile:b', 'fast:1')
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true, accountId: 'a' })
  state.copies = () => [namedFast('Moon $&'), secondFast, { ...namedFast('Day'), provider_profile: 'balanced' }]
  state.respond = () => deletedFast
  await render()
  await click('Moon $&')
  await click('Delete copy')
  assert.deepEqual(state.posts, [])
  await click('Confirm deletion')
  assert.match(container.textContent, /Deleted “Moon \$&”\./)
  assert.equal(container.findAll('BUTTON').some(b => ['Moon $&', 'Delete copy'].includes(b.textContent)), false)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  for (const label of ['Fast (copy 2)', 'Day']) assert.equal(button(label).getAttribute('aria-pressed'), 'false')
  assert.equal(storage.get('quya.providerProfile:a'), 'fast')
  assert.equal(storage.get('quya.providerProfile:b'), 'fast:1')
  assert.equal(storage.get('quya.providerProfile'), 'balanced')
  await language('zh')
  assert.match(container.textContent, /已删除「Moon \$&」。/)
  await language('zh-TW')
  assert.match(container.textContent, /已刪除「Moon \$&」。/)
  state.respond = () => ({ ...job('fresh', 'queued'), provider_profile: 'fast' })
  await click('生成試聽')
  assert.deepEqual(state.posts, [
    [deletePath, fastRef], [base, { draft_id: draft.id, revision: 2, provider_profile: 'fast' }],
  ])
})

test('delete copy ignores double confirmation and a late receipt respects a later choice and other accounts', async t => {
  const pending = Promise.withResolvers()
  const storage = profileStorage(t)
  const a = setup(t, [], { noPreview: true, accountId: 'a' })
  a.state.copies = () => [firstFast, secondFast]
  a.state.respond = () => pending.promise
  await a.render()
  await a.click('Fast (copy)')
  await a.click('Delete copy')
  const confirm = a.button('Confirm deletion')
  await act(async () => { confirm.emit('click'); confirm.emit('click') })
  assert.notEqual(a.button('Deleting…').getAttribute('disabled'), null)
  await a.click('Fast (copy 2)')
  const b = setup(t, [], { noPreview: true, accountId: 'b' })
  b.state.copies = () => [firstFast]
  await b.render()
  await b.click('Fast (copy)')
  await act(async () => pending.resolve(deletedFast))
  assert.equal(a.button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  assert.equal(a.container.findAll('BUTTON').some(item => item.textContent === 'Fast (copy)'), false)
  assert.equal(b.button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile:a'), 'fast:2')
  assert.equal(storage.get('quya.providerProfile:b'), 'fast:1')
  assert.deepEqual(a.state.posts, [[deletePath, fastRef]])
  assert.deepEqual(b.state.posts, [])
})

test('delete copy cannot carry an open confirmation or a pending receipt across accounts in one panel', async t => {
  const storage = profileStorage(t)
  const options = { noPreview: true, accountId: 'a' }
  const { state, render, click, container, button } = setup(t, [], options)
  const pending = Promise.withResolvers()
  state.copies = () => [namedFast(options.accountId === 'a' ? 'First label' : 'Second label')]
  state.respond = () => pending.promise
  await render()
  await click('First label')
  await click('Delete copy')
  options.accountId = 'b'
  await render()
  assert.doesNotMatch(container.textContent, /First label|Confirm deletion/)
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  await click('Second label')
  assert.deepEqual(state.posts, [])
  options.accountId = 'a'
  await render()
  assert.equal(button('First label').getAttribute('aria-pressed'), 'true')
  await click('Delete copy')
  await click('Confirm deletion')
  options.accountId = 'b'
  await render()
  await act(async () => pending.resolve(deletedFast))
  assert.doesNotMatch(container.textContent, /First label|Deleted|Reload copies/)
  assert.equal(button('Second label').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile:b'), 'fast:1')
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy fallback does not overwrite a newer choice saved by another tab', async t => {
  const storage = profileStorage(t)
  const key = 'quya.providerProfile:a'
  storage.set(key, 'fast:1')
  const pending = Promise.withResolvers()
  const { state, render, click, button } = setup(t, [], { noPreview: true, accountId: 'a' })
  state.copies = () => [firstFast, secondFast]
  state.respond = () => pending.promise
  await render()
  await click('Delete copy')
  await click('Confirm deletion')
  storage.set(key, 'fast:2')
  await act(async () => pending.resolve(deletedFast))
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get(key), 'fast:2')
  await click('Balanced')
  assert.equal(storage.get(key), 'balanced')
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy rejects incomplete or mismatched receipts and checks the list before another confirmation', async t => {
  const { render, state, container, click, button } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast, secondFast]
  await render()
  await click('Fast (copy)')
  const reads = []
  state.copies = (_signal, method) => { reads.push(method); return [firstFast, secondFast] }
  for (const response of [null, fastRef, { ...deletedFast, deleted: false },
    { ...deletedFast, provider_profile: 'balanced' }, { ...deletedFast, provider_profile_copy: 2 },
    { ...deletedFast, provider_profile_copy: '1' }]) {
    state.respond = () => response
    await click('Delete copy')
    await click('Confirm deletion')
    assert.match(container.textContent, /Could not confirm deletion/)
    assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
    assert.notEqual(button('Delete copy').getAttribute('disabled'), null)
    assert.equal(reads.length, state.posts.length - 1)
    await click('Reload copies')
    assert.doesNotMatch(container.textContent, /Confirm deletion|Could not confirm deletion/)
    assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
    assert.equal(reads.length, state.posts.length)
  }
  assert.deepEqual(reads, Array(6).fill('GET'))
  assert.deepEqual(state.posts, Array(6).fill([deletePath, fastRef]))
})

test('delete copy blocks fresh submissions only for the uncertain reference until a valid list arrives', async t => {
  const pending = Promise.withResolvers()
  const { render, state, click, button } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast, secondFast]
  state.respond = () => pending.promise
  const check = blocked => {
    for (const text of ['Generate preview', 'Simulate one failure']) {
      assert.equal(button(text).getAttribute('disabled') !== null, blocked, text)
    }
  }
  await render()
  await click('Fast (copy)')
  await click('Delete copy')
  await click('Confirm deletion')
  check(true)
  await click('Fast (copy 2)')
  check(false)
  await click('Fast (copy)')
  await act(async () => pending.reject(new TypeError()))
  check(true)
  state.copies = () => null
  await click('Reload copies')
  check(true)
  await click('Balanced')
  check(false)
  await click('Fast (copy)')
  state.copies = () => [firstFast]
  await click('Reload copies')
  check(false)
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy in another tab clears a stale stored number only after the first confirmed list', async t => {
  const storage = profileStorage(t)
  storage.set('quya.providerProfile:a', 'high_quality:3')
  const { render, state, button, click } = setup(t, [], { noPreview: true, accountId: 'a' })
  state.copies = () => { throw new TypeError() }
  await render()
  assert.equal(storage.get('quya.providerProfile:a'), 'high_quality:3')
  state.copies = () => [firstFast]
  await click('Reload copies')
  assert.equal(storage.get('quya.providerProfile:a'), 'high_quality')
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [])
})

test('delete copy recovers a lost response across a bad list and a valid GET without resending', async t => {
  const storage = profileStorage(t, 'fast:1')
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast]
  state.respond = () => { throw new TypeError() }
  await render()
  const reads = []
  state.copies = (_signal, method) => { reads.push(method); return [secondFast, secondFast] }
  await language('zh')
  await click('删除副本')
  await click('确认删除')
  assert.match(container.textContent, /无法确认是否已删除/)
  assert.deepEqual(reads, [])
  await language('zh-TW')
  assert.match(container.textContent, /無法確認是否已刪除/)
  await click('重新載入副本')
  assert.match(container.textContent, /暫時無法載入副本/)
  assert.equal(button('快速（副本）').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile'), 'fast:1')
  state.copies = (_signal, method) => { reads.push(method); return [secondFast] }
  await click('重新載入副本')
  assert.equal(button('快速').getAttribute('aria-pressed'), 'true')
  assert.equal(button('快速（副本 2）').getAttribute('aria-pressed'), 'false')
  assert.equal(storage.get('quya.providerProfile'), 'fast')
  assert.doesNotMatch(container.textContent, /無法確認|暫時無法|快速（副本）|重新載入副本/)
  assert.deepEqual(reads, ['GET', 'GET'])
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy recovery honors a changed selection while the read is pending', async t => {
  const storage = profileStorage(t, 'fast:1')
  const pending = Promise.withResolvers()
  const { render, state, click, button } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast]
  state.respond = () => { throw new TypeError() }
  await render()
  await click('Delete copy')
  await click('Confirm deletion')
  state.copies = () => pending.promise
  await click('Reload copies')
  await click('High quality')
  await act(async () => pending.resolve([]))
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile'), 'high_quality')
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy during a queued preview keeps the stream, named snapshot and older numbered label', async t => {
  const active = { ...job('current', 'queued'), ...fastRef, provider_profile_name: 'Dawn' }
  const older = { ...job('old', 'succeeded', 1), ...fastRef, version_number: 2 }
  const { render, state, click, container, button, language } = setup(t, [active, older])
  state.copies = () => [namedFast('Noon')]
  state.respond = () => deletedFast
  await render()
  const stream = state.streams.at(-1)
  await click('Noon')
  await click('Delete copy')
  await click('Confirm deletion')
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(state.streams.at(-1), stream)
  assert.equal(stream.signal.aborted, false)
  await act(async () => stream.send({ job_id: 'current', status: 'running', attempts: 1 }))
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '2')
  assert.match(container.textContent, /Task profile · Dawn/)
  await language('zh-TW')
  const [named, numbered] = container.findAll('ARTICLE')
  assert.match(named.textContent, /模擬供應商 · Dawn/)
  assert.match(numbered.textContent, /模擬供應商 · 快速（副本）/)
  assert.doesNotMatch(numbered.textContent, /Dawn|Noon/)
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy keeps submitted snapshots in partial detail, history and retry', async t => {
  const detail = { ...job('current', 'failed'), ...fastRef, error_code: 'simulated_failure' }
  const row = { ...detail, provider_profile_name: 'Frozen' }
  const { render, state, container, click, button } = setup(t, [row])
  state.detail = () => detail
  state.copies = () => [namedFast('Today')]
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Today')
  await click('Delete copy')
  await click('Confirm deletion')
  assert.equal(button('Retry generation').getAttribute('disabled'), null)
  await act(async () => pending.resolve(deletedFast))
  assert.match(container.textContent, /Task profile · Frozen/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Frozen/)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  state.respond = () => {
    state.rows = [{ ...job('retry', 'queued'), ...fastRef, provider_profile_name: 'Frozen' }, row]
    return state.rows[0]
  }
  await click('Retry generation')
  assert.deepEqual(state.posts, [
    [deletePath, fastRef], [base, { draft_id: draft.id, revision: 2, retry_of: 'current', ...fastRef }],
  ])
  assert.match(container.textContent, /Task profile · Frozen/)
  assert.deepEqual(container.findAll('ARTICLE').map(item => item.textContent.includes('Frozen')), [true, true])
})

test('delete copy preserves the replay snapshot independently of the next preview choice', async t => {
  const source = { ...job('old', 'succeeded', 1), ...fastRef, provider_profile_name: 'Dawn', version_number: 2 }
  const { render, state, container, click, button } = setup(t, [source], { noPreview: true })
  state.copies = () => [namedFast('Dawn')]
  state.respond = () => deletedFast
  await render()
  await click('Dawn')
  await click('Delete copy')
  await click('Confirm deletion')
  await click('Balanced')
  state.respond = () => {
    state.rows = [{ ...job('replay', 'queued', 1), ...fastRef, provider_profile_name: 'Dawn' }, source]
    return state.rows[0]
  }
  await click('Replay parameters · Revision 1')
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Task profile · Dawn/)
  assert.deepEqual(container.findAll('ARTICLE').map(item => item.textContent.includes('Dawn')), [true, true])
  assert.deepEqual(state.posts, [[deletePath, fastRef], [base + '/old/replay', undefined]])
})

function ProfileWorkspace({ setSession = assert.fail }) {
  const api = useWorkspaceApi({ session: {}, setSession })
  return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
}

test('default profile requires HTTP 200 and reconciles an unavailable copy without repeating the write', async t => {
  const { render, click, container, button } = mount(t)
  let status = 202
  let missing = false
  const writes = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    if (path === copiesPath) return Response.json({ copies: missing ? [] : [firstFast] })
    writes.push([path, options.method, options.redirect, JSON.parse(options.body)])
    const code = missing ? 'profile_copy_not_found' : 'not_found'
    return Response.json(status === 404 ? { error: { code } } : fastRef, { status })
  })
  await render(h(ProfileWorkspace))
  await click('Fast (copy)')
  await click('Set as default')
  assert.match(container.textContent, /Could not confirm the default/)
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  await click('Reload copies')
  status = 404
  await click('Set as default')
  assert.match(container.textContent, /Could not confirm the default/)
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  await click('Reload copies')
  missing = true
  await click('Set as default')
  assert.match(container.textContent, /not found in your account/)
  assert.doesNotMatch(container.textContent, /Fast \(copy\)/)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  await click('Reload copies')
  assertNoDefaultBadge(container)
  assert.doesNotMatch(container.textContent, /Fast \(copy\)|not found in your account/)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(writes, Array(3).fill([defaultPath, 'POST', 'error', fastRef]))
})

test('default profile keeps a later selection and the old badge when a missing copy is confirmed', async t => {
  const { render, click, container, button } = mount(t)
  const pending = Promise.withResolvers()
  const writes = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    if (path === copiesPath) return Response.json({ copies: [firstFast, secondFast], default_profile: fastRef })
    writes.push([path, JSON.parse(options.body)])
    if (path === defaultPath) return pending.promise
    return Response.json({ ...job('fresh', 'queued'), provider_profile: 'balanced' })
  })
  await render(h(ProfileWorkspace))
  await click('Fast (copy 2)')
  await click('Set as default')
  await click('Balanced')
  await act(async () => pending.resolve(Response.json({ error: { code: 'profile_copy_not_found' } }, { status: 404 })))
  assert.match(container.textContent, /not found in your account/)
  assert.doesNotMatch(container.textContent, /Fast \(copy 2\)/)
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  await click('Generate preview')
  assert.deepEqual(writes, [
    [defaultPath, { ...fastRef, provider_profile_copy: 2 }],
    [base, { draft_id: draft.id, revision: 2, provider_profile: 'balanced' }],
  ])
})

test('default profile clears after a lost delete receipt and a complete read, without repeating the write', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  state.copies = () => ({ copies: [firstFast], default_profile: fastRef })
  state.respond = () => { throw new TypeError('Lost receipt') }
  await render()
  await click('Delete copy')
  await click('Confirm deletion')
  assert.notEqual(button('Generate preview').getAttribute('disabled'), null)
  state.copies = () => ({ copies: [], default_profile: fastRef })
  await click('Reload copies')
  assert.equal(button('Fast (copy) Default').getAttribute('aria-pressed'), 'true')
  assert.notEqual(button('Generate preview').getAttribute('disabled'), null)
  state.copies = () => ({ copies: [] })
  await click('Reload copies')
  assertNoDefaultBadge(container)
  assert.doesNotMatch(container.textContent, /Fast \(copy\)/)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Generate preview').getAttribute('disabled'), null)
  assert.deepEqual(state.posts, [[deletePath, fastRef]])
})

test('delete copy treats a generic 404 as unconfirmed and identifies the target after switching', async t => {
  const { render, click, container, button } = mount(t)
  const pending = Promise.withResolvers()
  const posts = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([namedFast('Original'), secondFast])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    posts.push([path, options.method, JSON.parse(options.body)])
    return pending.promise
  })
  await render(h(ProfileWorkspace))
  await click('Original')
  await click('Delete copy')
  await click('Confirm deletion')
  await click('Fast (copy 2)')
  await act(async () => pending.resolve(Response.json({ error: { code: 'not_found' } }, { status: 404 })))
  const alert = container.findAll('P').find(p => p.getAttribute('role') === 'alert')
  assert.match(alert.textContent, /Could not confirm deletion/)
  assert.match(alert.textContent, /Original/)
  assert.doesNotMatch(container.textContent, /not found in your account/)
  await click('Reload copies')
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(posts, [[deletePath, 'POST', fastRef]])
})

test('delete copy requires a final 200 receipt and a full 200 list to reconcile', async t => {
  const storage = profileStorage(t, 'fast:1')
  const { render, click, container, button } = mount(t)
  const requests = []
  let listStatus = 200
  let copies = [firstFast]
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    requests.push([path, options.method ?? 'GET', options.redirect])
    if (path === copiesPath) return Response.json(copies, { status: listStatus })
    return Response.json(deletedFast, { status: 202 })
  })
  await render(h(ProfileWorkspace))
  requests.length = 0
  await click('Delete copy')
  await click('Confirm deletion')
  assert.match(container.textContent, /Could not confirm deletion/)
  copies = []
  listStatus = 206
  await click('Reload copies')
  assert.match(container.textContent, /Could not reload copies. Results and counts use the last confirmed list/)
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  assert.notEqual(button('Generate preview').getAttribute('disabled'), null)
  assert.equal(storage.get('quya.providerProfile'), 'fast:1')
  listStatus = 200
  await click('Reload copies')
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile'), 'fast')
  assert.deepEqual(requests, [
    [deletePath, 'POST', 'error'], [copiesPath, 'GET', undefined], [copiesPath, 'GET', undefined],
  ])
})

test('delete copy reports a missing reference and never resends after session renewal', async t => {
  profileStorage(t)
  const { render, click, container, button } = mount(t)
  const posts = []
  const reads = []
  let status = 401
  let copies = [firstFast]
  let renewed = 0
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) { reads.push(options.method ?? 'GET'); return Response.json(copies) }
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    if (path === '/api/auth/refresh') return Response.json({
      user: { id: 'a', email: 'a@example.invalid', display_name: 'Test' },
      access_token: 'synthetic', refresh_token: 'synthetic',
    })
    posts.push([path, options.method, JSON.parse(options.body)])
    return Response.json({ error: { code: status === 401 ? 'unauthorized' : 'profile_copy_not_found' } }, { status })
  })
  await render(h(ProfileWorkspace, { setSession: next => { if (next) renewed++ } }))
  reads.length = 0
  await click('Fast (copy)')
  await click('Delete copy')
  await click('Confirm deletion')
  assert.equal(renewed, 1)
  assert.deepEqual(posts, [[deletePath, 'POST', fastRef]])
  assert.match(container.textContent, /Could not confirm deletion/)
  await click('Reload copies')
  status = 404
  await click('Delete copy')
  await click('Confirm deletion')
  assert.match(container.textContent, /This copy was not found in your account/)
  await changeLanguage(container, 'zh')
  assert.match(container.textContent, /快速（副本） · 当前账户下找不到此副本/)
  await changeLanguage(container, 'zh-TW')
  assert.match(container.textContent, /快速（副本） · 目前帳號下找不到此副本/)
  await changeLanguage(container, 'en')
  copies = []
  await click('Reload copies')
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(reads, ['GET', 'GET'])
  assert.deepEqual(posts, Array(2).fill([deletePath, 'POST', fastRef]))
})

function copyNameInput(container) {
  const input = container.findAll('INPUT').find(node =>
    ['Copy name', '副本名称', '副本名稱'].includes(node.closest('LABEL')?.textContent))
  assert.ok(input, 'Missing copy name field')
  return input
}

function enterCopyName(container, value) {
  return act(async () => {
    const input = copyNameInput(container)
    input.type = 'text'
    input.value = value
    input.emit('input')
  })
}

test('rename copy validates all tiers locally, respects composition and cancels without saving', async t => {
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast, { ...namedFast('Night'), provider_profile: 'balanced' }]
  await render()
  assert.equal(container.findAll('BUTTON').some(b => b.textContent === 'Rename copy'), false)
  await click('Fast (copy)')
  await click('Rename copy')
  assert.notEqual(button('Duplicate profile').getAttribute('disabled'), null)
  for (const name of [' \u3000 ', '🎧'.repeat(41)]) {
    await enterCopyName(container, name)
    await click('Save name')
    assert.match(container.textContent, /Enter 1–40 characters/)
    const input = copyNameInput(container)
    assert.equal(input.getAttribute('aria-invalid'), 'true')
    const descriptions = input.getAttribute('aria-describedby').split(' ').map(id =>
      container.findAll('P').find(p => p.getAttribute('id') === id)?.textContent)
    assert.match(descriptions[0], /Names are case-sensitive/)
    assert.match(descriptions[1], /Enter 1–40 characters/)
  }
  await language('zh')
  for (const name of ['  Night ', '高品質（副本 3）', 'Balanced']) {
    await enterCopyName(container, name)
    await click('保存名称')
    assert.match(container.textContent, /此名称已被使用或为保留名称/)
  }
  await enterCopyName(container, 'night')
  const input = copyNameInput(container)
  assert.equal(input.getAttribute('aria-invalid'), 'false')
  await act(async () => input.emit('keydown', { key: 'Enter', isComposing: true }))
  await act(async () => assert.ok(input.emit('keydown', { key: 'Escape' }).defaultPrevented))
  assert.equal(button('快速（副本）').getAttribute('aria-pressed'), 'true')
  await click('重命名副本')
  assert.equal(copyNameInput(container).value, '')
  await click('取消')
  assert.deepEqual(state.posts, [])
})

test('rename copy trims 40 code points, keeps literal labels across languages and submits only a reference', async t => {
  const storage = profileStorage(t)
  const { render, state, click, button, container, language } = setup(t, [], { noPreview: true, accountId: 'a' })
  const name = '🎧'.repeat(38) + '$&'
  state.copies = () => [firstFast]
  state.respond = () => namedFast(name)
  await render()
  await click('Fast (copy)')
  await click('Rename copy')
  await enterCopyName(container, '\u3000' + name + '  ')
  await act(async () => assert.ok(copyNameInput(container).emit('keydown', { key: 'Enter' }).defaultPrevented))
  assert.ok(container.textContent.includes('Renamed to ' + name + '.'))
  assert.equal(storage.get('quya.providerProfile:a'), 'fast:1')
  assert.equal(button(name).getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Fast · Simulated processing takes 0.5 s/)
  await language('zh')
  assert.ok(container.textContent.includes('已重命名为「' + name + '」。'))
  await language('zh-TW')
  assert.ok(container.textContent.includes('已重新命名為「' + name + '」。'))
  await click('重新命名副本')
  assert.equal(copyNameInput(container).value, name)
  await click('取消')
  await language('en')
  state.respond = () => {
    state.rows = [{ ...job('new', 'queued'), ...fastRef, provider_profile_name: name, mock_reason: 'missing_key' }]
    return state.rows[0]
  }
  await click('Generate preview')
  assert.ok(container.textContent.includes('Task profile · ' + name))
  state.respond = () => secondFast
  await click('Duplicate profile')
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(state.posts, [
    [renamePath, { ...fastRef, name }],
    [base, { draft_id: draft.id, revision: 2, ...fastRef }],
    [duplicatePath, fastRef],
  ])
})

test('rename copy keeps the submitted label in partial details, history and retries', async t => {
  const detail = { ...job('current', 'failed'), ...fastRef, error_code: 'simulated_failure' }
  const row = { ...detail, provider_profile_name: 'Frozen' }
  const legacy = { ...job('numbered', 'succeeded', 1), ...fastRef }
  const { render, state, container, click, button } = setup(t, [row, legacy])
  state.detail = () => detail
  state.copies = () => [namedFast('Yesterday')]
  await render()
  await click('Yesterday')
  await click('Rename copy')
  assert.equal(copyNameInput(container).value, 'Yesterday')
  await enterCopyName(container, 'Today')
  state.respond = () => namedFast('Today')
  await click('Save name')
  assert.equal(button('Today').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Task profile · Frozen/)
  const [named, numbered] = container.findAll('ARTICLE')
  assert.match(named.textContent, /Frozen/)
  assert.match(numbered.textContent, /Fast \(copy\)/)
  assert.doesNotMatch(numbered.textContent, /Today|Yesterday|Frozen/)
  state.respond = () => {
    state.rows = [{ ...job('retry', 'queued'), ...fastRef, provider_profile_name: 'Frozen' }, row, legacy]
    return state.rows[0]
  }
  await click('Retry generation')
  assert.deepEqual(state.posts, [
    [renamePath, { ...fastRef, name: 'Today' }],
    [base, { draft_id: draft.id, revision: 2, retry_of: 'current', ...fastRef }],
  ])
  assert.match(container.textContent, /Task profile · Frozen/)
})

test('rename copy ignores repeated saves and late success cannot change a later selection or account', async t => {
  const pending = Promise.withResolvers()
  const a = setup(t, [], { noPreview: true, accountId: 'a' })
  a.state.copies = () => [firstFast]
  a.state.respond = () => pending.promise
  await a.render()
  await a.click('Fast (copy)')
  await a.click('Rename copy')
  await enterCopyName(a.container, 'Dawn')
  const save = a.button('Save name')
  await act(async () => { save.emit('click'); save.emit('click') })
  assert.notEqual(a.button('Saving name…').getAttribute('disabled'), null)
  await a.click('High quality')
  const b = setup(t, [], { noPreview: true, accountId: 'b' })
  b.state.copies = () => [namedFast('Evening')]
  await b.render()
  await b.click('Evening')
  await act(async () => pending.resolve(namedFast('Dawn')))
  assert.equal(a.button('Dawn').getAttribute('aria-pressed'), 'false')
  assert.equal(a.button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(b.button('Evening').getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(b.container.textContent, /Dawn/)
  assert.deepEqual(a.state.posts, [[renamePath, { ...fastRef, name: 'Dawn' }]])
  assert.deepEqual(b.state.posts, [])
})

test('rename copy rejects mismatched receipts and recovers a lost response with a single GET', async t => {
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast]
  await render()
  await language('zh-TW')
  await click('快速（副本）')
  await click('重新命名副本')
  await enterCopyName(container, '月光')
  for (const response of [namedFast('Other'), { ...namedFast('月光'), provider_profile_copy: 2 }, null]) {
    state.respond = () => { if (!response) throw new TypeError(); return response }
    await click('儲存名稱')
    assert.match(container.textContent, /無法確認新名稱/)
    assert.equal(button('快速（副本）').getAttribute('aria-pressed'), 'true')
    assert.equal(copyNameInput(container).value, '月光')
    assert.equal(copyNameInput(container).getAttribute('aria-invalid'), 'false')
  }
  await click('均衡')
  const reads = []
  state.copies = (_signal, method) => { reads.push(method); return [namedFast('月光')] }
  await click('重新載入副本')
  assert.deepEqual(reads, ['GET'])
  assert.equal(state.posts.length, 3)
  assert.equal(button('均衡').getAttribute('aria-pressed'), 'true')
  assert.equal(button('月光').getAttribute('aria-pressed'), 'false')
  assert.doesNotMatch(container.textContent, /無法確認新名稱/)
})

test('rename copy keeps read-only recovery after a different copy is renamed successfully', async t => {
  const { render, state, click, button, container } = setup(t, [], { noPreview: true })
  const other = { provider_profile: 'balanced', provider_profile_copy: 1 }
  state.copies = () => [firstFast, { ...other, name: 'Balanced (copy)' }]
  await render()
  const reads = []
  const confirmed = { ...other, name: 'Morning', renamed: true }
  state.copies = (_signal, method) => { reads.push(method); return [namedFast('Night'), confirmed] }
  state.respond = () => { throw new TypeError() }
  await click('Fast (copy)')
  await click('Rename copy')
  await enterCopyName(container, 'Night')
  await click('Save name')
  assert.match(container.textContent, /Could not confirm the new name/)
  await click('Balanced (copy)')
  await click('Rename copy')
  await enterCopyName(container, 'Morning')
  state.respond = () => confirmed
  await click('Save name')
  assert.equal(button('Morning').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(reads, [])
  await click('Reload copies')
  assert.equal(button('Night').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Morning').getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(container.textContent, /Reload copies|Could not confirm/)
  assert.deepEqual(reads, ['GET'])
  assert.deepEqual(state.posts, [
    [renamePath, { ...fastRef, name: 'Night' }],
    [renamePath, { ...other, name: 'Morning' }],
  ])
})

test('rename copy restores the selected name after a failed reload without repeating the edit', async t => {
  const storage = profileStorage(t)
  const { render, state, container, click, button, language } = setup(t, [], { noPreview: true, accountId: 'a' })
  state.copies = () => [namedFast('Dusk')]
  state.respond = () => { throw new TypeError() }
  await render()
  // Count only reads after StrictMode's initial loads.
  const reads = []
  let copies = [namedFast('Dusk')]
  state.copies = (_signal, method) => { reads.push(method); return copies }
  await click('Dusk')
  await click('Rename copy')
  await enterCopyName(container, 'Discard')
  await click('Cancel')
  await click('Rename copy')
  assert.equal(copyNameInput(container).value, 'Dusk')
  await enterCopyName(container, '  晨光 🎧  ')
  await click('Save name')
  assert.match(container.textContent, /Could not confirm the new name/)
  await language('zh')
  assert.match(container.textContent, /无法确认新名称/)
  // Reject the entire list if another tier reports the same custom name.
  assert.deepEqual(reads, [])
  copies = [namedFast('晨光 🎧'), { ...namedFast('晨光 🎧'), provider_profile: 'balanced' }]
  await click('重新加载副本')
  assert.deepEqual(reads, ['GET'])
  assert.match(container.textContent, /暂时无法加载副本/)
  assert.equal(button('Dusk').getAttribute('aria-pressed'), 'true')
  assert.notEqual(button('重命名副本').getAttribute('disabled'), null)
  copies = [namedFast('晨光 🎧')]
  await language('zh-TW')
  await click('重新載入副本')
  assert.equal(button('晨光 🎧').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile:a'), 'fast:1')
  assert.doesNotMatch(container.textContent, /Dusk|暫時無法載入|無法確認/)
  await click('重新命名副本')
  assert.equal(copyNameInput(container).value, '晨光 🎧')
  assert.deepEqual(reads, ['GET', 'GET'])
  assert.deepEqual(state.posts, [[renamePath, { ...fastRef, name: '晨光 🎧' }]])
})

test('rename copy leaves the original and replay labels intact through a partial history refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = { ...job('old', 'succeeded', 1), ...fastRef, provider_profile_name: 'Dawn', version_number: 2 }
  const { render, state, container, click, button, language } = setup(t, [source], { noPreview: true })
  state.copies = () => [namedFast('Dawn')]
  state.respond = () => namedFast('Noon')
  await render()
  await click('Dawn')
  await click('Rename copy')
  await enterCopyName(container, 'Noon')
  await click('Save name')
  assert.match(container.findAll('ARTICLE')[0].textContent, /Simulated provider · Dawn/)
  state.respond = () => {
    const replay = { ...job('replay', 'queued', 1), ...fastRef, provider_profile_name: 'Dawn' }
    state.rows = [replay, source]
    return replay
  }
  await click('Replay parameters · Revision 1')
  assert.match(container.textContent, /Task profile · Dawn/)
  // The same copy on a different job must not inherit either frozen label.
  state.rows = [
    { ...job('new', 'queued', 1), ...fastRef, provider_profile_name: 'Noon', queue_version: 2 },
    { ...job('replay', 'running', 1), ...fastRef, queue_version: 2 },
    { ...job('old', 'succeeded', 1), ...fastRef, version_number: 2, queue_version: 2 },
  ]
  await act(async () => t.mock.timers.tick(2000))
  await language('zh-TW')
  assert.match(container.textContent, /任務檔位 · Dawn/)
  assert.equal(button('Noon').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(container.findAll('ARTICLE').map(row => row.textContent.match(/Dawn|Noon/g)),
    [['Noon'], ['Dawn'], ['Dawn']])
  assert.deepEqual(state.posts, [
    [renamePath, { ...fastRef, name: 'Noon' }],
    [base + '/old/replay', undefined],
  ])
})

test('rename copy maps server conflicts and invalid names through the workspace API', async t => {
  const { render, click, container, button } = mount(t)
  const posts = []
  let status = 409
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([firstFast])
    if (path === providerStatusPath) return Response.json(providerSnapshot)
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    assert.equal(path, renamePath)
    assert.equal(options.method, 'POST')
    posts.push(JSON.parse(options.body))
    return Response.json({ error: { code: 'rejected' } }, { status: await status })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: assert.fail })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail })
  }
  await render(h(Workspace))
  await click('Fast (copy)')
  await click('Rename copy')
  await enterCopyName(container, 'Taken elsewhere')
  await click('Save name')
  assert.match(container.textContent, /This name is taken or reserved/)
  await enterCopyName(container, 'Edited')
  assert.doesNotMatch(container.textContent, /This name is taken or reserved/)
  status = 400
  await click('Save name')
  assert.match(container.textContent, /Enter 1–40 characters/)
  await click('Cancel')
  assert.doesNotMatch(container.textContent, /Enter 1–40 characters/)
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  const late = Promise.withResolvers()
  status = late.promise
  await click('Rename copy')
  await enterCopyName(container, 'Late conflict')
  await click('Save name')
  await click('Balanced')
  await act(async () => late.resolve(409))
  assert.equal(button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(container.textContent, /This name is taken or reserved|Reload copies/)
  assert.deepEqual(posts, [
    { ...fastRef, name: 'Taken elsewhere' },
    { ...fastRef, name: 'Edited' },
    { ...fastRef, name: 'Late conflict' },
  ])
})

test('duplicate an existing profile, select the copy, duplicate again, restore and generate without a key', async t => {
  const storage = profileStorage(t)
  const first = setup(t, [], { noPreview: true })
  first.state.respond = () => ({ ...firstFast, api_key: null, headers: {}, simulate_failure: true })
  await first.render()
  await first.click('Fast')
  await first.click('Duplicate profile')
  assert.equal(first.button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  assert.equal(first.button('Fast').getAttribute('aria-pressed'), 'false')
  assert.match(first.container.textContent, /Created Fast \(copy\)\./)
  assert.match(first.container.textContent, /Simulated processing takes 0.5 s/)
  await first.language('zh')
  assert.equal(first.button('快速（副本）').getAttribute('aria-pressed'), 'true')
  first.state.respond = () => secondFast
  await first.click('复制配置')
  assert.match(first.container.textContent, /已创建「快速（副本 2）」。/)
  assert.deepEqual(first.state.posts, [
    [duplicatePath, { provider_profile: 'fast' }],
    [duplicatePath, { provider_profile: 'fast', provider_profile_copy: 1 }],
  ])
  assert.equal(storage.get('quya.providerProfile'), 'fast:2')
  assert.deepEqual(first.container.findAll('SELECT')[0].options.map(option => option.getAttribute('value')), ['en', 'zh', 'zh-TW'])
  await first.language('zh-TW')
  assert.equal(first.button('快速（副本 2）').getAttribute('aria-pressed'), 'true')
  assert.match(first.container.textContent, /已建立「快速（副本 2）」。/)
  assert.ok(first.button('複製設定'))

  const { render, button, state, click, container } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast, secondFast]
  state.providerStatus = () => { throw new TypeError() }
  state.respond = () => {
    state.rows = [{ ...job('copied', 'queued'), mock_reason: 'missing_key', provider_profile: 'fast', provider_profile_copy: 2 }]
    return state.rows[0]
  }
  await render()
  assert.equal(button('Fast (copy 2)').getAttribute('aria-pressed'), 'true')
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, provider_profile: 'fast', provider_profile_copy: 2 }]])
  await click('Balanced')
  assert.match(container.textContent, /Task profile · Fast \(copy 2\)/)
  assert.ok(container.textContent.split('Fast (copy 2)').length >= 4)
})

test('accounts sharing a browser keep distinct selections even for identical copy numbers', async t => {
  const storage = profileStorage(t, 'high_quality')
  const open = async accountId => {
    const panel = setup(t, [], { noPreview: true, accountId })
    panel.state.copies = () => [firstFast]
    await panel.render()
    return panel
  }
  const a = await open('account-a')
  assert.equal(a.button('High quality').getAttribute('aria-pressed'), 'true')
  await a.click('Fast (copy)')
  const b = await open('account-b')
  assert.equal(b.button('High quality').getAttribute('aria-pressed'), 'true')
  await b.click('Balanced')
  assert.equal((await open('account-a')).button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  assert.equal((await open('account-b')).button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile'), 'high_quality')
  storage.set('quya.providerProfile', 'fast:1')
  assert.equal((await open('account-c')).button('Balanced').getAttribute('aria-pressed'), 'true')
})

test('a late copy receipt only updates its own account when both accounts have Fast (copy)', async t => {
  const storage = profileStorage(t, 'balanced')
  const a = setup(t, [], { noPreview: true, accountId: 'account-a' })
  const pending = Promise.withResolvers()
  a.state.respond = () => pending.promise
  await a.render()
  await a.click('Fast')
  await a.click('Duplicate profile')

  const b = setup(t, [], { noPreview: true, accountId: 'account-b' })
  b.state.copies = () => [firstFast]
  await b.render()
  await b.click('High quality')
  await act(async () => pending.resolve(firstFast))
  assert.equal(a.button('Fast (copy)').getAttribute('aria-pressed'), 'true')
  assert.equal(b.button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile:account-a'), 'fast:1')
  assert.equal(storage.get('quya.providerProfile:account-b'), 'high_quality')
  assert.equal(storage.get('quya.providerProfile'), 'balanced')
  b.state.respond = () => ({ ...job('fresh', 'queued'), provider_profile: 'high_quality' })
  await b.click('Generate preview')
  assert.deepEqual(b.state.posts, [[base, { draft_id: draft.id, revision: 2, provider_profile: 'high_quality' }]])
})

test('a slow profile copy cannot override a later selection or submit twice', async t => {
  const { render, button, state, click, container } = setup(t, [], { noPreview: true })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Fast')
  const duplicate = button('Duplicate profile')
  await act(async () => { duplicate.emit('click'); duplicate.emit('click') })
  assert.notEqual(button('Duplicating…').getAttribute('disabled'), null)
  assert.equal(state.posts.length, 1)
  await click('High quality')
  await act(async () => pending.resolve(firstFast))
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'false')
  assert.match(container.textContent, /Simulated processing takes 2 s/)
})

test('profile copy failures and invalid receipts retain the source and permit manual retry', async t => {
  const storage = profileStorage(t, 'fast:1')
  const { render, button, click, state, container, language } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast]
  await render()
  for (const response of [null, firstFast, { provider_profile: 'balanced', provider_profile_copy: 1, name: 'Balanced (copy)' }]) {
    state.respond = () => { if (!response) throw new TypeError(); return response }
    await click('Duplicate profile')
    assert.match(container.textContent, /Could not confirm the copy/)
    assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'true')
    assert.equal(storage.get('quya.providerProfile'), 'fast:1')
  }
  await language('zh-Hant')
  assert.match(container.textContent, /無法確認是否已複製/)
  state.respond = () => secondFast
  await click('複製設定')
  assert.doesNotMatch(container.textContent, /無法確認是否已複製/)
  assert.equal(button('快速（副本 2）').getAttribute('aria-pressed'), 'true')
})

test('a lost duplicate receipt can be recovered by reads alone, including a failed reload and a late response', async t => {
  const storage = profileStorage(t, 'fast:1')
  const { render, button, state, click, language, container } = setup(t, [], { noPreview: true })
  state.copies = () => [firstFast]
  state.respond = () => { throw new TypeError() }
  await render()
  await language('zh')
  await click('复制配置')
  assert.match(container.textContent, /无法确认是否已复制/)
  state.copies = () => [firstFast, firstFast]
  await click('重新加载副本')
  assert.match(container.textContent, /暂时无法加载副本/)
  assert.equal(button('快速（副本）').getAttribute('aria-pressed'), 'true')
  await language('zh-TW')
  assert.match(container.textContent, /暫時無法載入副本/)
  const pending = Promise.withResolvers()
  state.copies = () => pending.promise
  await click('重新載入副本')
  assert.match(container.textContent, /正在載入副本/)
  assert.notEqual(button('複製設定').getAttribute('disabled'), null)
  await click('高品質')
  await act(async () => pending.resolve([firstFast, secondFast]))
  assert.doesNotMatch(container.textContent, /正在載入副本|無法確認|無法載入/)
  assert.equal(button('高品質').getAttribute('aria-pressed'), 'true')
  assert.equal(button('快速（副本 2）').getAttribute('aria-pressed'), 'false')
  assert.equal(storage.get('quya.providerProfile'), 'high_quality')
  assert.deepEqual(state.posts, [[duplicatePath, { provider_profile: 'fast', provider_profile_copy: 1 }]])
})

test('changing profiles after a lost receipt keeps read-only recovery available in both Traditional Chinese locales', async t => {
  const storage = profileStorage(t)
  const { render, button, state, click, language, container } = setup(t, [], { noPreview: true, accountId: 'account-a' })
  state.copies = () => [firstFast]
  state.respond = () => { throw new TypeError() }
  await render()
  await click('Fast (copy)')
  await click('Duplicate profile')
  assert.match(container.textContent, /Could not confirm the copy/)
  await click('Balanced')
  for (const tag of ['zh-Hant', 'zh-TW']) {
    await language(tag)
    const reload = button('重新載入副本')
    assert.equal(reload.getAttribute('disabled'), null)
    assert.equal(reload.closest('fieldset').getAttribute('lang'), 'zh-TW')
    assert.equal(button('均衡').getAttribute('aria-pressed'), 'true')
  }
  const reads = []
  state.copies = (_signal, method) => { reads.push(method); return [firstFast, secondFast] }
  await click('重新載入副本')
  assert.deepEqual(reads, ['GET'])
  assert.deepEqual(state.posts, [[duplicatePath, { provider_profile: 'fast', provider_profile_copy: 1 }]])
  assert.doesNotMatch(container.textContent, /無法確認|重新載入副本|已建立/)
  assert.equal(button('快速（副本 2）').getAttribute('aria-pressed'), 'false')
  assert.equal(button('均衡').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile:account-a'), 'balanced')
})

test('a missing or unavailable account copy never submits an unconfirmed number or blocks built-in previews', async t => {
  profileStorage(t, 'fast:2')
  const { render, button, click, state, container } = setup(t, [], { noPreview: true })
  state.copies = () => { throw new TypeError() }
  await render()
  assert.match(container.textContent, /Saved copies are unavailable/)
  assert.notEqual(button('Duplicate profile').getAttribute('disabled'), null)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  state.respond = () => ({ ...job('fallback', 'queued'), provider_profile: 'fast' })
  await click('Generate preview')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, provider_profile: 'fast' }]])
  state.copies = () => [firstFast]
  await click('Reload copies')
  assert.doesNotMatch(container.textContent, /Saved copies are unavailable/)
  assert.equal(button('Fast (copy)').getAttribute('aria-pressed'), 'false')
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
})

test('a partial failed detail recovers its copy number from history for a single retry', async t => {
  const failed = { ...job('current', 'failed'), provider_profile: 'fast', error_code: 'simulated_failure' }
  const row = { ...failed, provider_profile_copy: 2 }
  const { render, state, container, click } = setup(t, [row])
  state.detail = () => failed
  state.copies = () => [firstFast, secondFast]
  await render()
  assert.match(container.textContent, /Task profile · Fast \(copy 2\)/)
  state.respond = () => {
    state.rows = [{ ...job('retry', 'queued'), provider_profile: 'fast', provider_profile_copy: 2 }, row]
    return state.rows[0]
  }
  await click('High quality')
  await click('Retry generation')
  assert.deepEqual(state.posts, [[base, {
    draft_id: draft.id, revision: 2, retry_of: 'current', provider_profile: 'fast', provider_profile_copy: 2,
  }]])
})

test('replay keeps the saved copy without sending the current choice or depending on the copies list', async t => {
  const profile = { provider_profile: 'high_quality', provider_profile_copy: 3 }
  const source = { ...job('old', 'succeeded', 1), ...profile, version_number: 2 }
  const { render, button, state, click, language, container } = setup(t, [source], { noPreview: true })
  state.copies = () => { throw new TypeError() }
  state.respond = () => {
    state.rows.unshift({ ...job('replayed', 'queued', 1), ...profile, mock_reason: 'missing_key' })
    return state.rows[0]
  }
  await render()
  await click('Fast')
  await click('Replay parameters · Revision 1')
  assert.deepEqual(state.posts, [[base + '/old/replay', undefined]])
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Task profile · High quality \(copy 3\)/)
  await language('zh-TW')
  assert.match(container.textContent, /任務檔位 · 高品質（副本 3）/)
})

test('provider profile defaults to Balanced, persists on reload and follows all three languages', async t => {
  const storage = profileStorage(t, 'unknown')
  const first = setup(t, [], { noPreview: true })
  await first.render()
  assert.equal(first.button('Balanced').getAttribute('aria-pressed'), 'true')
  assert.match(first.container.textContent, /Simulated processing takes 1 s/)
  await first.click('Fast')
  assert.match(first.container.textContent, /Simulated processing takes 0.5 s/)
  assert.equal(storage.get('quya.providerProfile'), 'fast')
  const reopened = setup(t, [], { noPreview: true })
  await reopened.render()
  assert.equal(reopened.button('Fast').getAttribute('aria-pressed'), 'true')
  for (const [lang, heading, high] of [
    ['zh', '新试听的供应商档位', '高质量'], ['zh-Hant', '新試聽的供應商檔位', '高品質'],
  ]) {
    await reopened.language(lang)
    assert.ok(reopened.container.textContent.includes(heading))
    assert.equal(reopened.button('快速').getAttribute('aria-pressed'), 'true')
    assert.equal(reopened.button(high).getAttribute('aria-pressed'), 'false')
  }
  await reopened.click('高品質')
  assert.equal(storage.get('quya.providerProfile'), 'high_quality')
  assert.match(reopened.container.textContent, /模擬處理耗時 2 秒/)
  assert.deepEqual(reopened.state.posts, [])
})

test('provider profile stays frozen in the queue and history while the next preference changes', async t => {
  const { render, state, click, container, language, button } = setup(t, [], { noPreview: true })
  await render()
  await click('High quality')
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await click('Generate preview')
  await click('Fast')
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, provider_profile: 'high_quality' }]])
  state.rows = [
    { ...job('frozen', 'queued'), provider_profile: 'high_quality' },
    { ...job('older', 'succeeded', 1), provider_profile: 'fast', version_number: 2 },
    job('legacy', 'cancelled', 1),
  ]
  await act(async () => pending.resolve(state.rows[0]))
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Task profile · High quality/)
  const rows = container.findAll('ARTICLE')
  assert.equal(rows.length, 3)
  for (const [index, name] of ['High quality', 'Fast', 'Balanced'].entries()) {
    assert.ok(rows[index].textContent.includes('Simulated provider · ' + name))
  }
  await language('zh-Hant')
  assert.match(container.textContent, /任務檔位 · 高品質/)
  assert.match(rows[0].textContent, /模擬供應商 · 高品質/)
  assert.match(rows[2].textContent, /模擬供應商 · 均衡/)
  await act(async () => state.streams.at(-1).send({ job_id: 'frozen', status: 'running', attempts: 1 }))
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '2')
  assert.match(container.textContent, /任務檔位 · 高品質/)
})

test('provider profile survives a stale receipt recheck when the newer detail omits the field', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click, button } = setup(t, [], { noPreview: true })
  let version = 1
  state.account = () => ({ queued_count: 1, queue_version: version })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('High quality')
  await click('Generate preview')
  await click('Fast')
  version = 5
  await act(async () => t.mock.timers.tick(2000))
  state.rows = [{ ...job('new', 'running'), queue_version: version }]
  await act(async () => pending.resolve({ ...job('new', 'queued'), provider_profile: 'high_quality', queue_version: 2 }))
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '2')
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(state.posts.length, 1)
  assert.match(container.textContent, /Task profile · High quality/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Simulated provider · High quality/)
})

test('provider profile of a history row survives a legacy poll without leaking to another job on the same revision', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click } = setup(t, [
    { ...job('other', 'running'), provider_profile: 'fast' },
  ], { noPreview: true })
  await render()
  await click('High quality')
  assert.match(container.findAll('ARTICLE')[0].textContent, /Simulated provider · Fast/)
  state.rows = [
    { ...job('different', 'queued'), queue_version: 2 },
    { ...job('other', 'succeeded'), version_number: 3, queue_version: 2 },
  ]
  await act(async () => t.mock.timers.tick(2000))
  const [fresh, old] = container.findAll('ARTICLE')
  assert.match(fresh.textContent, /Simulated provider · Balanced/)
  assert.match(old.textContent, /Simulated provider · Fast/)
  assert.deepEqual(state.versions, [3])
})

test('provider profile on a delayed duplicate receipt fills a legacy terminal row without rolling back progress', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click, button } = setup(t, [], { noPreview: true })
  state.account = () => ({ queued_count: 1, queue_version: 1 })
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await render()
  await click('Fast')
  await click('Generate preview')
  state.rows = [{ ...job('shared', 'succeeded'), version_number: 8, queue_version: 2, cost_credits: 5 }]
  state.account = () => ({ queued_count: 0, queue_version: 2 })
  await act(async () => t.mock.timers.tick(2000))
  // Another tab submitted this revision first, so the server returned its existing job.
  await act(async () => pending.resolve({ ...job('shared', 'running'), provider_profile: 'high_quality', queue_version: 2 }))
  assert.deepEqual(state.versions, [8])
  assert.equal(state.streams.length, 0)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '3')
  assert.match(container.textContent, /Task profile · High quality/)
})

test('provider profile from history fills a reopened failed detail and is used by the retry', async t => {
  const failed = job('current', 'failed')
  const { render, state, container, click } = setup(t, [{ ...failed, provider_profile: 'fast' }])
  state.detail = () => failed
  await render()
  await click('High quality')
  assert.match(container.textContent, /Task profile · Fast/)
  state.respond = () => {
    state.rows = [{ ...job('retry', 'queued'), provider_profile: 'fast' }, ...state.rows]
      .map(row => ({ ...row, queue_version: 2 }))
    return state.rows[0]
  }
  await click('Retry generation')
  assert.equal(state.streams.at(-1).path, '/api/jobs/retry/events')
  assert.match(container.textContent, /Task profile · Fast/)
  assert.deepEqual(state.posts, [[base, { draft_id: draft.id, revision: 2, retry_of: 'current', provider_profile: 'fast' }]])
})

test('provider profile of an old queued job defaults to Balanced despite a saved Fast preference', async t => {
  profileStorage(t, 'fast')
  const { render, container, button, click, state } = setup(t, [job('current', 'queued')])
  await render()
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /Task profile · Balanced/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Simulated provider · Balanced/)
  state.respond = () => {
    state.rows = [{ ...job('current', 'cancelled'), queue_version: 2 }]
    return state.rows[0]
  }
  await click('Cancel queued job')
  assert.match(container.textContent, /Cancelled. Your 5 credits were returned./)
  assert.match(container.textContent, /Task profile · Balanced/)
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
})

async function mountProviderWorkspace(t, statusResponse, receipt) {
  const view = mount(t)
  const checks = []
  const posts = []
  const versions = []
  const sessions = []
  const unexpected = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === copiesPath) return Response.json([])
    if (path === providerStatusPath) {
      checks.push(options)
      return statusResponse()
    }
    if (path === historyPath) return Response.json([])
    if (path === queuePath) return Response.json(accountQueue([]))
    if (path === base && options.method === 'POST') {
      posts.push(JSON.parse(options.body))
      return typeof receipt === 'function' ? receipt() : Response.json(receipt)
    }
    unexpected.push(path)
    return new Response(null, { status: 404 })
  })
  function Workspace() {
    const api = useWorkspaceApi({ session: {}, setSession: value => sessions.push(value) })
    return h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: v => versions.push(v) })
  }
  await view.render(h(Workspace))
  function verifyPublicChecks() {
    assert.ok(checks.length)
    for (const options of checks) {
      assert.equal(options.method ?? 'GET', 'GET')
      assert.equal(options.credentials, 'omit')
      assert.equal(options.cache, 'no-store')
      assert.equal(new Headers(options.headers).has('authorization'), false)
    }
    assert.deepEqual(unexpected, [])
    assert.deepEqual(sessions, [])
  }
  return { ...view, checks, posts, versions, verifyPublicChecks }
}

test('provider profile survives HTTP 503 on submission and manual resubmission without fallback', async t => {
  const storage = profileStorage(t)
  let unavailable = true
  const { click, button, container, posts, versions, verifyPublicChecks } = await mountProviderWorkspace(
    t, () => new Response(null, { status: 503 }),
    () => unavailable ? new Response(null, { status: 503 })
      : Response.json({ ...job('restored', 'succeeded'), version_number: 3, cost_credits: 5, provider_profile: 'high_quality' }))
  await click('High quality')
  await click('Generate preview')
  const body = { draft_id: draft.id, revision: draft.revision, provider_profile: 'high_quality' }
  assert.deepEqual(posts, [body])
  assert.equal(button('High quality').getAttribute('aria-pressed'), 'true')
  assert.equal(storage.get('quya.providerProfile'), 'high_quality')
  assert.ok(container.findAll('P').some(node => node.getAttribute('role') === 'alert'))
  assert.deepEqual(versions, [])
  unavailable = false
  await click('Generate preview')
  assert.deepEqual(posts, [body, body])
  assert.deepEqual(versions, [3])
  assert.match(container.textContent, /Task profile · High quality/)
  verifyPublicChecks()
})

test('provider status is public and a 401 cannot refresh or clear the workspace session', async t => {
  const { container, click, posts, versions, verifyPublicChecks } = await mountProviderWorkspace(
    t, () => new Response(null, { status: 401 }), job('failed', 'failed'))
  assert.match(container.textContent, /Provider status is unavailable/)
  await click('Generate preview')
  assert.equal(posts.length, 1)
  assert.deepEqual(versions, [])
  verifyPublicChecks()
})

test('provider status ignores a superseded success or failure even if the request ignores abort', async t => {
  for (const failFirst of [false, true]) {
    const { render, container, state } = setup(t, [], { noPreview: true })
    const requests = []
    state.providerStatus = signal => {
      const request = Promise.withResolvers()
      requests.push({ signal, ...request })
      return request.promise
    }
    await render()
    // StrictMode replays the effect and leaves only its second request active.
    const [old, current] = requests
    assert.equal(old.signal.aborted, true)
    assert.equal(current.signal.aborted, false)
    await act(async () => {
      if (failFirst) current.resolve(providerSnapshot)
      else current.reject(new TypeError())
    })
    await act(async () => {
      if (failFirst) old.reject(new TypeError())
      else old.resolve({ ...providerSnapshot, revision: 9 })
    })
    assert.equal(container.textContent.includes('Provider status is unavailable'), !failFirst)
    assert.ok(container.textContent.includes('Live provider · Not configured · Disabled'))
    assert.deepEqual(state.posts, [])
  }
})

function providers(container) {
  return container.findAll('SECTION').find(node => node.getAttribute('class') === 'provider-status')
}

test('provider status coalesces clicks and dates an unchanged revision at completion in all three languages', async t => {
  const start = Date.parse('2027-01-01T09:30:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const { render, container, button, state, language } = setup(t, [], { noPreview: true })
  const requests = []
  state.providerStatus = () => {
    const request = Promise.withResolvers()
    requests.push(request)
    return request.promise
  }
  await render()
  const panel = providers(container)
  const refresh = button('Refresh status')
  assert.equal(refresh.getAttribute('type'), 'button')
  assert.notEqual(refresh.getAttribute('disabled'), null)
  assert.equal(panel.findAll('TIME').length, 0)
  await act(async () => requests.at(-1).resolve(providerSnapshot))
  const time = () => panel.findAll('TIME')[0]
  const localTime = (date, lang) => new Date(date).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'medium' })
  assert.equal(time().textContent, localTime(start, 'en'))
  assert.match(panel.textContent, /Last checked/)
  assert.equal(refresh.getAttribute('disabled'), null)
  const initial = requests.length
  const reads = [state.historyReads, state.accountReads]
  t.mock.timers.tick(1000)
  await act(async () => {
    refresh.emit('click')
    refresh.emit('click')
  })
  assert.equal(requests.length, initial + 1)
  assert.notEqual(refresh.getAttribute('disabled'), null)
  assert.match(panel.textContent, /Checking provider status/)
  assert.equal(button('Generate preview').getAttribute('disabled'), null)
  // StrictMode's abandoned initial request ignores abort and resolves during the manual check.
  await act(async () => requests[0].resolve({ revision: 99, providers: providerSnapshot.providers.toReversed() }))
  for (const [lang, label, checking, last] of [
    ['zh', '刷新状态', '正在检查供应商状态', '上次检查'],
    ['zh-Hant', '重新整理狀態', '正在檢查供應商狀態', '上次檢查'],
  ]) {
    await language(lang)
    assert.notEqual(button(label).getAttribute('disabled'), null)
    assert.ok(panel.textContent.includes(checking))
    assert.ok(panel.textContent.includes(last))
    assert.equal(time().textContent, localTime(start, lang))
  }
  t.mock.timers.tick(4000)
  await act(async () => requests.at(-1).resolve(structuredClone(providerSnapshot)))
  assert.equal(button('重新整理狀態').getAttribute('disabled'), null)
  assert.equal(time().textContent, localTime(start + 5000, 'zh-Hant'))
  assert.equal(requests.length, initial + 1)
  assert.deepEqual([state.historyReads, state.accountReads], reads)
  assert.deepEqual(state.posts, [])
})

test('provider status ignores a superseded manual check and a lower revision without changing the time', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T11:30:00Z') })
  const { render, container, click, button } = mount(t)
  const reversed = { revision: 5, providers: providerSnapshot.providers.toReversed() }
  let result = providerSnapshot
  let signal
  function show() {
    // Replace the API while keeping the same panel mounted.
    async function api(path, options) {
      if (path === historyPath) return []
      if (path === queuePath) return accountQueue([])
      if (path === copiesPath) return []
      assert.equal(path, providerStatusPath)
      signal = options.signal
      return result
    }
    return render(h(GenerationPanel, { api, draft: { ...draft, generation_id: null }, dirty: false, onVersion: assert.fail }))
  }
  await show()
  const late = Promise.withResolvers()
  result = late.promise
  await click('Refresh status')
  const obsolete = signal
  result = reversed
  await show()
  assert.equal(obsolete.aborted, true)
  const panel = providers(container)
  assert.match(panel.textContent, /Live provider.*Simulated provider/)
  const confirmed = panel.textContent
  t.mock.timers.tick(5000)
  await act(async () => late.resolve({ ...providerSnapshot, revision: 77 }))
  assert.equal(panel.textContent, confirmed)
  result = providerSnapshot
  await click('Refresh status')
  assert.equal(button('Refresh status').getAttribute('disabled'), null)
  assert.equal(panel.textContent, confirmed)
  result = { ...providerSnapshot, providers: [] }
  await click('Refresh status')
  assert.match(panel.textContent, /Showing the last known status/)
  assert.ok(panel.textContent.startsWith(confirmed))
})

test('provider status refresh keeps the last check on HTTP 503, permits simulation and recovers', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T14:30:00Z') })
  let outage = false
  const statusResponse = () => outage ? new Response(null, { status: 503 })
    : Response.json({ revision: 7, providers: providerSnapshot.providers.toReversed() })
  const { container, click, button, checks, posts, versions, verifyPublicChecks } = await mountProviderWorkspace(
    t, statusResponse, { ...job('synthetic', 'succeeded'), version_number: 2, cost_credits: 5, provider_profile: 'fast' })
  const panel = providers(container)
  const initial = checks.length
  const last = panel.findAll('TIME')[0].textContent
  await click('Fast')
  outage = true
  t.mock.timers.tick(5000)
  await click('Refresh status')
  assert.equal(checks.length, initial + 1)
  assert.match(panel.textContent, /Live provider.*Simulated provider/)
  assert.equal(panel.findAll('TIME')[0].textContent, last)
  assert.match(panel.textContent, /Could not refresh provider status.*Simulated generation remains available/)
  assert.equal(button('Refresh status').getAttribute('disabled'), null)
  assert.deepEqual(posts, [])
  assert.equal(button('Fast').getAttribute('aria-pressed'), 'true')
  await click('Generate preview')
  assert.deepEqual(posts, [{ draft_id: draft.id, revision: draft.revision, provider_profile: 'fast' }])
  assert.deepEqual(versions, [2])
  assert.match(container.textContent, /Task profile · Fast/)
  for (const [lang, warning] of [
    ['zh', '刷新失败，已保留上次检查的供应商状态'],
    ['zh-Hant', '重新整理失敗，已保留上次檢查的供應商狀態'],
  ]) {
    await changeLanguage(container, lang)
    assert.ok(panel.textContent.includes(warning))
  }
  assert.equal(checks.length, initial + 1)
  outage = false
  await click('重新整理狀態')
  assert.equal(checks.length, initial + 2)
  assert.doesNotMatch(panel.textContent, /重新整理失敗/)
  assert.equal(panel.findAll('TIME')[0].textContent,
    new Date().toLocaleString('zh-Hant', { dateStyle: 'medium', timeStyle: 'medium' }))
  verifyPublicChecks()
  assert.equal(posts.length, 1)
})

test('provider status falls back to local badges on a contradictory successful response', async t => {
  const { render, container, state } = setup(t, [], { noPreview: true })
  state.providerStatus = () => ({ revision: 3, providers: [
    providerSnapshot.providers[0], { id: 'live', status: 'available', enabled: true },
  ] })
  await render()
  assert.match(container.textContent, /Provider status is unavailable/)
  assert.match(container.textContent, /Live provider · Not configured · Disabled/)
  assert.doesNotMatch(container.textContent, /Live provider · Available/)
  assert.match(providers(container).textContent, /No successful checks yet/)
  assert.equal(providers(container).findAll('TIME').length, 0)
})

test('provider status badges are localized and a status outage does not block simulated generation', async t => {
  const { render, container, click, state, language } = setup(t, [], { noPreview: true })
  state.providerStatus = async () => { throw new TypeError('synthetic status outage') }
  await render()
  assert.match(container.textContent, /Provider status is unavailable\. Simulated generation remains available\./)
  assert.ok(container.findAll('SPAN').some(node => node.textContent === 'Simulated provider · Available'))
  state.respond = () => {
    state.rows = [job('status-outage', 'queued')]
    return state.rows[0]
  }
  await click('Generate preview')
  assert.equal(state.posts[0][0], base)
  assert.ok(container.textContent.includes('Live provider · Not configured · Disabled'))
  for (const [lang, label, live, degraded, noCheck] of [
    ['zh', '模拟供应商 · 可用', '真实供应商 · 未配置 · 未启用', '供应商状态暂时不可用，仍可使用模拟生成。', '暂无成功记录'],
    ['zh-Hant', '模擬供應商 · 可用', '真實供應商 · 未設定 · 未啟用', '供應商狀態暫時無法使用，仍可使用模擬生成。', '尚無成功紀錄'],
  ]) {
    await language(lang)
    assert.ok(container.textContent.includes(label))
    assert.ok(container.textContent.includes(live))
    assert.ok(container.textContent.includes(degraded))
    assert.ok(providers(container).textContent.includes(noCheck))
  }
  state.providerStatus = () => providerSnapshot
  await click('重新整理狀態')
  assert.equal(providers(container).findAll('TIME').length, 1)
  assert.doesNotMatch(providers(container).textContent, /尚無成功紀錄|暫時無法使用/)
  assert.equal(state.posts.length, 1)
})

test('simulated provider failure is one-shot and batch retry tracks only its replacement', async t => {
  const { render, container, click, state, language, button } = setup(t, [], { noPreview: true })
  let snapshot = { paused: false, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 0 }
  state.account = () => snapshot
  await render()
  await language('zh-Hant')
  assert.ok(button('模擬失敗一次'))
  await language('zh')
  assert.ok(button('模拟失败一次'))
  await language('en')
  state.respond = () => {
    snapshot = { ...snapshot, queued_count: 1, queue_version: 1 }
    state.rows = [job('first', 'queued')]
    return state.rows[0]
  }
  await click('Simulate one failure')
  assert.deepEqual(state.posts, [[base, { draft_id: 'draft', revision: 2, provider_profile: 'balanced', simulate_failure: true }]])
  const first = state.streams.at(-1)
  snapshot = { ...snapshot, queued_count: 0, queue_version: 2 }
  state.rows = [{ ...job('first', 'running'), queue_version: 2 }]
  await act(async () => first.send({ job_id: 'first', status: 'running', attempts: 1 }))
  state.rows = [{ ...job('first', 'failed'), error_code: 'simulated_failure', queue_version: 3 }]
  snapshot = { ...snapshot, queue_version: 3, failed_count: 1, retryable_count: 1 }
  await act(async () => first.send({ job_id: 'first', status: 'failed', attempts: 1 }))
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Simulated failure.*credits were returned/)
  assert.ok(button('Retry generation'))
  assert.doesNotMatch(container.textContent, /Simulate one failure/)
  await language('zh-Hant')
  assert.match(container.textContent, /模擬失敗.*已退回/)
  state.respond = () => {
    snapshot = { ...snapshot, queued_count: 1, queue_version: 4, retryable_count: 0 }
    state.rows = [job('second', 'queued'), ...state.rows].map(row => ({ ...row, queue_version: 4 }))
    return { retried_count: 1, failed_count: 0, skipped_count: 0, retries: { first: 'second' }, queue_version: 4 }
  }
  await language('en')
  await click('Retry all my failed jobs')
  assert.deepEqual(state.posts[1], [retryFailedPath, { queue_version: 3 }])
  assert.equal(first.signal.aborted, true)
  const second = state.streams.at(-1)
  assert.equal(second.path, '/api/jobs/second/events')
  snapshot = { ...snapshot, queued_count: 0, queue_version: 5 }
  state.rows = [{ ...job('second', 'succeeded'), version_number: 3, cost_credits: 5, queue_version: 5 },
    { ...state.rows[1], queue_version: 5 }]
  await act(async () => second.send({ job_id: 'second', status: 'succeeded', attempts: 1 }))
  assert.deepEqual(state.versions, [3])
  assert.equal(state.posts.length, 2)
  assert.match(container.textContent, /V3 saved/)
})

test('simulated provider ignores stale terminal details after a newer account read and recovers by polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container } = setup(t, [job('current', 'running')])
  const detail = Promise.withResolvers()
  await render()
  state.detail = () => detail.promise
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'succeeded', attempts: 1 }))
  state.account = () => ({ queued_count: 0, queue_version: 5 })
  await act(async () => t.mock.timers.tick(2000))
  await act(async () => detail.resolve({ ...job('current', 'succeeded'), version_number: 99, queue_version: 2 }))
  assert.deepEqual(state.versions, [])
  assert.doesNotMatch(container.textContent, /V99 saved/)
  state.rows = [{ ...job('current', 'succeeded'), version_number: 6, queue_version: 5 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [6])
})

test('simulated provider cannot submit dirty drafts or describe a non-mock response as simulated', async t => {
  const dirty = setup(t, [], { noPreview: true, dirty: true })
  await dirty.render()
  assert.notEqual(dirty.button('Simulate one failure').getAttribute('disabled'), null)
  assert.notEqual(dirty.button('Generate preview').getAttribute('disabled'), null)
  const live = setup(t, [{ ...job('current', 'running'), mock: false, mock_reason: null }])
  await live.render()
  assert.equal(live.container.findAll('STRONG').some(node => node.getAttribute('class') === 'generation-mode'), false)
  assert.doesNotMatch(live.container.textContent, /Simulate one failure|test tone/)
  assert.equal(live.container.findAll('PROGRESS').length, 0)
})

test('simulated provider rechecks a late submit receipt without resubmitting the draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click } = setup(t, [], { noPreview: true })
  let version = 1
  state.account = () => ({ queued_count: 1, queue_version: version })
  await render()
  const receipt = Promise.withResolvers()
  state.respond = () => receipt.promise
  await click('Generate preview')
  version = 5
  await act(async () => t.mock.timers.tick(2000))
  const reads = []
  state.rows = [{ ...job('new', 'succeeded'), version_number: 7, queue_version: 5, cost_credits: 5 }]
  state.detail = path => { reads.push(path); return state.rows[0] }
  await act(async () => receipt.resolve({ ...state.rows[0], version_number: 99, queue_version: 2 }))
  assert.deepEqual(state.versions, [7])
  assert.deepEqual(reads, [base + '/new'])
  assert.equal(state.posts.length, 1)
  assert.doesNotMatch(container.textContent, /V99 saved/)
})

test('simulated provider rejects unrelated stream details without moving the queue version', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container } = setup(t, [job('current', 'running')])
  await render()
  state.detail = () => ({ ...job('other', 'succeeded'), version_number: 91, queue_version: 100 })
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'succeeded', attempts: 1 }))
  assert.deepEqual(state.versions, [])
  state.rows = [{ ...job('current', 'succeeded'), version_number: 8, queue_version: 2 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [8])
  assert.doesNotMatch(container.textContent, /V91 saved|Retry history/)
})

test('simulated provider waits for a committed version number before reporting success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, button } = setup(t, [job('current', 'running')])
  await render()
  const stream = state.streams.at(-1)
  state.detail = () => ({ ...job('current', 'succeeded'), version_number: null, queue_version: 2 })
  await act(async () => stream.send({ job_id: 'current', status: 'succeeded', attempts: 1 }))
  assert.deepEqual(state.versions, [])
  assert.doesNotMatch(container.textContent, /Vnull saved/)
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  assert.ok(button('Completed (0)'))
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '2')
  state.rows = [{ ...job('current', 'succeeded'), version_number: 4, queue_version: 2 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [4])
  assert.match(container.textContent, /V4 saved/)
  assert.ok(button('Completed (1)'))
})

test('simulated provider rechecks a late retry of an older revision before replacing the preview', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, click, container } = setup(t, [job('current', 'running'), job('old', 'failed', 1)])
  const receipt = Promise.withResolvers()
  state.respond = () => receipt.promise
  await render()
  await click('Retry generation · Revision 1')
  state.account = () => ({ queued_count: 0, queue_version: 5 })
  await act(async () => t.mock.timers.tick(2000))
  const reads = []
  state.detail = path => {
    reads.push(path)
    return { ...job('retry', 'succeeded', 1), queue_version: 5, version_number: 8, cost_credits: 5 }
  }
  state.history = () => new Promise(() => {})
  await act(async () => receipt.resolve({ ...job('retry', 'queued', 1), queue_version: 2 }))
  assert.deepEqual(reads, [base + '/retry'])
  assert.deepEqual(state.posts, [[base + '/old/replay', undefined]])
  assert.deepEqual(state.versions, [8])
  assert.match(container.textContent, /Revision 1.*V8 saved/)
  assert.ok(!state.streams.some(stream => stream.path === '/api/jobs/retry/events'))
})

test('simulated provider keeps a newer account version while retry history is being refreshed', async t => {
  const { render, state, container, click } = setup(t, [job('current', 'failed')])
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  state.respond = () => {
    state.historyError = true
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 5 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 2, retries: { current: 'new' } }
  }
  await click('Retry all my failed jobs')
  state.historyError = false
  state.rows = [{ ...job('new', 'succeeded'), queue_version: 3, version_number: 99, cost_credits: 5 },
    { ...job('current', 'failed'), queue_version: 3 }]
  await click('Retry history')
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Waiting for the new preview/)
  assert.doesNotMatch(container.textContent, /V99 saved/)
  state.rows = state.rows.map(row => ({ ...row, queue_version: 5 }))
  state.rows[0].version_number = 6
  await click('Retry history')
  assert.deepEqual(state.versions, [6])
  assert.equal(state.posts.length, 1)
})

test('simulated provider keeps polling a running preview after stale history and a late detail', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container } = setup(t, [job('current', 'running')])
  await render()
  const detail = Promise.withResolvers()
  state.detail = () => detail.promise
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'succeeded', attempts: 1 }))
  state.account = () => ({ queued_count: 0, queue_version: 5 })
  await act(async () => t.mock.timers.tick(2000))
  await act(async () => detail.resolve({ ...job('current', 'succeeded'), queue_version: 2, version_number: 99 }))
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [])
  assert.match(container.textContent, /Retry history/)
  state.rows = [{ ...job('current', 'succeeded'), queue_version: 5, version_number: 7, cost_credits: 5 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [7])
  assert.doesNotMatch(container.textContent, /Retry history|Reconnect to progress|V99 saved/)
  const reads = state.historyReads
  await act(async () => t.mock.timers.tick(4000))
  assert.equal(state.historyReads, reads)
})

test('simulated provider never adopts a queued detail in response to a terminal event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container } = setup(t, [job('current', 'running')])
  await render()
  state.detail = () => ({ ...job('current', 'queued'), attempts: 1, queue_version: 100 })
  await act(async () => state.streams.at(-1).send({ job_id: 'current', status: 'failed', attempts: 1 }))
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '2')
  state.rows = [{ ...job('current', 'failed'), queue_version: 2, error_code: 'simulated_failure' }]
  await act(async () => t.mock.timers.tick(2000))
  assert.match(container.textContent, /Simulated failure.*credits were returned/)
  assert.deepEqual(state.versions, [])
})

test('simulated provider ignores an old attempt even after a new claim on the same stream', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container } = setup(t, [job('current', 'running')])
  await render()
  const stream = state.streams.at(-1)
  state.rows = [{ ...job('current', 'running'), attempts: 2, queue_version: 3 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.equal(state.streams.at(-1), stream)
  state.detail = () => ({ ...job('current', 'succeeded'), attempts: 1, queue_version: 100, version_number: 99 })
  await act(async () => stream.send({ job_id: 'current', status: 'succeeded', attempts: 1 }))
  assert.deepEqual(state.versions, [])
  state.rows = [{ ...job('current', 'succeeded'), attempts: 2, queue_version: 3, version_number: 6, cost_credits: 5 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [6])
  assert.doesNotMatch(container.textContent, /V99 saved|Retry history/)
})

test('simulated provider reopens only the saved job and revision before publishing a version', async t => {
  const { render, state, click, container } = setup(t, [job('current', 'running')])
  const done = { ...job('current', 'succeeded'), version_number: 99, cost_credits: 5 }
  state.detail = () => ({ ...done, id: 'other' })
  await render()
  assert.deepEqual(state.versions, [])
  state.detail = () => ({ ...done, revision: 1 })
  await click('Retry')
  assert.deepEqual(state.versions, [])
  state.detail = () => ({ ...done, version_number: 5 })
  await click('Retry')
  assert.deepEqual(state.versions, [5])
  assert.match(container.textContent, /V5 saved/)
  assert.deepEqual(state.posts, [])
})

test('simulated provider lets a saved draft switch language, fail once and retry without saving again', async t => {
  const { render, state, language, click, button, container } = setup(t, [], { tree: true })
  state.nodes = []
  await render()
  await language('zh-Hant')
  assert.doesNotMatch(container.textContent, /Unsaved changes|請先儲存修改/)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  assert.equal(button('生成試聽').getAttribute('disabled'), null)
  state.respond = () => {
    state.rows = [{ ...job('once', 'queued'), provider_profile: 'high_quality', mock_reason: 'missing_key' }]
    return state.rows[0]
  }
  await click('高品質')
  await click('模擬失敗一次')
  await click('快速')
  const first = state.streams.at(-1)
  state.rows = [{ ...job('once', 'failed'), provider_profile: 'high_quality', error_code: 'simulated_failure', queue_version: 3 }]
  await act(async () => first.send({ job_id: 'once', status: 'failed', attempts: 1 }))
  assert.match(container.textContent, /模擬失敗.*積分已退回/)
  await language('zh')
  state.respond = () => {
    state.rows = [{ ...job('single', 'queued'), provider_profile: 'high_quality' }, ...state.rows].map(row => ({ ...row, queue_version: 4 }))
    return state.rows[0]
  }
  await click('重试生成')
  assert.deepEqual(state.posts, [
    [base, { draft_id: draft.id, revision: 2, provider_profile: 'high_quality', simulate_failure: true }],
    [base, { draft_id: draft.id, revision: 2, provider_profile: 'high_quality', retry_of: 'once' }],
  ])
  assert.equal(button('快速').getAttribute('aria-pressed'), 'true')
  assert.match(container.textContent, /任务档位 · 高质量/)
  assert.equal(state.streams.at(-1).path, '/api/jobs/single/events')
  assert.equal(first.signal.aborted, true)
  assert.doesNotMatch(container.textContent, /Unsaved changes|模拟失败一次/)
})

test('simulated provider keeps draft edit protection when changing the queue schedule or language', async t => {
  const { render, state, language, container, button } = setup(t, [], { tree: true })
  state.nodes = []
  state.account = () => emptyQueue
  await render()
  const schedule = container.findAll('SELECT').find(s => s.textContent.includes('In 1 hour'))
  await act(async () => { schedule.value = 'hour'; schedule.emit('change') })
  assert.equal(button('Generate preview').getAttribute('disabled'), null)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  const kind = container.findAll('SELECT').find(s => s.getAttribute('aria-label') === 'Section type 1')
  await act(async () => { kind.value = 'chorus'; kind.emit('change') })
  await language('zh-Hant')
  assert.match(container.textContent, /Unsaved changes/)
  assert.notEqual(button('生成試聽').getAttribute('disabled'), null)
  assert.notEqual(button('模擬失敗一次').getAttribute('disabled'), null)
  assert.equal(button('Save draft').getAttribute('disabled'), null)
  assert.deepEqual(state.posts, [])
})

test('simulated provider reloads an undecodable preview without resubmitting or charging again', async t => {
  const { render, state, container, click, language, button } = setup(t, [], { tree: true })
  state.nodes = []
  await render()
  state.respond = () => {
    state.rows = [{ ...job('saved', 'succeeded'), version_number: 2, version_id: 'child',
      audio_url: base + '/saved/audio', cost_credits: 5 }]
    return state.rows[0]
  }
  await click('Generate preview')
  const player = container.findAll('AUDIO')[0]
  const url = player.getAttribute('src')
  // StrictMode may have started and aborted an initial read on mount.
  const beforeRetry = state.audioReads
  const reads = state.treeReads
  await act(async () => player.emit('error'))
  assert.ok(button('Reload audio'))
  await language('zh')
  assert.ok(button('重新加载音频'))
  await language('zh-Hant')
  await click('重新載入音訊')
  assert.notEqual(container.findAll('AUDIO')[0].getAttribute('src'), url)
  assert.equal(state.audioReads, beforeRetry + 1)
  assert.equal(state.audio, base + '/saved/audio')
  assert.equal(state.treeReads, reads)
  assert.deepEqual(state.posts, [[base, { draft_id: 'draft', revision: 2, provider_profile: 'balanced' }]])
  assert.match(container.textContent, /已儲存 V2 · 已扣 5 點積分/)
})

test('simulated provider keeps a committed result when a running receipt arrives at the same queue version', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click } = setup(t, [], { noPreview: true })
  const receipt = Promise.withResolvers()
  state.account = () => ({ queued_count: 1, queue_version: 1 })
  state.respond = () => receipt.promise
  await render()
  await click('Generate preview')
  // A second tab already started this revision. Completing a running job
  // does not change its position or increment the shared queue version.
  const running = { ...job('shared', 'running'), queue_version: 2 }
  state.account = () => ({ queued_count: 0, queue_version: 2 })
  state.rows = [running]
  await act(async () => t.mock.timers.tick(2000))
  state.rows = [{ ...running, status: 'succeeded', version_number: 6, cost_credits: 5 }]
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [6])
  state.history = () => new Promise(() => {})
  await act(async () => receipt.resolve(running))
  assert.match(container.textContent, /V6 saved/)
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '3')
  assert.deepEqual(state.streams, [])
  assert.deepEqual(state.versions, [6])
  assert.equal(state.posts.length, 1)
})

test('simulated provider ignores an obsolete attempt of a batch retry on a different revision', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, state, container, click } = setup(t, [job('old', 'failed', 1)], { noPreview: true })
  state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 1, queue_version: 1 })
  await render()
  state.respond = () => {
    state.rows = [{ ...job('next', 'running', 1), attempts: 2, queue_version: 5 },
      { ...job('old', 'failed', 1), queue_version: 5 }]
    state.account = () => ({ queued_count: 0, failed_count: 1, retryable_count: 0, queue_version: 5 })
    return { retried_count: 1, failed_count: 0, skipped_count: 0, queue_version: 2, retries: { old: 'next' } }
  }
  await click('Retry all my failed jobs')
  state.rows[0] = { ...state.rows[0], status: 'succeeded', version_number: 99, attempts: 1 }
  await act(async () => t.mock.timers.tick(2000))
  assert.deepEqual(state.versions, [])
  assert.match(container.findAll('ARTICLE')[0].textContent, /Generating/)
  state.rows[0] = { ...state.rows[0], version_number: 7, attempts: 2 }
  await click('Retry history')
  assert.deepEqual(state.versions, [7])
  assert.equal(state.posts.length, 1)
})

test('version batch deleting the open draft retires the editor and keeps the deletion receipt', async t => {
  const { render, state, click, container } = setup(t, [], { tree: true })
  state.nodes = [{ id: 'original', version_number: 1, parent_version_id: null, is_draft: true,
    status: null, mock: null, favorite: false, is_release: false, rating: null, created_at: '2030-01-01T00:00:00Z' }]
  state.respond = path => {
    assert.equal(path, '/api/songs/song/versions/batch')
    const { action } = state.posts.at(-1)[1]
    if (action === 'delete') state.nodes = []
    return [{ version_id: 'original', status: action === 'delete' ? 'deleted' : 'ready' }]
  }
  await render()
  await click('Select V1')
  await click('Preview deletion')
  assert.match(container.textContent, /V1 · Current draft · Will be deleted/)
  await click('Delete listed leaves')
  assert.match(container.textContent, /V1 · Deleted/)
  assert.match(container.textContent, /This draft was deleted/)
  assert.doesNotMatch(container.textContent, /Save draft|Generate preview/)
  assert.match(container.textContent, /All drafts/)
})

test('deleting an older version keeps the submitted preview stream, pause choice and cancellation refund', async t => {
  const { render, state, click, container, button } = setup(t, [], { tree: true })
  const original = { id: 'original', version_number: 1, parent_version_id: null, is_draft: true,
    status: null, mock: null, favorite: false, is_release: false, rating: null, created_at: '2030-01-01T00:00:00Z' }
  state.nodes = [original, { ...original, id: 'old', version_number: 2, parent_version_id: 'original',
    is_draft: false, mock: true, status: 'succeeded' }]
  const oldJob = { ...job('old-job', 'succeeded', 1), version_number: 2, version_id: 'old', cost_credits: 5 }
  state.rows = [oldJob]
  state.account = () => ({ ...emptyQueue, ...accountQueue(state.rows) })
  state.respond = path => {
    if (path === base) {
      state.rows = [job('fresh', 'queued'), oldJob]
      return state.rows[0]
    }
    if (path === base + '/fresh/cancel') {
      state.rows[0] = { ...job('fresh', 'cancelled'), queue_version: 2 }
      return state.rows[0]
    }
    assert.equal(path, '/api/songs/song/versions/batch')
    const { action } = state.posts.at(-1)[1]
    if (action === 'delete') {
      state.nodes = [original]
      state.rows[1] = { ...oldJob, version_id: null, version_number: null }
    }
    return [{ version_id: 'old', status: action === 'delete' ? 'deleted' : 'ready' }]
  }
  await render()
  await click('Generate preview')
  const stream = state.streams.at(-1)
  assert.equal(stream.signal.aborted, false)
  const schedule = () => container.findAll('SELECT').find(s => s.textContent.includes('In 1 hour'))
  await act(async () => { schedule().value = 'hour'; schedule().emit('change') })
  const reads = state.historyReads
  await click('Select V2')
  await click('Preview deletion')
  await click('Delete listed leaves')
  assert.match(container.textContent, /V2 · Deleted/)
  assert.equal(stream.signal.aborted, false, 'deleting the previous output must keep the new job connected')
  assert.ok(state.historyReads > reads)
  assert.equal(schedule().value, 'hour')
  assert.equal(container.findAll('PROGRESS')[0].getAttribute('value'), '1')
  assert.equal(button('Cancel queued job').getAttribute('disabled'), null)
  await click('Cancel queued job')
  assert.equal(stream.signal.aborted, true)
  assert.match(container.textContent, /credits were returned/i)
  assert.equal(state.posts.filter(([url]) => url.endsWith('/cancel')).length, 1)
  assert.equal(state.posts.filter(([url]) => url === base).length, 1)
})

test('deleting the displayed preview hides its player but preserves the successful job in all languages', async t => {
  const { render, state, click, container, language } = setup(t, [], { tree: true })
  const root = { id: 'original', version_number: 1, parent_version_id: null, is_draft: true,
    status: null, mock: null, favorite: false, is_release: false, rating: null, created_at: '2030-01-01T00:00:00Z' }
  state.nodes = [root]
  await render()
  state.respond = path => {
    if (path === base) {
      state.nodes.push({ ...root, id: 'output', version_number: 2, parent_version_id: root.id,
        is_draft: false, status: 'succeeded', mock: true })
      state.rows = [{ ...job('done', 'succeeded'), version_number: 2, version_id: 'output',
        audio_url: base + '/done/audio', cost_credits: 5 }]
      return state.rows[0]
    }
    assert.equal(path, '/api/songs/song/versions/batch')
    const deleting = state.posts.at(-1)[1].action === 'delete'
    if (deleting) state.nodes = [root]
    // Deliberately leave the history response stale.
    return [{ version_id: 'output', status: deleting ? 'deleted' : 'ready' }]
  }
  await click('Generate preview')
  assert.ok(container.findAll('AUDIO').length)
  await click('Select V2')
  await click('Preview deletion')
  await click('Delete listed leaves')
  assert.equal(container.findAll('AUDIO').length, 0)
  assert.match(container.textContent, /This preview version was deleted/)
  assert.match(container.textContent, /Completed \(1\)/)
  assert.doesNotMatch(container.textContent, /Generate preview|Saved V2/)
  await language('zh')
  assert.match(container.textContent, /此试听版本已删除/)
  await language('zh-Hant')
  assert.match(container.textContent, /此試聽版本已刪除/)
  assert.equal(state.posts.length, 3)
})

const selectedPath = historyPath + '/batch'
const selectionPanel = container => container.findAll('SECTION').find(el => el.getAttribute('class') === 'job-selection')
const selectionQuote = (action, items, queue_version = 1) => ({ action, preview: true, queue_version, items })
const selectedItem = (job_id, status, credits) => ({ job_id, status, credits })

test('selected jobs preview exact failures including hidden choices and follow only the confirmed replacement', async t => {
  const { render, state, click, button, container, language } = setup(t, [
    job('current', 'failed'), job('older', 'failed', 1), job('other', 'queued'), job('similar', 'failed'),
  ], { dirty: true })
  await render()
  await click('Select job · Revision 2 · current')
  await click('Select job · Revision 1 · older')
  assert.notEqual(button('Select job · Revision 2 · other').getAttribute('disabled'), null)
  await click('Queued (1)')
  assert.equal(state.posts.length, 0)
  state.respond = () => selectionQuote('retry', [selectedItem('current', 'ready', 5), selectedItem('older', 'insufficient', 0)])
  await click('Preview selected retries')
  const input = { action: 'retry', job_ids: ['current', 'older'], queue_version: 1 }
  assert.deepEqual(state.posts, [[selectedPath, input]])
  assert.match(selectionPanel(container).textContent, /Credits to reserve · 5.*current · Ready · 5.*older · Insufficient credits · 0/)
  await language('zh')
  assert.match(selectionPanel(container).textContent, /预计冻结积分 · 5/)
  await language('zh-TW')
  assert.match(selectionPanel(container).textContent, /預計凍結積分 · 5/)
  const pending = Promise.withResolvers()
  state.respond = () => pending.promise
  await act(async () => {
    const confirm = button('確認重試所選任務')
    confirm.emit('click')
    confirm.emit('click')
  })
  assert.deepEqual(state.posts, [[selectedPath, input], [selectedPath, { ...input, confirmed_credits: [5, 0] }]])
  state.rows = [job('replacement', 'queued'), ...state.rows].map(row => ({ ...row, queue_version: 2 }))
  await act(async () => pending.resolve({ action: 'retry', queue_version: 2, preview: false, items: [
    { ...selectedItem('current', 'retried', 5), replacement_id: 'replacement' }, selectedItem('older', 'insufficient', 0),
  ] }))
  await language('en')
  assert.match(selectionPanel(container).textContent, /Credits reserved · 5.*Retry queued · 5 → replacement.*Insufficient credits · 0/)
  assert.deepEqual(state.streams.map(item => item.path), ['/api/jobs/replacement/events'])
  assert.equal(state.posts.length, 2)
})

test('selected jobs cancel running and queued holds with actual amounts and retain failed and unselected jobs', async t => {
  const { render, state, click, button, container, language } = setup(t, [
    job('current', 'running'), job('one', 'queued', 1), job('keep', 'queued', 3),
  ])
  await render()
  const stream = state.streams.at(-1)
  await act(async () => stream.send({ job_id: 'current', attempts: 1, status: 'running', stage: 'saving' }))
  assert.match(container.textContent, /Saving the WAV preview/)
  await click('Select job · Revision 2 · current')
  await click('Select job · Revision 1 · one')
  state.respond = () => selectionQuote('cancel', [selectedItem('current', 'ready', 7), selectedItem('one', 'ready', 3)])
  await click('Preview selected cancellations')
  assert.match(selectionPanel(container).textContent, /Credits to refund · 10/)
  assert.ok(!stream.signal.aborted)
  state.respond = () => {
    state.rows = [job('current', 'cancelled'), ...state.rows.slice(1)].map(row => ({ ...row, queue_version: 2 }))
    return { action: 'cancel', preview: false, queue_version: 2,
      items: [selectedItem('current', 'cancelled', 7), selectedItem('one', 'failed', 0)] }
  }
  await click('Confirm selected cancellations')
  assert.deepEqual(state.posts.at(-1), [selectedPath, {
    action: 'cancel', job_ids: ['current', 'one'], queue_version: 1, confirmed_credits: [7, 3],
  }])
  assert.match(selectionPanel(container).textContent, /Credits refunded · 7.*current · Cancelled · 7.*one · Operation failed · 0/)
  assert.ok(stream.signal.aborted)
  assert.ok(button('Queued (2)'))
  assert.doesNotMatch(container.textContent, /Your 5 credits were returned/)
  assert.match(container.textContent, /Cancelled · Credits refunded · 7/)
  await click('Show progress events')
  const replay = state.streams.at(-1)
  assert.notEqual(replay, stream)
  await act(async () => {
    replay.send({ job_id: 'current', sequence: 1, attempts: 1, status: 'running', stage: 'saving' })
    replay.send({ job_id: 'current', sequence: 2, attempts: 1, status: 'cancelled' })
  })
  assert.match(container.findAll('ARTICLE')[0].textContent, /Saving the WAV preview.*Cancelled/)
  await language('zh')
  assert.match(container.textContent, /已取消 · 已退还积分 · 7/)
  await language('zh-TW')
  assert.match(container.textContent, /已取消 · 已退還積分 · 7/)
})

test('selected jobs conflict and lost confirmation require new quotes without automatic retries', async t => {
  const { render, state, click, container, button } = setup(t, [job('old', 'failed', 1)], { noPreview: true })
  await render()
  await click('Select job · Revision 1 · old')
  const quote = () => selectionQuote('retry', [selectedItem('old', 'ready', 5)], state.rows[0].queue_version)
  state.respond = quote
  await click('Preview selected retries')
  state.respond = () => {
    state.rows[0].queue_version = 2
    throw new RequestError('Changed', '已变化', 409)
  }
  await click('Confirm selected retries')
  assert.match(selectionPanel(container).textContent, /Jobs or queue changed/)
  assert.equal(state.posts.length, 2)
  state.respond = quote
  await click('Preview selected retries')
  assert.equal(state.posts.at(-1)[1].queue_version, 2)
  state.respond = () => { throw new TypeError() }
  await click('Confirm selected retries')
  assert.match(selectionPanel(container).textContent, /Could not verify the result/)
  assert.ok(button('Preview selected retries'))
  assert.equal(state.posts.length, 4)
})

test('selected jobs legacy failure, empty views and changing a selection never authorize a skipped job', async t => {
  const { render, state, click, container, button, language } = setup(t, [
    job('legacy', 'failed'), job('done', 'cancelled'),
  ], { noPreview: true })
  await render()
  await click('Cancelled (1)')
  assert.match(selectionPanel(container).textContent, /No failed, queued or running jobs/)
  await click('All (2)')
  await click('Select job · Revision 2 · legacy')
  state.respond = () => selectionQuote('retry', [selectedItem('legacy', 'unsettled', 0)])
  await click('Preview selected retries')
  assert.match(selectionPanel(container).textContent, /No selected jobs can proceed.*unverified/)
  assert.notEqual(button('Confirm selected retries').getAttribute('disabled'), null)
  await language('zh')
  await click('清空任务选择')
  await language('zh-TW')
  assert.match(selectionPanel(container).textContent, /每批最多 50 項/)
  assert.equal(state.posts.length, 1)
})

test('selected jobs discard a pending quote after an account change with the same IDs', async t => {
  const options = { noPreview: true, accountId: 'first' }
  const { render, state, click, container, button } = setup(t, [job('same', 'failed')], options)
  const late = Promise.withResolvers()
  state.respond = () => late.promise
  await render()
  await click('Select job · Revision 2 · same')
  await click('Preview selected retries')
  options.accountId = 'next'
  await render()
  await act(async () => late.resolve(selectionQuote('retry', [selectedItem('same', 'ready', 5)])))
  assert.equal(button('Select job · Revision 2 · same').getAttribute('aria-pressed'), 'false')
  assert.doesNotMatch(selectionPanel(container).textContent, /Credits to reserve|Confirm selected retries/)
})

for (const available of [0, 5]) {
  test(`selected jobs recheck funding after a top-up with ${available} credits and no queue change`, async t => {
    const { render, state, click, container, button, language } = setup(t, [
      job('a', 'failed', 1), job('b', 'failed', 2), job('keep', 'queued', 3),
    ], { noPreview: true })
    await render()
    await click('Select job · Revision 2 · b')
    await click('Select job · Revision 1 · a')
    await click('Queued (1)')
    const input = { action: 'retry', queue_version: 1, job_ids: ['b', 'a'] }
    state.respond = () => selectionQuote('retry', [
      selectedItem('b', available ? 'ready' : 'insufficient', available),
      selectedItem('a', 'insufficient', 0),
    ])
    await click('Preview selected retries')
    assert.match(selectionPanel(container).textContent, /Insufficient credits/)
    if (!available) assert.notEqual(button('Confirm selected retries').getAttribute('disabled'), null)
    assert.deepEqual(state.posts, [[selectedPath, input]])

    // A credit top-up does not change job IDs, statuses or the queue version.
    const pending = Promise.withResolvers()
    state.respond = () => pending.promise
    await click('Preview selected retries')
    assert.deepEqual(state.posts, [[selectedPath, input], [selectedPath, input]])
    assert.doesNotMatch(selectionPanel(container).textContent, /Confirm selected retries/)
    assert.notEqual(button('Preview selected retries').getAttribute('disabled'), null)
    await act(async () => pending.resolve(selectionQuote('retry', [
      selectedItem('b', 'ready', 5), selectedItem('a', 'ready', 5),
    ])))
    await language('zh')
    assert.match(selectionPanel(container).textContent, /预计冻结积分 · 10/)
    await language('zh-TW')
    assert.match(selectionPanel(container).textContent, /預計凍結積分 · 10/)
    assert.equal(state.posts.length, 2)
    state.respond = () => {
      state.rows = [job('new-b', 'queued', 2), job('new-a', 'queued', 1), ...state.rows]
        .map(row => ({ ...row, queue_version: 2 }))
      return { action: 'retry', preview: false, queue_version: 2, items: input.job_ids.map(id =>
        ({ ...selectedItem(id, 'retried', 5), replacement_id: 'new-' + id })) }
    }
    await click('確認重試所選任務')
    assert.equal(state.posts.length, 3)
    assert.deepEqual(state.posts[2], [selectedPath, { ...input, confirmed_credits: [5, 5] }])
    assert.match(selectionPanel(container).textContent, /已凍結積分 · 10/)
  })
}

test('preview stages advance in the saved draft and allow direct cancellation even without history', async t => {
  const { state, render, click, language, button, container } = setup(t, [job('current', 'running')])
  state.historyError = true
  await render()
  const stream = state.streams.at(-1)
  const bar = () => container.findAll('PROGRESS')[0]
  const send = (stage, attempts = 1, job_id = 'current') =>
    act(async () => stream.send({ job_id, attempts, status: 'running', stage }))
  await send('preparing')
  assert.equal(bar().getAttribute('aria-valuetext'), 'Preparing the saved revision')
  await send('rendering')
  assert.match(container.textContent, /Attempt 1 · Generating the test tone/)
  const value = Number(bar().getAttribute('value'))
  assert.ok(value > 2 && value < 3)
  await send('saving', 1, 'foreign')
  await send('preparing')
  assert.equal(Number(bar().getAttribute('value')), value)
  await language('zh')
  assert.match(container.textContent, /第 1 次尝试 · 正在生成测试音/)
  assert.ok(button('取消本次试听'))
  await language('zh-Hant')
  await send('saving')
  assert.equal(bar().getAttribute('aria-valuetext'), '正在儲存 WAV 試聽')
  assert.ok(Number(bar().getAttribute('value')) > value)
  assert.ok(button('取消本次試聽'))
  await language('en')
  state.respond = () => ({ ...job('current', 'cancelled'), queue_version: 2 })
  await click('Cancel this preview')
  assert.deepEqual(state.posts, [[base + '/current/cancel', undefined]])
  assert.equal(stream.signal.aborted, true)
  assert.equal(bar(), undefined)
  assert.match(container.textContent, /Cancelled\. Your 5 credits were returned/)
  assert.doesNotMatch(container.textContent, /Saving the WAV preview|Cancel this preview/)
})

test('preview stages replay the completed attempt on demand, switch languages and never resubmit', async t => {
  const done = { ...job('done', 'succeeded'), version_id: 'version', version_number: 2, cost_credits: 5 }
  const { state, render, click, language, container } = setup(t, [done], { noPreview: true })
  await render()
  assert.deepEqual(state.streams, [])
  await click('Show progress events')
  const stream = state.streams.at(-1)
  assert.equal(stream.path, '/api/jobs/done/events')
  assert.match(container.textContent, /Loading progress events/)
  await act(async () => {
    const stages = [undefined, 'preparing', 'rendering', 'saving']
    stream.send({ job_id: 'done', sequence: 1, status: 'queued', attempts: 0 })
    stages.forEach((stage, i) => stream.send({ job_id: 'done', sequence: i + 2, status: 'running', stage, attempts: 1 }))
    stream.send({ job_id: 'done', sequence: 6, status: 'succeeded', attempts: 1 })
  })
  const list = () => container.findAll('ARTICLE')[0].findAll('OL')[0]
  assert.equal(list().findAll('LI').length, 6)
  assert.match(list().textContent, /Preparing the saved revision.*Generating the test tone.*Saving the WAV preview/)
  await language('zh')
  assert.match(list().textContent, /正在准备已保存的修订.*正在保存 WAV 试听/)
  await language('zh-Hant')
  assert.match(list().textContent, /正在準備已儲存的修訂.*正在儲存 WAV 試聽/)
  await click('收合進度事件')
  assert.equal(list(), undefined)
  assert.equal(state.streams.length, 1)
  assert.deepEqual(state.posts, [])
})

test('preview stages reject a mismatched terminal, support read-only retry and abort on account change', async t => {
  const options = { noPreview: true, accountId: 'one' }
  const { state, render, click, container } = setup(t, [job('prior', 'failed')], options)
  await render()
  await click('Show progress events')
  await act(async () => state.streams.at(-1).send({ job_id: 'prior', sequence: 1, status: 'cancelled', attempts: 1 }))
  assert.match(container.textContent, /Unable to load progress events/)
  await click('Reload events')
  const pending = state.streams.at(-1)
  assert.equal(state.streams.length, 2)
  assert.match(container.textContent, /Loading progress events/)
  options.accountId = 'two'
  state.rows = []
  await render()
  assert.equal(pending.signal.aborted, true)
  assert.doesNotMatch(container.textContent, /Show progress events|Hide progress events|Loading progress events|Reload events/)
  assert.equal(container.findAll('ARTICLE').length, 0)
  assert.deepEqual(state.posts, [])
})

function mockDecision(provider, next_provider = null, backoff_seconds = 0, retryable = next_provider ? true : null) {
  return { provider, next_provider, retryable, backoff_seconds, max_attempts: 3 }
}

test('automatic recovery from the saved editor shows each failover and one final version in three languages', async t => {
  const { render, click, state, language, container, button } = setup(t, [], { tree: true })
  state.nodes = []
  state.respond = () => {
    state.rows = [job('recovery', 'queued')]
    return state.rows[0]
  }
  await render()
  assert.equal(button('Simulate failover').getAttribute('type'), 'button')
  await language('zh')
  assert.ok(button('模拟自动重试'))
  await language('zh-TW')
  assert.ok(button('模擬連續故障'))
  await language('en')
  await click('Simulate failover')
  assert.deepEqual(state.posts, [[base, {
    draft_id: 'draft', revision: 2, provider_profile: 'balanced', simulate_recovery: 'failover',
  }]])
  const stream = state.streams.at(-1)
  const send = (status, attempts, recovery, error_code = null, stage) =>
    act(async () => stream.send({ job_id: 'recovery', attempts, status, recovery, error_code, stage }))
  await send('running', 1, mockDecision('mock_a'))
  await send('queued', 1, mockDecision('mock_a', 'mock_b', 1), 'provider_unavailable')
  assert.match(container.textContent, /Provider failoverMock A → Mock BAttempt 1\/3 · Backoff 1 s/)
  await send('running', 2, mockDecision('mock_b'))
  await send('running', 2, undefined, null, 'rendering')
  await send('queued', 1, mockDecision('mock_a', 'mock_b', 1), 'provider_unavailable')
  assert.match(container.textContent, /Using backup providerMock BAttempt 2\/3/)
  assert.doesNotMatch(container.textContent, /Backoff 1 s/)
  await language('zh')
  await send('queued', 2, mockDecision('mock_b', 'mock_c', 2), 'provider_rate_limited')
  assert.match(container.textContent, /供应商故障转移模拟 B → 模拟 C尝试 2\/3 · 退避 2 秒/)
  await language('zh-Hant')
  assert.match(container.textContent, /供應商故障轉移模擬 B → 模擬 C嘗試 2\/3 · 退避 2 秒/)
  const finalRecovery = mockDecision('mock_c')
  await send('running', 3, finalRecovery)
  state.rows = [{ ...job('recovery', 'succeeded'), attempts: 3, version_number: 7, version_id: 'v7',
    queue_version: 6, cost_credits: 5, recovery: finalRecovery }]
  await send('succeeded', 3, finalRecovery)
  assert.match(container.textContent, /已復原並產生成功模擬 C嘗試 3\/3/)
  await language('en')
  assert.match(container.textContent, /Recovered successfullyMock CAttempt 3\/3.*V7 saved/)
  assert.equal(state.posts.length, 1)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
})

test('automatic recovery history distinguishes backoff, exhaustion and permanent errors without resubmitting', async t => {
  const terminal = mockDecision('mock_c', null, 0, true)
  const done = { ...job('done', 'failed'), attempts: 3, error_code: 'provider_timeout', recovery: terminal }
  const permanent = { ...job('reject', 'failed'), error_code: 'invalid_input',
    recovery: mockDecision('mock_a', null, 0, false) }
  const { state, render, container, click, language } = setup(t, [done, permanent], { noPreview: true })
  await render()
  assert.match(container.textContent, /Automatic retries exhaustedMock CAttempt 3\/3/)
  assert.match(container.textContent, /No automatic retry for this errorMock AAttempt 1\/3/)
  await click('Show progress events')
  const stream = state.streams.at(-1)
  await act(async () => {
    let sequence = 0
    const emit = (status, attempts, recovery, error_code) =>
      stream.send({ job_id: 'done', sequence: ++sequence, status, attempts, recovery, error_code })
    emit('queued', 0)
    emit('running', 1, mockDecision('mock_a'))
    emit('queued', 1, mockDecision('mock_a', 'mock_b', 1), 'provider_unavailable')
    emit('running', 2, mockDecision('mock_b'))
    emit('queued', 2, mockDecision('mock_b', 'mock_c', 2), 'provider_rate_limited')
    emit('running', 3, mockDecision('mock_c'))
    emit('failed', 3, terminal, 'provider_timeout')
  })
  const audit = () => container.findAll('ARTICLE')[0].findAll('OL')[0].textContent
  assert.match(audit(), /Mock A → Mock B.*Backoff 1 s.*Mock B → Mock C.*Backoff 2 s.*Automatic retries exhausted/)
  await language('zh-TW')
  assert.match(audit(), /模擬 A → 模擬 B.*已用盡自動重試次數.*供應商回應逾時/)
  assert.equal(state.streams.length, 1)
  assert.deepEqual(state.posts, [])
})

test('automatic recovery displays a same-provider retry and respects dirty draft protection', async t => {
  const { render, click, state, container } = setup(t, [], { noPreview: true })
  state.respond = () => {
    state.rows = [job('retry', 'queued')]
    return state.rows[0]
  }
  await render()
  await click('Simulate a retry')
  assert.equal(state.posts[0][1].simulate_recovery, 'retry_once')
  await act(async () => state.streams.at(-1).send({
    job_id: 'retry', status: 'queued', attempts: 1, error_code: 'provider_pending',
    recovery: mockDecision('mock_a', 'mock_a', 1),
  }))
  assert.match(container.textContent, /Automatic retryMock AAttempt 1\/3 · Backoff 1 s/)
  assert.doesNotMatch(container.textContent, /Mock A →/)
  const dirty = setup(t, [], { noPreview: true, dirty: true })
  await dirty.render()
  for (const label of ['Simulate a retry', 'Simulate failover', 'Simulate repeated outages']) {
    assert.notEqual(dirty.button(label).getAttribute('disabled'), null)
  }
})
