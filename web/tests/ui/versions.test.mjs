import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, Locale, LyricLines, mount, renderToStaticMarkup, RequestError, VersionTree } from './render.mjs'

function versions(t, numbers = [12, 34]) {
  const ui = mount(t)
  const initial = numbers.map((number, index) => ({
    id: 'id-' + number, version_number: number, parent_version_id: index ? 'id-12' : null,
    created_at: '2026-02-03T04:05:06Z', is_draft: false, status: 'succeeded',
    mock: true, favorite: !index, is_release: false, rating: index ? 2 : 4, blind_wins: 0, blind_total: 0,
    has_lyrics: true,
  }))
  // Deliberately reuse the same version IDs in otherwise independent test libraries.
  const libraries = new Map()
  const state = { lang: 'en', account: 'one', songId: 'song', latest: null, reads: 0, writes: [] }
  const results = new Map()
  state.initial = initial
  state.batches = []
  state.searches = []
  state.savedText = {}
  state.roundWrites = []
  state.clearCalls = []
  state.historyReads = 0
  const bytes = new WeakMap()
  const sources = new Map()
  state.audio = []
  state.lyricReads = []
  state.comparisons = []
  state.lyrics = { a: [], b: [] }
  state.restoreWrites = []
  state.noLyrics = false
  state.sheetReads = []
  state.revoked = []
  t.mock.method(globalThis.URL, 'createObjectURL', blob => {
    if (blob.type.startsWith('text/markdown')) state.download = blob
    const url = 'blob:clip-' + sources.size
    sources.set(url, bytes.get(blob))
    return url
  })
  t.mock.method(globalThis.URL, 'revokeObjectURL', url => state.revoked.push(url))
  const api = async (url, { method, body, responseType, signal }) => {
    const scope = JSON.stringify([state.account, state.songId])
    if (!libraries.has(scope)) {
      const seed = globalThis.structuredClone(initial)
      if (state.noLyrics) seed[1].has_lyrics = false
      libraries.set(scope, seed)
    }
    const nodes = libraries.get(scope)
    if (url.startsWith('/api/blind-results')) {
      const { account, songId } = state
      if (!results.has(account)) results.set(account, new Map())
      const rounds = results.get(account)
      if (url === '/api/blind-results' && method === 'DELETE') {
        state.clearCalls.push(account)
        if (state.pendingClear) await state.pendingClear
        if (state.failClear) throw new TypeError()
        rounds.clear()
        for (const [key, library] of libraries) {
          if (JSON.parse(key)[0] !== account) continue
          for (const node of library) Object.assign(node, { blind_wins: 0, blind_total: 0 })
        }
        return
      }
      if (url === '/api/blind-results' && !method) {
        state.historyReads++
        if (state.failHistory) throw new TypeError()
        return [...rounds.values()].reverse().slice(0, 20)
      }
      const round_id = url.split('/').at(-1)
      const pick = JSON.parse(body)
      state.roundWrites.push({ method, url, pick })
      if (state.pendingRound) {
        state.roundSignal = signal
        await state.pendingRound
        signal.throwIfAborted()
      }
      if (state.failRound) throw new TypeError()
      const winner = nodes.find(node => node.id === pick.winner_id)
      const loser = nodes.find(node => node.id === pick.loser_id)
      if (!rounds.has(round_id)) {
        rounds.set(round_id, {
          ...pick, round_id, song_id: songId, song_title: 'Synthetic ' + songId,
          winner_number: winner.version_number, loser_number: loser.version_number,
          played_at: new Date(Date.UTC(2026, 1, 3, 4, 5, rounds.size)).toISOString(),
        })
        winner.blind_wins++
        winner.blind_total++
        loser.blind_total++
      }
      if (state.loseReply) throw new TypeError()
      if (state.emptyReply) return
      return [winner, loser].map(({ id: version_id, blind_wins, blind_total }) =>
        ({ version_id, blind_wins, blind_total }))
    }
    if (url.endsWith('/audio') && responseType === 'blob') {
      state.audio.push(url)
      if (state.failAudio === url) throw new TypeError()
      const blob = new globalThis.Blob(['synthetic'])
      bytes.set(blob, url)
      return blob
    }
    if (url === `/api/songs/${state.songId}/release-sheet` && !method) {
      state.sheetReads.push(url)
      state.sheetSignal = signal
      const release = nodes.find(node => node.is_release)
      if (!release || state.sheet === null) throw new TypeError()
      const sheet = { ...release, version_id: release.id, song_title: 'Synthetic song', ...state.sheet }
      // Simulate an API that can return even after an abort.
      if (state.pendingSheet) await state.pendingSheet
      return sheet
    }
    if (url === `/api/songs/${state.songId}/version-search` && method === 'POST') {
      const { query } = JSON.parse(body)
      state.searches.push({ url, query, signal })
      if (state.failSearch) throw new TypeError()
      if (state.delayedSearch) return state.delayedSearch
      return nodes.filter(node => [
        'V' + node.version_number, node.change_summary ?? '', ...state.savedText[node.id] ?? [],
      ].some(text => text.toLowerCase().includes(query.toLowerCase()))).map(node => node.id)
    }
    if (url === `/api/songs/${state.songId}/versions/batch` && method === 'POST') {
      const payload = JSON.parse(body)
      state.batches.push(payload)
      if (state.batchReply) return state.batchReply(payload, nodes)
      const { action, version_ids } = payload
      const parents = new Set(nodes.map(node => node.parent_version_id))
      return version_ids.map(version_id => {
        const node = nodes.find(row => row.id === version_id)
        if (!node || state.missing === version_id) return { version_id, status: 'unavailable' }
        if (action === 'favorite' || action === 'unfavorite') {
          node.favorite = action === 'favorite'
          return { version_id, status: node.favorite ? 'favorited' : 'unfavorited' }
        }
        if (parents.has(version_id) || state.newParent === version_id) return { version_id, status: 'has_children' }
        if (state.referenced === version_id) return { version_id, status: 'in_use' }
        if (action === 'preview_delete') return { version_id, status: 'ready' }
        nodes.splice(nodes.indexOf(node), 1)
        return { version_id, status: 'deleted' }
      })
    }
    if (url.startsWith('/api/songs/')) {
      state.reads++
      if (state.delayed) {
        state.readSignal = signal
        return state.delayed
      }
      if (state.offline) throw new TypeError()
      return globalThis.structuredClone(nodes)
    }
    const [, , , id, field] = url.split('/')
    const node = nodes.find(item => item.id === id)
    if (field === 'compare') {
      state.comparisons.push({ url, method, signal })
      return state.readPair()
    }
    if (field === 'lyrics-diff') {
      state.lyricReads.push({ url, method, body, signal })
      if (state.failLyrics) throw new TypeError()
      return state.lyrics
    }
    if (field === 'reuse') {
      if (id === state.missing) throw new Error('Missing snapshot')
      return {
        source: { version_id: id, version_number: node.version_number },
        genes: { genre: 'genre-' + id }, choruses: [],
        audio_url: state.silent === id ? undefined : '/api/generations/' + id + '/audio',
      }
    }
    if (field === 'restore-lyrics' && method === 'POST') {
      const payload = JSON.parse(body)
      state.restoreWrites.push({ url, payload, signal })
      if (state.failRestore) throw state.failRestore
      const next = {
        id: 'restored-' + (nodes.length + 1), version_number: Math.max(...nodes.map(item => item.version_number)) + 1,
        parent_version_id: payload.parent_version_id, created_at: '2026-02-04T04:05:06Z', is_draft: false,
        status: null, mock: null, favorite: false, is_release: false, rating: null,
        blind_wins: 0, blind_total: 0, has_lyrics: true,
      }
      nodes.push(next)
      return { id: next.id, song_id: state.songId, version_number: next.version_number, parent_version_id: next.parent_version_id }
    }
    if (method !== 'PUT') throw new Error('Unexpected request')
    state.writes.push([url, JSON.parse(body)])
    if (state.pendingWrite) {
      state.writeSignal = signal
      await state.pendingWrite
      signal.throwIfAborted()
    }
    if (state.failSave) throw new Error('Save failed')
    if (field === 'release') {
      const { release } = JSON.parse(body)
      if (release) for (const item of nodes) item.is_release = false
      node.is_release = release
      if (state.loseReleaseReply) throw new TypeError()
      return
    }
    Object.assign(node, JSON.parse(body))
    if (field === 'tags' && state.loseTagReply) throw new TypeError()
  }
  const show = () => ui.render(h(Locale.Provider, { value: state.lang }, h('form', null,
    h(VersionTree, {
      key: state.account, api: (...args) => api(...args), songId: state.songId, latest: state.latest,
      currentId: state.currentId ?? 'draft', revision: state.revision ?? 1,
      allowReuse: !state.dirty, base: {}, onReuse: assert.fail,
    }),
    state.draftAudio && h('audio'),
  )))
  const compare = async () => {
    await ui.click('Set as A · V12')
    await ui.click('Set as B · V34')
  }
  const metadata = () => ui.container.findAll('TABLE').find(el => el.getAttribute('class') === 'version-comparison')?.textContent
  const dialog = () => ui.container.findAll('DIALOG')[0]
  const player = () => ui.container.findAll('AUDIO')[0]
  const playing = () => act(async () => player().emit('playing'))
  const source = () => sources.get(player().currentSrc)
  return { ...ui, state, show, compare, metadata, dialog, player, playing, source }
}

const savedPair = {
  a: { id: 'id-12', song_id: 'song', version_number: 12, lyrics: ['start\r\nold\nend'],
    params: { direction: { genre: 'folk' }, seed: 0 }, model: null, cost_credits: 0, created_at: '2026-01-01T01:00:00Z' },
  b: { id: 'id-34', song_id: 'song', version_number: 34, lyrics: ['start', 'new\nextra\nend'],
    params: { direction: { genre: 'rock' }, profile: 'fast', seed: 0 }, model: 'mock', cost_credits: 5, created_at: '2026-01-02T01:00:00Z' },
}
const comparisonPanel = container => container.findAll('SECTION').find(el => el.getAttribute('class') === 'version-diff')

test('version comparison empty and single-version trees require no comparison reads', async t => {
  const { show, click, container, state } = versions(t, [])
  await show()
  await click('Compare versions')
  assert.match(comparisonPanel(container).textContent, /No saved versions to compare/)
  state.delayed = [{ ...savedPair.a, parent_version_id: null, rating: null, status: null }]
  await click('Reload versions')
  assert.match(comparisonPanel(container).textContent, /Save another version/)
  assert.equal(state.comparisons.length, 0)
})

test('version comparison rejects duplicates and aligns lyrics, parameters, credits and dates in three languages', async t => {
  const { show, click, container, state } = versions(t)
  state.readPair = () => savedPair
  await show()
  await click('Compare versions')
  const panel = () => comparisonPanel(container)
  const choose = (index, value) => act(async () => {
    const picker = panel().findAll('SELECT')[index]
    picker.value = value
    picker.emit('change')
  })
  await choose(0, 'id-12')
  await choose(1, 'id-12')
  assert.match(panel().textContent, /Choose two different versions/)
  assert.equal(state.comparisons.length, 0)
  await choose(1, 'id-34')
  const count = state.comparisons.length
  assert.ok(count && state.comparisons.every(row => !row.method && row.url === '/api/versions/id-12/compare/id-34'))
  assert.equal(state.lyricReads.length, 0)
  assert.match(panel().textContent, /Credits spent05.*ModelNot setmock/)
  assert.equal(panel().findAll('TIME').length, 2)
  assert.match(panel().textContent, /Changed parameters · 2.*direction.genreDifferent"folk""rock".*profileDifferentNot set"fast".*seedSame00/)
  const edits = panel().findAll('TR').find(row => row.findAll('DEL').length)
  assert.deepEqual(edits.findAll('TD').map(td => td.getAttribute('class')), ['removed', 'added'])
  assert.match(edits.textContent, /− old.*\+ new/)
  assert.equal(panel().findAll('INS').length, 2)
  await click('Version tree language · 简体中文')
  assert.match(panel().textContent, /版本对比.*创建时间.*消耗积分.*新增 2.*删除 1.*生成参数/)
  await click('版本树语言 · 繁體中文')
  assert.match(panel().textContent, /版本比較.*建立時間.*消耗點數.*新增 2.*刪除 1.*生成參數/)
  assert.equal(state.comparisons.length, count)
  await click('清除比較')
  assert.doesNotMatch(panel().textContent, /old|extra|mock/)
})

test('version comparison rejects cross-song and inaccessible pairs, retries invalid reads and drops late responses', async t => {
  const { show, click, container, state, compare } = versions(t, [12, 34, 56])
  const panel = () => comparisonPanel(container)
  await show()
  await compare()
  state.readPair = () => { throw new RequestError('conflict', '冲突', 409, 'different_songs') }
  await click('Compare versions')
  assert.match(panel().textContent, /Choose versions of the same song/)
  state.readPair = () => { throw new RequestError('missing', '缺失', 404) }
  await click('Retry comparison')
  assert.match(panel().textContent, /A version is unavailable/)
  state.readPair = () => ({ ...savedPair, b: { ...savedPair.b, cost_credits: -1 } })
  await click('Retry comparison')
  assert.match(panel().textContent, /Could not load this comparison/)
  const pending = Promise.withResolvers()
  state.readPair = () => pending.promise
  await click('Retry comparison')
  const last = state.comparisons.at(-1)
  state.readPair = () => ({ ...savedPair, b: { ...savedPair.b, song_id: 'other', id: 'id-56', version_number: 56 } })
  await click('Set as B · V56')
  assert.equal(last.signal.aborted, true)
  await act(async () => pending.resolve(savedPair))
  assert.match(panel().textContent, /Choose versions of the same song/)
  assert.doesNotMatch(panel().textContent, /old|extra|folk/)
  state.readPair = () => ({ a: { ...savedPair.a, lyrics: [], params: {} }, b: { ...savedPair.b, lyrics: [], params: {} } })
  await click('Set as B · V34')
  assert.match(panel().textContent, /Neither version has saved lyrics.*No saved generation parameters/)
})

function lyricPanel(container) {
  return container.findAll('SECTION').find(el => el.getAttribute('class') === 'lyric-diff')
}

test('version tree switches its core labels to Traditional Chinese without rereading the tree', async t => {
  const { show, state, container, click } = versions(t)
  await show()
  const reads = state.reads
  assert.match(container.textContent, /Version tree/)
  await click('Version tree language · 繁體中文')
  assert.match(container.textContent, /版本樹/)
  assert.match(container.textContent, /評分由高至低/)
  assert.match(container.textContent, /模擬供應商/)
  assert.equal(state.reads, reads)
  assert.equal(container.findAll('BUTTON').find(button => button.textContent === '版本樹語言 · 繁體中文').getAttribute('aria-pressed'), 'true')
})

test('S22 HTML escapes unchanged, removed and added lyrics in all three languages', () => {
  const special = `</td><script>"&'</script>`
  const long = '長'.repeat(3900)
  const pair = { a: [special, 'A' + special], b: [special, long + special] }
  for (const lang of ['en', 'zh', 'zh-Hant']) {
    const html = renderToStaticMarkup(h(LyricLines, { pair, lang }))
    assert.doesNotMatch(html, /<script>/i)
    assert.equal(html.split('&lt;/td&gt;&lt;script&gt;&quot;&amp;&#x27;&lt;/script&gt;').length, 4)
    assert.ok(html.includes(long))
  }
})

test('S22 replacing either side and reloading cannot revive a stale pair', async t => {
  const { state, show, compare, click, container } = versions(t, [12, 34, 56])
  const pending = Promise.withResolvers()
  state.lyrics = pending.promise
  await show()
  await compare()
  const { signal } = state.lyricReads.at(-1)
  await click('繁體中文')
  state.lyrics = { a: ['second A'], b: ['first B'] }
  await click('Set as A · V56')
  assert.equal(signal.aborted, true)
  assert.equal(state.lyricReads.at(-1).url, '/api/versions/id-56/lyrics-diff/id-34')
  assert.match(lyricPanel(container).textContent, /歌詞對比 · A · V56 → B · V34.*second A.*first B/)
  state.lyrics = { a: ['second A'], b: ['second B'] }
  await click('Set as B · V12')
  await act(async () => pending.resolve({ a: ['stale pair'], b: [] }))
  assert.equal(state.lyricReads.at(-1).url, '/api/versions/id-56/lyrics-diff/id-12')
  assert.match(lyricPanel(container).textContent, /歌詞對比 · A · V56 → B · V12.*second A.*second B/)
  assert.doesNotMatch(container.textContent, /stale pair|first B/)
  state.lyrics = { a: ['after reload'], b: ['after reload'] }
  await click('Reload versions')
  assert.match(lyricPanel(container).textContent, /無差異。.*after reload/)
  assert.equal(state.writes.length, 0)
})

test('S22 reads A → B independently from reuse, renders literal text, and never writes', async t => {
  const { state, show, click, container } = versions(t)
  const special = '<script>alert("x")</script> & <img src=x> ' + '詞'.repeat(3900)
  state.lyrics = { a: ['first\r\nold', 'last'], b: ['first', special, 'last'] }
  state.dirty = true
  state.missing = 'id-34'
  await show()
  await click('Set as B · V34')
  assert.equal(state.lyricReads.length, 0)
  await click('Set as A · V12')
  const panel = lyricPanel(container)
  assert.equal(panel.getAttribute('lang'), 'en')
  assert.match(panel.textContent, /Lyric diff · A · V12 → B · V34/)
  assert.match(panel.textContent, /Read-only · Saved lyrics only/)
  assert.match(panel.textContent, /Added 1.*Removed 1.*Unchanged 2/)
  const rows = panel.findAll('TBODY')[0].findAll('TR')
  assert.deepEqual(rows.map(row => row.childNodes.map(cell => cell.textContent)), [
    ['1', '1', '=', 'first'], ['2', '', '−', 'old'], ['', '2', '+', special], ['3', '3', '=', 'last'],
  ])
  assert.equal(panel.findAll('SCRIPT').length + panel.findAll('IMG').length, 0)
  await click('Favorites')
  assert.equal(lyricPanel(container), panel)
  await click('Clear comparison')
  assert.equal(lyricPanel(container), undefined)
  assert.ok(state.lyricReads.length)
  for (const { url, method, body } of state.lyricReads) {
    assert.equal(url, '/api/versions/id-12/lyrics-diff/id-34')
    assert.equal(method ?? 'GET', 'GET')
    assert.equal(body, undefined)
  }
  assert.deepEqual(state.writes, [])
  assert.deepEqual(state.roundWrites, [])
  assert.deepEqual(state.clearCalls, [])
})

test('S22 restores either selected lyric side into a new child version without replacing history', async t => {
  const { state, show, compare, click, container } = versions(t)
  state.currentId = 'id-12'
  state.lyrics = { a: ['Current line'], b: ['Older line'] }
  await show()
  await compare()
  await click('Restore B lyrics as new version')
  assert.deepEqual(state.restoreWrites[0].payload, { parent_version_id: 'id-12' })
  assert.match(container.textContent, /Restored lyrics as a new version/)
  const restored = container.findAll('LI').find(item => item.textContent.includes('V35'))
  assert.ok(restored)
  assert.match(restored.textContent, /Parent V12/)
  assert.match(restored.textContent, /V35/)
  await click('繁體中文')
  assert.match(container.textContent, /將 B 歌詞恢復為新版本/)
  await click('English')
  assert.match(container.textContent, /Restore A lyrics as new version/)
})

test('S22 gives an explicit empty restore state when a selected version has no saved lyrics', async t => {
  const { state, show, compare, button, container } = versions(t)
  state.noLyrics = true
  await show()
  await compare()
  const restore = button('Restore B lyrics as new version')
  assert.notEqual(restore.getAttribute('disabled'), null)
  assert.match(restore.getAttribute('title'), /no saved lyrics to restore/)
  assert.equal(state.restoreWrites.length, 0)
  assert.match(container.textContent, /no saved lyrics to restore/i)
})

test('S22 identical lyrics follow the interface and support all three panel languages without refetch', async t => {
  const { state, show, compare, click, container, button } = versions(t)
  state.lyrics = { a: ['詞\r\nverse'], b: ['詞', 'verse'] }
  await show()
  await compare()
  const panel = lyricPanel(container)
  const reads = state.lyricReads.length
  assert.match(panel.textContent, /No differences\..*Unchanged 2/)
  state.lang = 'zh'
  await show()
  assert.match(panel.textContent, /歌词对比.*只读 · 仅对比已保存的歌词.*无差异。.*删除 0.*未变 2/)
  await click('繁體中文')
  assert.equal(panel.getAttribute('lang'), 'zh-Hant')
  assert.equal(button('繁體中文').getAttribute('aria-pressed'), 'true')
  assert.match(panel.textContent, /歌詞對比.*唯讀 · 僅對比已儲存的歌詞.*無差異。.*刪除 0.*未變 2/)
  await click('English')
  assert.match(panel.textContent, /No differences\./)
  assert.equal(state.lyricReads.length, reads)
  assert.equal(state.writes.length, 0)
})

test('S22 a malformed HTTP 200 keeps the comparison visible with a localized lyric error', async t => {
  const { state, show, compare, container, metadata, click } = versions(t)
  state.lyrics = { a: ['partial lyric'], b: null }
  await show()
  await compare()
  const panel = lyricPanel(container)
  const reads = state.lyricReads.length
  assert.match(metadata(), /A · V12B · V34/)
  assert.equal(panel.findAll('P').find(p => p.getAttribute('role') === 'alert')?.textContent,
    'Could not load saved lyrics.')
  assert.match(panel.textContent, /Retry lyric diff/)
  assert.equal(panel.findAll('TABLE').length, 0)
  assert.doesNotMatch(panel.textContent, /partial lyric|No differences|No saved lyrics/)
  await click('简体中文')
  assert.match(panel.textContent, /无法读取已保存的歌词。重试歌词对比/)
  await click('繁體中文')
  assert.match(panel.textContent, /無法讀取已儲存的歌詞。重試歌詞對比/)
  assert.equal(state.lyricReads.length, reads)
  assert.deepEqual(state.writes, [])
})

test('S22 double-clicking lyric retry sends just one read while the response is pending', async t => {
  const { state, show, compare, button, container } = versions(t)
  state.lyrics = { a: 'wrong type', b: [] }
  await show()
  await compare()
  const reads = state.lyricReads.length
  const retry = button('Retry lyric diff')
  const pending = Promise.withResolvers()
  state.lyrics = pending.promise
  await act(async () => {
    retry.emit('click')
    retry.emit('click')
  })
  const panel = lyricPanel(container)
  assert.equal(state.lyricReads.length, reads + 1)
  assert.match(panel.textContent, /Loading saved lyrics/)
  assert.doesNotMatch(panel.textContent, /Retry lyric diff/)
  await act(async () => pending.resolve({ a: [], b: [] }))
  assert.match(panel.textContent, /Neither version has saved lyrics/)
  assert.equal(state.lyricReads.length, reads + 1)
})

test('S22 retry recovers from malformed lyric responses without changing the pair', async t => {
  const { state, show, compare, click, container } = versions(t)
  state.lyrics = null
  await show()
  await compare()
  const panel = lyricPanel(container)
  await click('简体中文')
  for (const invalid of [{ a: ['old', 42], b: [] }, { a: [], b: [{}] }, { a: [] }]) {
    state.lyrics = invalid
    await click('重试歌词对比')
    assert.match(panel.textContent, /无法读取已保存的歌词。/)
    assert.equal(panel.findAll('TABLE').length, 0)
  }
  state.lyrics = { a: ['before'], b: ['after'] }
  await click('重试歌词对比')
  assert.match(panel.textContent, /歌词对比 · A · V12 → B · V34.*新增 1.*删除 1.*before.*after/)
  assert.doesNotMatch(panel.textContent, /无法读取|重试歌词对比/)
  assert.deepEqual(state.writes, [])
})

test('S22 handles missing lyrics, reverse selection, retry, and a saved draft revision', async t => {
  const { state, show, click, container } = versions(t)
  state.currentId = 'id-12'
  state.failLyrics = true
  await show()
  await click('Set as A · V34')
  await click('Set as B · V12')
  assert.equal(state.lyricReads.at(-1).url, '/api/versions/id-34/lyrics-diff/id-12')
  const panel = lyricPanel(container)
  assert.match(panel.textContent, /Could not load saved lyrics/)
  assert.doesNotMatch(panel.textContent, /No differences/)
  await click('繁體中文')
  assert.match(panel.textContent, /無法讀取已儲存的歌詞/)
  state.failLyrics = false
  await click('重試歌詞對比')
  assert.match(panel.textContent, /無差異。.*兩個版本都沒有已儲存的歌詞/)
  state.lyrics = { a: [], b: ['fresh'] }
  state.revision = 2
  await show()
  assert.match(panel.textContent, /A · 沒有已儲存的歌詞。.*新增 1.*fresh/)
  await click('简体中文')
  assert.match(panel.textContent, /A · 没有已保存的歌词。.*新增 1/)
  assert.equal(state.writes.length, 0)
})

for (const scope of ['songId', 'account']) {
  test('S22 discards a late lyric response after changing ' + scope, async t => {
    const { state, show, compare, container } = versions(t)
    const pending = Promise.withResolvers()
    state.lyrics = pending.promise
    await show()
    await compare()
    assert.match(lyricPanel(container).textContent, /Loading saved lyrics/)
    const { signal } = state.lyricReads.at(-1)
    state[scope] = 'other'
    state.lyrics = { a: ['new scope'], b: [] }
    await show()
    assert.equal(signal.aborted, true)
    assert.equal(lyricPanel(container), undefined)
    await compare()
    await act(async () => pending.resolve({ a: ['stale lyric'], b: [] }))
    assert.match(lyricPanel(container).textContent, /B · No saved lyrics\..*Removed 1.*new scope/)
    assert.doesNotMatch(container.textContent, /stale lyric/)
  })
}

test('initial failure, failed automatic and manual refresh, confirmed state and song/account boundaries', async t => {
  const { state, show, click, container, compare, metadata } = versions(t)
  state.offline = true
  await show()
  assert.match(container.textContent, /Could not load versions/)
  assert.equal(container.findAll('LI').length, 0)
  state.offline = false
  await click('Reload versions')
  await compare()
  await click('V34 · Rating 5/5')
  const before = state.reads
  const requests = [...state.audio]
  state.latest = 35
  state.offline = true
  await show()
  assert.match(container.textContent, /Could not refresh versions/)
  assert.match(metadata(), /Rating4 \/ 55 \/ 5FavoriteYesNo/)
  await show()
  assert.equal(state.reads, before + 1)
  await click('Reload versions')
  assert.equal(container.findAll('LI').length, 2)
  assert.match(metadata(), /5 \/ 5/)
  assert.deepEqual(state.audio, requests)
  state.offline = false
  await click('Reload versions')
  assert.doesNotMatch(container.textContent, /Could not refresh/)
  state.offline = true
  state.songId = 'other'
  await show()
  assert.doesNotMatch(container.textContent, /V12|V34|refresh versions/)
  state.offline = false
  await click('Reload versions')
  assert.equal(container.findAll('LI').length, 2)
  state.account = 'two'
  state.offline = true
  await show()
  assert.match(container.textContent, /Could not load versions/)
  assert.equal(container.findAll('LI').length, 0)
})

for (const id of ['id-12', 'id-34']) {
  test('metadata stays live and retry restores genes when /reuse fails for ' + id, async t => {
    const { state, show, compare, metadata, container, click } = versions(t)
    state.missing = id
    await show()
    await compare()
    assert.match(metadata(), /A · V12B · V34SourceGenerated preview · RootGenerated preview · Parent V12/)
    assert.match(metadata(), /Rating4 \/ 52 \/ 5FavoriteYesNo/)
    assert.match(container.textContent, /Missing snapshot/)
    assert.doesNotMatch(container.textContent, /Fuse genes|genre-id-/)
    await click('Add to favorites V34')
    assert.match(metadata(), /FavoriteYesYes/)
    state.missing = null
    await click('Retry')
    assert.match(container.textContent, /genre-id-12genre-id-34.*Fuse genes/)
  })
}

test('a failed reload preserves a write error and a successful reload clears it', async t => {
  const { state, show, click, container, button } = versions(t)
  await show()
  state.failSave = true
  await click('V12 · Rating 1/5')
  assert.match(container.textContent, /Save failed/)
  assert.equal(button('V12 · Rating 4/5').getAttribute('aria-pressed'), 'true')
  state.offline = true
  await click('Reload versions')
  assert.match(container.textContent, /Save failed/)
  state.offline = false
  await click('Reload versions')
  assert.doesNotMatch(container.textContent, /Save failed|Could not refresh/)
})

function anonymous(dialog) {
  assert.equal(dialog.getAttribute('open'), '')
  const attributes = dialog.findAll().flatMap(el => Object.values(el.attributes)).join(' ')
  const content = dialog.textContent + ' ' + attributes
  assert.doesNotMatch(content, /V\d|id-\d|A\/B|\b[AB]\b|★|♥|genre-|Rating|Favorite|Parent|Root|Generated|Fusion|评分|收藏|基因|版本|生成/i)
}

const first = '/api/generations/id-12/audio'
const second = '/api/generations/id-34/audio'
const chooseFirst = 'I prefer this one · Clip 1'
const chooseSecond = 'I prefer this one · Clip 2'

for (const [draw, expected, winner, label] of [
  [0, [first, second], chooseSecond, 'Clip 2 · B · V34'],
  [0.5, [second, first], chooseFirst, 'Clip 1 · B · V34'],
]) {
  test('blind order ' + draw + ' stays anonymous until playback and choice, then records the mapped pair without changing feedback', async t => {
    const { state, show, compare, click, button, dialog, source, player, playing, metadata } = versions(t)
    await show()
    await compare()
    const requests = [...state.audio]
    await click('Favorites')
    await click('Play A · V12')
    const regular = player()
    t.mock.method(Math, 'random', () => draw)
    await click('Blind listening')
    assert.ok(regular.paused && !regular.src)
    anonymous(dialog())
    assert.equal(button(chooseFirst).getAttribute('disabled'), '')
    await click('Play Clip 1')
    assert.equal(source(), expected[0])
    await playing()
    await click('Play Clip 2')
    assert.equal(source(), expected[1])
    assert.equal(button(chooseSecond).getAttribute('disabled'), '')
    await playing()
    anonymous(dialog())
    await click(winner)
    assert.ok(dialog().textContent.includes('Your pick · ' + label))
    assert.match(dialog().textContent, /A · V12/)
    assert.deepEqual(state.writes, [])
    assert.deepEqual(state.roundWrites.map(row => row.pick), [{ winner_id: 'id-34', loser_id: 'id-12' }])
    state.failSave = true
    await click('Add to favorites')
    assert.match(dialog().textContent, /Save failed/)
    state.failSave = false
    await click('Add to favorites')
    assert.doesNotMatch(dialog().textContent, /Save failed/)
    assert.equal(button('In favorites').getAttribute('disabled'), '')
    await click('Give 5 stars')
    assert.equal(button('Rated 5 stars').getAttribute('disabled'), '')
    assert.deepEqual(state.writes, [
      ['/api/versions/id-34/favorite', { favorite: true }],
      ['/api/versions/id-34/favorite', { favorite: true }],
      ['/api/versions/id-34/rating', { rating: 5 }],
    ])
    const blind = player()
    await click('Exit blind listening')
    assert.ok(blind.paused && !blind.src)
    assert.equal(dialog(), undefined)
    assert.equal(button('Favorites').getAttribute('aria-pressed'), 'true')
    assert.match(metadata(), /A · V12B · V34.*Rating4 \/ 55 \/ 5FavoriteYesYes/)
    assert.equal(button('V34 · Rating 5/5').getAttribute('aria-pressed'), 'true')
    await click('Play B · V34')
    assert.equal(source(), second)
    assert.deepEqual(state.audio, requests)
    await click('Clear comparison')
    assert.equal(state.revoked.length, 2)
  })
}

test('a new draw on re-entry, early exit, localized reveal and automatic refresh keep the correct mapping', async t => {
  const { state, show, compare, dialog, click, button, source, playing, metadata } = versions(t)
  await show()
  await compare()
  const requests = [...state.audio]
  let draw = 0.9
  t.mock.method(Math, 'random', () => draw)
  await click('Blind listening')
  await click('Play Clip 1')
  assert.equal(source(), second)
  await playing()
  await act(async () => dialog().emit('cancel'))
  assert.equal(dialog(), undefined)
  assert.deepEqual(state.writes, [])
  draw = 0.1
  await click('Blind listening')
  assert.equal(button(chooseFirst).getAttribute('disabled'), '')
  await click('Play Clip 1')
  assert.equal(source(), first)
  await playing()
  draw = 0.9
  state.lang = 'zh'
  state.latest = 35
  await show()
  anonymous(dialog())
  assert.match(dialog().textContent, /本轮战绩会保存到你的账号/)
  await click('试听 片段 2')
  await playing()
  assert.equal(source(), second)
  anonymous(dialog())
  await click('更喜欢这个 · 片段 1')
  assert.match(dialog().textContent, /你的选择 · 片段 1 · A · V12/)
  assert.equal(button('已收藏').getAttribute('disabled'), '')
  await click('给 5 星')
  assert.deepEqual(state.writes, [['/api/versions/id-12/rating', { rating: 5 }]])
  await click('退出盲听')
  assert.match(metadata(), /评分5 \/ 52 \/ 5收藏状态已收藏未收藏/)
  assert.deepEqual(state.audio, requests)
})

test('missing or failed audio cannot start blind listening and an audio retry unlocks it', async t => {
  const { state, show, compare, click, container, button, player } = versions(t)
  state.silent = 'id-12'
  await show()
  await compare()
  assert.match(container.textContent, /Blind listening needs two saved previews/)
  assert.ok(!container.findAll('BUTTON').some(el => el.textContent === 'Blind listening'))
  await click('Clear comparison')
  state.silent = null
  state.failAudio = second
  await compare()
  assert.equal(button('Blind listening').getAttribute('disabled'), '')
  state.failAudio = null
  await click('Reload audio B · V34')
  assert.equal(button('Blind listening').getAttribute('disabled'), null)
  t.mock.method(player(), 'play', async () => {
    throw Object.assign(new Error(), { name: 'NotSupportedError' })
  }, { times: 1 })
  await click('Play A · V12')
  assert.equal(button('Blind listening').getAttribute('disabled'), '')
  await click('Reload audio A · V12')
  assert.equal(button('Blind listening').getAttribute('disabled'), null)
})

test('a late refresh cannot restore the old account, and a fresh read takes precedence over its failure', async t => {
  const { state, show, compare, container, metadata, button } = versions(t)
  await show()
  await compare()
  const old = Promise.withResolvers()
  state.delayed = old.promise
  state.latest = 36
  await show()
  assert.match(metadata(), /V12/)
  assert.equal(button('Blind listening').getAttribute('disabled'), '')
  state.account = 'two'
  state.delayed = null
  state.offline = true
  await show()
  assert.equal(state.readSignal.aborted, true)
  await act(async () => old.resolve([{ version_number: 999, id: 'stale' }]))
  assert.doesNotMatch(container.textContent, /V12|V34|V999/)
  assert.match(container.textContent, /Could not load versions/)
  state.offline = false
  state.latest = 37
  await show()
  assert.equal(container.findAll('LI').length, 2)
  assert.equal(metadata(), undefined)
  assert.doesNotMatch(container.textContent, /Could not load versions/)
})

test('entry silences the draft and a blocked play cannot unlock the choice', async t => {
  const { state, show, compare, player, click, dialog, container, button, playing } = versions(t)
  state.draftAudio = true
  await show()
  await compare()
  const draft = container.findAll('AUDIO')[1]
  await draft.play()
  await click('Blind listening')
  assert.ok(draft.paused)
  await click('Play Clip 2')
  await playing()
  player().play = async () => { throw new Error('blocked') }
  await click('Play Clip 1')
  assert.match(dialog().textContent, /Press play in the audio controls/)
  assert.equal(button(chooseSecond).getAttribute('disabled'), '')
  anonymous(dialog())
  // Continue with the native audio controls.
  player().paused = false
  await act(async () => player().emit('play'))
  await playing()
  assert.doesNotMatch(dialog().textContent, /Press play in the audio controls/)
  assert.equal(button(chooseFirst).getAttribute('disabled'), null)
  await click('Exit blind listening')
  assert.deepEqual(state.writes, [])
})

test('switching accounts aborts a pending winner write and discards the round and its audio', async t => {
  const { state, show, compare, click, dialog, player, button, playing, container } = versions(t)
  await show()
  await compare()
  t.mock.method(Math, 'random', () => 0.99)
  await click('Blind listening')
  await click('Play Clip 2')
  await playing()
  await click('Play Clip 1')
  await playing()
  await click(chooseSecond)
  assert.match(dialog().textContent, /Your pick · Clip 2 · A · V12/)
  const request = Promise.withResolvers()
  state.pendingWrite = request.promise
  await click('Give 5 stars')
  assert.equal(button('Give 5 stars').getAttribute('disabled'), '')
  assert.deepEqual(state.writes, [['/api/versions/id-12/rating', { rating: 5 }]])
  const audio = player()
  state.account = 'two'
  await show()
  assert.equal(state.writeSignal.aborted, true)
  assert.ok(audio.paused && !audio.src)
  assert.equal(state.revoked.length, 2)
  assert.equal(dialog(), undefined)
  await act(async () => request.reject(new Error('late failure')))
  assert.doesNotMatch(container.textContent, /late failure|Your pick/)
  assert.equal(button('V12 · Rating 4/5').getAttribute('aria-pressed'), 'true')
})

test('automatic recovery after a failed manual reload preserves the active round and both blobs', async t => {
  const { state, show, compare, click, dialog, player, playing, source, container } = versions(t)
  await show()
  await compare()
  state.offline = true
  await click('Reload versions')
  assert.match(container.textContent, /Could not refresh/)
  const requests = [...state.audio]
  t.mock.method(Math, 'random', () => 0.75)
  await click('Blind listening')
  const original = player()
  await click('Play Clip 1')
  await playing()
  assert.equal(source(), second)
  state.offline = false
  state.latest = 35
  await show()
  assert.doesNotMatch(container.textContent, /Could not refresh/)
  assert.ok(dialog(), 'background recovery closed the dialog')
  anonymous(dialog())
  assert.ok(player() === original)
  assert.deepEqual(state.audio, requests)
  assert.deepEqual(state.revoked, [])
  await click('Play Clip 2')
  await playing()
  await click(chooseFirst)
  assert.match(dialog().textContent, /Your pick · Clip 1 · B · V34/)
  await click('Exit blind listening')
  await click('Reload versions')
  assert.equal(state.revoked.length, 2, 'an explicit successful reload still renews the snapshots')
})

test('a media error can be retried anonymously without a redraw or a false listen', async t => {
  const { state, show, compare, button, click, dialog, player, playing, source } = versions(t)
  await show()
  await compare()
  let draw = 0.8
  t.mock.method(Math, 'random', () => draw)
  await click('Blind listening')
  await click('Play Clip 1')
  await playing()
  await click('Play Clip 2')
  const failedSrc = player().src
  player().error = { code: 3 }
  await act(async () => player().emit('error'))
  assert.equal(button(chooseFirst).getAttribute('disabled'), '')
  anonymous(dialog())
  draw = 0.1
  player().error = null
  const reads = state.audio.length
  await click('Reload audio Clip 2')
  assert.deepEqual(state.audio.slice(reads), [first])
  assert.deepEqual(state.revoked, [failedSrc])
  await click('Play Clip 2')
  assert.equal(source(), first)
  assert.notEqual(player().src, failedSrc)
  assert.equal(button(chooseSecond).getAttribute('disabled'), '')
  await playing()
  anonymous(dialog())
  await click(chooseSecond)
  assert.match(dialog().textContent, /Your pick · Clip 2 · A · V12/)
  assert.deepEqual(state.writes, [])
})

test('exit during a save keeps the original pair and sort, then applies only confirmed feedback', async t => {
  const { state, show, click, button, container, dialog, playing, metadata } = versions(t)
  await show()
  await click('Set as B · V12')
  await click('Set as A · V34')
  const sort = container.findAll('SELECT')[0]
  await act(async () => {
    sort.value = 'highest'
    sort.emit('change')
  })
  await click('Rating ≥ 4')
  t.mock.method(Math, 'random', () => 0.5)
  await click('Blind listening')
  await click('Play Clip 2')
  await playing()
  await click('Play Clip 1')
  await playing()
  await click(chooseSecond)
  assert.match(dialog().textContent, /Your pick · Clip 2 · A · V34/)
  assert.equal(globalThis.document.activeElement.tagName, 'H3')
  const pending = Promise.withResolvers()
  state.pendingWrite = pending.promise
  await click('Give 5 stars')
  assert.match(dialog().textContent, /Saving…/)
  assert.equal(button('Add to favorites').getAttribute('disabled'), '')
  await act(async () => dialog().emit('cancel'))
  assert.equal(dialog(), undefined)
  assert.equal(state.writeSignal.aborted, false)
  assert.equal(button('Blind listening').getAttribute('disabled'), '')
  assert.match(metadata(), /A · V34B · V12.*Rating2 \/ 54 \/ 5/)
  assert.equal(container.findAll('LI').length, 1)
  await act(async () => pending.resolve())
  assert.deepEqual(state.writes, [['/api/versions/id-34/rating', { rating: 5 }]])
  assert.match(metadata(), /A · V34B · V12.*Rating5 \/ 54 \/ 5/)
  assert.equal(button('Rating ≥ 4').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(container.findAll('LI').map(row => row.findAll('STRONG')[0].textContent), ['V34', 'V12'])
  await click('Blind listening')
  anonymous(dialog())
  assert.equal(button(chooseSecond).getAttribute('disabled'), '')
  state.songId = 'another-song'
  await show()
  assert.equal(dialog(), undefined)
  assert.equal(metadata(), undefined)
  assert.equal(state.revoked.length, 2)
})

test('winner feedback survives reload only in the original account, with a localized rating retry', async t => {
  const { state, show, compare, click, dialog, button, playing, metadata } = versions(t)
  await show()
  await compare()
  t.mock.method(Math, 'random', () => 0.7)
  await click('Blind listening')
  await click('Play Clip 1')
  await playing()
  await click('Play Clip 2')
  await playing()
  await click(chooseFirst)
  await click('Add to favorites')
  const pending = Promise.withResolvers()
  state.pendingWrite = pending.promise
  await click('Give 5 stars')
  await act(async () => pending.reject(new TypeError()))
  assert.match(dialog().textContent, /Unable to connect/)
  assert.match(metadata(), /Rating4 \/ 52 \/ 5FavoriteYesYes/)
  state.lang = 'zh'
  state.pendingWrite = null
  await show()
  assert.match(dialog().textContent, /你的选择 · 片段 1 · B · V34.*暂时无法连接服务/)
  await click('给 5 星')
  assert.equal(button('已评 5 星').getAttribute('disabled'), '')
  assert.doesNotMatch(dialog().textContent, /暂时无法连接/)
  state.lang = 'en'
  state.account = 'two'
  await show()
  assert.equal(dialog(), undefined)
  assert.equal(metadata(), undefined)
  await compare()
  assert.match(metadata(), /Rating4 \/ 52 \/ 5FavoriteYesNo/)
  state.account = 'one'
  await show()
  await compare()
  assert.match(metadata(), /Rating4 \/ 55 \/ 5FavoriteYesYes/)
  assert.deepEqual(state.writes, [
    ['/api/versions/id-34/favorite', { favorite: true }],
    ['/api/versions/id-34/rating', { rating: 5 }],
    ['/api/versions/id-34/rating', { rating: 5 }],
  ])
})

test('a late playback result for the other clip cannot unlock a choice or replace the active controls', async t => {
  const { show, compare, click, button, dialog, player, playing } = versions(t)
  await show()
  await compare()
  await click('Blind listening')
  const delayed = Promise.withResolvers()
  t.mock.method(player(), 'play', () => delayed.promise, { times: 1 })
  await click('Play Clip 1')
  const previous = player().src
  await click('Play Clip 2')
  await act(async () => delayed.reject(Object.assign(new Error(), { name: 'NotSupportedError' })))
  assert.equal(button('Play Clip 2').getAttribute('aria-pressed'), 'true')
  const stale = t.mock.getter(player(), 'currentSrc', () => previous)
  await playing()
  stale.mock.restore()
  await click('Play Clip 1')
  await playing()
  assert.equal(button(chooseFirst).getAttribute('disabled'), '')
  await click('Play Clip 2')
  await playing()
  assert.equal(button(chooseFirst).getAttribute('disabled'), null)
  anonymous(dialog())
})

async function hearBoth({ click, playing }) {
  await click('Blind listening')
  for (const clip of [1, 2]) {
    await click('Play Clip ' + clip)
    await playing()
  }
}

const scoreLabel = 'Blind wins / rounds'
const recent = 'Recent blind results'
const clearAll = 'Clear my blind results'
const confirmClear = 'Delete all my results'

test('S18 unchosen exit and Esc never record, even after both previews have played', async t => {
  const ui = versions(t)
  const { state, show, compare, dialog, click, container, metadata } = ui
  await show()
  await compare()
  await hearBoth(ui)
  await click('Exit blind listening')
  await hearBoth(ui)
  await act(async () => dialog().emit('cancel'))
  assert.deepEqual(state.roundWrites, [])
  assert.deepEqual(state.writes, [])
  assert.equal(state.historyReads, 0)
  await click(recent)
  assert.match(container.textContent, /No blind results yet/)
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
})

test('S18 locks a double reveal, counts new rounds, and preserves tree and comparison totals across reload', async t => {
  const ui = versions(t)
  const { show, compare, dialog, click, button, state, container, metadata } = ui
  t.mock.method(Math, 'random', () => 0.8)
  await show()
  await compare()
  await click(recent)
  await hearBoth(ui)
  assert.match(dialog().textContent, /Your choice saves this round to your account/)
  const firstPick = button(chooseFirst)
  const alternate = button(chooseSecond)
  await act(async () => {
    firstPick.emit('click')
    firstPick.emit('click')
    alternate.emit('click')
  })
  assert.match(dialog().textContent, /Your pick · Clip 1 · B · V34.*Blind result saved/)
  state.lang = 'zh'
  state.latest = 35
  await show()
  assert.match(dialog().textContent, /盲听战绩已保存/)
  assert.ok(metadata().includes('盲听胜场 / 总场次0 / 11 / 1'))
  await click('退出盲听')
  assert.equal(state.roundWrites.length, 1)
  const [{ method, url, pick }] = state.roundWrites
  assert.equal(method, 'PUT')
  assert.match(url, /^\/api\/blind-results\/[\da-f-]{36}$/)
  assert.deepEqual(pick, { winner_id: 'id-34', loser_id: 'id-12' })
  assert.match(container.textContent, /Synthetic song胜 · V34 · 负 · V12/)
  assert.equal(container.findAll('TIME')[0].getAttribute('dateTime'), '2026-02-03T04:05:00.000Z')
  state.lang = 'en'
  await show()
  await hearBoth(ui)
  anonymous(dialog())
  await click(chooseSecond)
  await click('Exit blind listening')
  assert.equal(state.roundWrites.length, 2)
  assert.notEqual(state.roundWrites[1].url, url)
  assert.deepEqual(state.writes, [])
  await click('Reload versions')
  assert.ok(metadata().includes(scoreLabel + '1 / 21 / 2'))
  assert.match(metadata(), /Rating4 \/ 52 \/ 5FavoriteYesNo/)
  assert.deepEqual(container.findAll('OL')[0].findAll('LI').map(row => row.findAll('SPAN')[0].textContent),
    ['Winner · V12 · Loser · V34', 'Winner · V34 · Loser · V12'])
  assert.equal(container.findAll('OL')[1].findAll('LI').filter(row => row.textContent.includes(scoreLabel + ' · 1 / 2')).length, 2)
})

test('S18 account-wide history and confirmed clear are private across overlapping song and version IDs', async t => {
  const ui = versions(t)
  const { show, state, compare, click, container, metadata } = ui
  t.mock.method(Math, 'random', () => 0)
  for (const [account, songId, pick] of [
    ['one', 'song', chooseFirst], ['one', 'second', chooseSecond], ['two', 'song', chooseSecond],
  ]) {
    Object.assign(state, { account, songId })
    await show()
    await compare()
    assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
    await hearBoth(ui)
    await click(pick)
    await click('Exit blind listening')
  }
  await click(recent)
  assert.doesNotMatch(container.textContent, /Synthetic second|Winner · V12/)
  state.account = 'one'
  await show()
  await compare()
  assert.ok(metadata().includes(scoreLabel + '1 / 10 / 1'))
  await click(recent)
  assert.match(container.textContent, /Synthetic secondWinner · V34.*Synthetic songWinner · V12/)
  await click(clearAll)
  assert.match(container.textContent, /entire blind history for all songs/)
  await click('Cancel')
  assert.deepEqual(state.clearCalls, [])
  await click(clearAll)
  state.failClear = true
  await click(confirmClear)
  assert.match(container.textContent, /Could not clear your blind results/)
  assert.ok(metadata().includes(scoreLabel + '1 / 10 / 1'))
  state.lang = 'zh'
  state.failClear = false
  await show()
  await click('确认清空全部战绩')
  assert.deepEqual(state.clearCalls, ['one', 'one'])
  assert.match(container.textContent, /暂无盲听战绩/)
  assert.doesNotMatch(container.textContent, /Synthetic|无法清空/)
  assert.ok(metadata().includes('盲听胜场 / 总场次0 / 00 / 0'))
  assert.match(metadata(), /评分4 \/ 52 \/ 5收藏状态已收藏未收藏/)
  state.lang = 'en'
  state.songId = 'second'
  await show()
  await compare()
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
  state.account = 'two'
  state.songId = 'song'
  await show()
  await compare()
  await click(recent)
  assert.match(container.textContent, /Synthetic songWinner · V34/)
  assert.ok(metadata().includes(scoreLabel + '0 / 11 / 1'))
})

test('S18 lost reply can be retried after exit and reload with the same ID and no extra win', async t => {
  const ui = versions(t)
  const { state, show, compare, click, dialog, metadata, container } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  await hearBoth(ui)
  state.loseReply = true
  await click(chooseSecond)
  assert.match(dialog().textContent, /Could not confirm this result/)
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
  await click('Exit blind listening')
  await click('Reload versions')
  assert.ok(metadata().includes(scoreLabel + '0 / 11 / 1'))
  state.loseReply = false
  await click('Retry saving result')
  assert.equal(state.roundWrites.length, 2)
  assert.deepEqual(state.roundWrites[0], state.roundWrites[1])
  assert.ok(metadata().includes(scoreLabel + '0 / 11 / 1'))
  assert.doesNotMatch(container.textContent, /Could not confirm/)
  state.failHistory = true
  await click(recent)
  assert.match(container.textContent, /Unable to connect/)
  state.failHistory = false
  await click('Retry')
  assert.equal(container.findAll('OL')[0].findAll('LI').length, 1)
})

test('S18 builds a fresh UUID v4 from random bytes when randomUUID is unavailable', async t => {
  const ui = versions(t)
  const { show, compare, click, state, dialog } = ui
  let calls = 0
  t.mock.getter(globalThis, 'crypto', () => ({
    getRandomValues(bytes) {
      assert.ok(bytes instanceof Uint8Array)
      assert.equal(bytes.length, 16)
      return bytes.fill(calls++ ? 0xff : 0)
    },
  }))
  await show()
  await compare()
  for (const id of ['00000000-0000-4000-8000-000000000000', 'ffffffff-ffff-4fff-bfff-ffffffffffff']) {
    await hearBoth(ui)
    await click(chooseFirst)
    assert.equal(state.roundWrites.at(-1).url, '/api/blind-results/' + id)
    assert.match(dialog().textContent, /Blind result saved/)
    await click('Exit blind listening')
  }
  assert.equal(calls, 2)
})

test('S18 an empty save reply preserves confirmed scores and history until the same round succeeds', async t => {
  const ui = versions(t)
  const { state, show, compare, click, metadata, container, dialog } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  await click(recent)
  await hearBoth(ui)
  await click(chooseFirst)
  await click('Exit blind listening')
  const reads = state.historyReads
  state.emptyReply = true
  await hearBoth(ui)
  await click(chooseSecond)
  assert.match(dialog().textContent, /Could not confirm this result/)
  assert.doesNotMatch(dialog().textContent, /Blind result saved/)
  assert.equal(state.historyReads, reads)
  assert.ok(metadata().includes(scoreLabel + '1 / 10 / 1'))
  assert.ok(container.textContent.includes(scoreLabel + ' · 1 / 1'))
  state.emptyReply = false
  await click('Retry saving result')
  assert.deepEqual(state.roundWrites[1], state.roundWrites[2])
  assert.match(dialog().textContent, /Blind result saved/)
  assert.ok(metadata().includes(scoreLabel + '1 / 21 / 2'))
  const history = container.findAll('OL')[0].findAll('LI')
  assert.equal(history.length, 2)
  assert.match(history[0].textContent, /Winner · V34/)
  assert.match(history[1].textContent, /Winner · V12/)
})

test('S18 a failed clear keeps the failed round retryable, with independent error messages', async t => {
  const ui = versions(t)
  const { state, show, compare, click, button, container, metadata } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  await hearBoth(ui)
  await click(chooseFirst)
  await click('Exit blind listening')
  await click(recent)
  state.failRound = true
  await hearBoth(ui)
  await click(chooseSecond)
  await click('Exit blind listening')
  const pending = Promise.withResolvers()
  state.pendingClear = pending.promise
  state.failClear = true
  await click(clearAll)
  const confirm = button(confirmClear)
  const retry = button('Retry saving result')
  await act(async () => {
    confirm.emit('click')
    retry.emit('click')
  })
  assert.equal(state.roundWrites.length, 2)
  assert.match(container.textContent, /Clearing blind results/)
  assert.doesNotMatch(container.textContent, /Saving blind result/)
  assert.equal(button('Retry saving result').getAttribute('disabled'), '')
  assert.equal(button('Blind listening').getAttribute('disabled'), '')
  await act(async () => pending.resolve())
  assert.match(container.textContent, /Could not confirm this result/)
  assert.match(container.textContent, /Could not clear your blind results/)
  assert.ok(metadata().includes(scoreLabel + '1 / 10 / 1'))
  state.failRound = false
  assert.equal(button('Retry saving result').getAttribute('disabled'), null)
  await act(async () => {
    retry.emit('click')
    confirm.emit('click')
  })
  assert.deepEqual(state.clearCalls, ['one'])
  assert.deepEqual(state.roundWrites[1], state.roundWrites[2])
  assert.ok(metadata().includes(scoreLabel + '1 / 21 / 2'))
  assert.doesNotMatch(container.textContent, /Could not confirm|Retry saving result/)
  assert.match(container.textContent, /Could not clear your blind results/)

  state.failRound = true
  await hearBoth(ui)
  await click(chooseFirst)
  await click('Exit blind listening')
  assert.match(container.textContent, /Retry saving result/)
  state.failClear = false
  await click(clearAll)
  await click(confirmClear)
  assert.doesNotMatch(container.textContent, /Could not confirm|Retry saving result|Could not clear/)
  assert.match(container.textContent, /No blind results yet/)
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
  assert.equal(state.roundWrites.length, 4)
})

test('S18 pending result survives dialog exit, updates a filtered pair and is aborted on account switch', async t => {
  const ui = versions(t)
  const { state, show, compare, click, dialog, metadata, container, button } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  await click('Favorites')
  await hearBoth(ui)
  const pending = Promise.withResolvers()
  state.pendingRound = pending.promise
  await click(chooseSecond)
  assert.match(dialog().textContent, /Saving blind result/)
  await click('Exit blind listening')
  assert.equal(button('Blind listening').getAttribute('disabled'), '')
  assert.equal(state.roundSignal.aborted, false)
  await act(async () => pending.resolve())
  assert.ok(metadata().includes(scoreLabel + '0 / 11 / 1'))
  assert.equal(container.findAll('LI').length, 1)
  const late = Promise.withResolvers()
  state.pendingRound = late.promise
  await hearBoth(ui)
  await click(chooseFirst)
  state.account = 'two'
  await show()
  assert.equal(state.roundSignal.aborted, true)
  await act(async () => late.resolve())
  await compare()
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
  assert.doesNotMatch(container.textContent, /Saving blind|Could not confirm/)
  state.account = 'one'
  await show()
  await compare()
  assert.ok(metadata().includes(scoreLabel + '0 / 11 / 1'))
})

test('S18 a failed result can be retried in Chinese independently of a successful rating', async t => {
  const ui = versions(t)
  const { state, show, compare, click, dialog, metadata, container } = ui
  t.mock.method(Math, 'random', () => 0.5)
  await show()
  await compare()
  await hearBoth(ui)
  state.failRound = true
  await click(chooseFirst)
  assert.match(dialog().textContent, /Could not confirm this result/)
  await click('Give 5 stars')
  assert.match(metadata(), /Rating4 \/ 55 \/ 5FavoriteYesNo/)
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
  state.lang = 'zh'
  await show()
  assert.match(dialog().textContent, /未能确认本轮战绩。.*暂时无法连接服务/)
  state.failRound = false
  await click('重试保存战绩')
  assert.match(dialog().textContent, /盲听战绩已保存/)
  assert.deepEqual(state.roundWrites[0], state.roundWrites[1])
  assert.deepEqual(state.writes, [['/api/versions/id-34/rating', { rating: 5 }]])
  await click('退出盲听')
  await click('最近盲听战绩')
  assert.match(container.textContent, /Synthetic song胜 · V34 · 负 · V12/)
  assert.ok(metadata().includes('盲听胜场 / 总场次0 / 11 / 1'))
  await click('清空我的盲听战绩')
  await click('确认清空全部战绩')
  await click('重新加载版本')
  assert.match(metadata(), /评分4 \/ 55 \/ 5收藏状态已收藏未收藏/)
  assert.ok(metadata().includes('盲听胜场 / 总场次0 / 00 / 0'))
})

test('S19 recommendations follow confirmed scores across sorting, filtering, language and clear', async t => {
  const ui = versions(t)
  const { state, show, compare, click, container, metadata } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  const sort = container.findAll('SELECT')[0]
  const rows = () => container.findAll('OL').at(-1).findAll('LI')
  const names = () => rows().map(row => row.findAll('STRONG')[0].textContent)
  const play = async choice => {
    await hearBoth(ui)
    await click(choice)
    await click('Exit blind listening')
  }
  assert.match(sort.textContent, /Blind win rate/)
  assert.deepEqual(names(), ['V12', 'V34'])
  assert.doesNotMatch(container.textContent, /Recommended winner|%|NaN/)
  await play(chooseSecond)
  assert.deepEqual(names(), ['V12', 'V34'])
  assert.match(rows()[0].textContent, /0 \/ 1 · 0%/)
  await act(async () => {
    sort.value = 'winRate'
    sort.emit('change')
  })
  assert.deepEqual(names(), ['V34', 'V12'])
  assert.match(rows()[0].textContent, /1 \/ 1 · 100%/)
  await play(chooseSecond)
  assert.doesNotMatch(container.textContent, /Recommended winner/)
  await play(chooseFirst)
  assert.match(rows()[0].textContent, /2 \/ 3 · 66\.7%.*Recommended winner/)
  assert.doesNotMatch(rows()[1].textContent, /Recommended winner/)
  await click('Rating ≥ 4')
  assert.deepEqual(names(), ['V12'])
  assert.doesNotMatch(container.textContent, /Recommended winner/)
  assert.ok(metadata().includes(scoreLabel + '1 / 32 / 3'))
  await click('All')
  state.lang = 'zh'
  await show()
  assert.match(sort.textContent, /盲听胜率/)
  assert.match(rows()[0].textContent, /V34.*推荐胜者/)
  state.lang = 'en'
  await show()
  await click('Reload versions')
  assert.match(rows()[0].textContent, /V34.*Recommended winner/)
  await play(chooseFirst)
  assert.deepEqual(names(), ['V12', 'V34'])
  assert.match(rows()[0].textContent, /2 \/ 4 · 50%.*Recommended winner/)
  await click(recent)
  await click(clearAll)
  await click(confirmClear)
  assert.deepEqual(names(), ['V12', 'V34'])
  assert.doesNotMatch(container.textContent, /Recommended winner|%|NaN/)
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
  assert.deepEqual(state.writes, [])
})

function releases(container, badge = 'Release') {
  return container.findAll('OL').at(-1).findAll('LI')
    .filter(row => row.findAll('B').some(label => label.textContent === badge))
    .map(row => row.findAll('STRONG')[0].textContent)
}

test('S20 promote beside the recommendation, keep the release when the leader changes or history clears', async t => {
  const ui = versions(t)
  const { state, show, compare, click, button, container, metadata } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  const play = async choice => {
    await hearBoth(ui)
    await click(choice)
    await click('Exit blind listening')
  }
  await play(chooseSecond)
  await play(chooseSecond)
  await play(chooseFirst)
  assert.deepEqual(releases(container), [])
  assert.match(button('Set as release V34').parentNode.textContent, /Recommended winner/)
  const before = metadata()
  await click('Set as release V34')
  assert.deepEqual(state.writes, [['/api/versions/id-34/release', { release: true }]])
  assert.deepEqual(releases(container), ['V34'])
  assert.equal(metadata(), before)
  await play(chooseFirst)
  assert.match(button('Set as release V12').parentNode.textContent, /Recommended winner/)
  assert.deepEqual(releases(container), ['V34'])
  await click(recent)
  await click(clearAll)
  await click(confirmClear)
  assert.doesNotMatch(container.textContent, /Recommended winner/)
  assert.deepEqual(releases(container), ['V34'])
  await click('Reload versions')
  assert.deepEqual(releases(container), ['V34'])
})

test('S20 manual selection replaces a hidden release, preserves other songs and accounts, and clears in Chinese', async t => {
  const { state, show, click, container, button } = versions(t)
  await show()
  assert.doesNotMatch(container.textContent, /Recommended winner/)
  await click('Set as release V34')
  await click('Favorites')
  assert.deepEqual(releases(container), [])
  await click('Set as release V12')
  await click('All')
  assert.deepEqual(releases(container), ['V12'])
  assert.equal(button('Remove from favorites V12').getAttribute('aria-pressed'), 'true')
  assert.equal(button('V12 · Rating 4/5').getAttribute('aria-pressed'), 'true')
  state.songId = 'other'
  await show()
  assert.deepEqual(releases(container), [])
  await click('Set as release V34')
  state.songId = 'song'
  state.account = 'two'
  state.lang = 'zh'
  await show()
  assert.deepEqual(releases(container, '正式版'), [])
  await click('设为正式版 V34')
  assert.deepEqual(releases(container, '正式版'), ['V34'])
  state.account = 'one'
  await show()
  assert.deepEqual(releases(container, '正式版'), ['V12'])
  await click('取消正式版 V12')
  await click('重新加载版本')
  assert.deepEqual(releases(container, '正式版'), [])
  assert.deepEqual(state.writes.at(-1), ['/api/versions/id-12/release', { release: false }])
  state.songId = 'other'
  await show()
  assert.deepEqual(releases(container, '正式版'), ['V34'])
  state.account = 'two'
  state.songId = 'song'
  await show()
  assert.deepEqual(releases(container, '正式版'), ['V34'])
})

test('S20 lost reply and failed clear keep confirmed badges until an idempotent retry succeeds', async t => {
  const { state, show, click, container } = versions(t)
  await show()
  await click('Set as release V12')
  state.loseReleaseReply = true
  await click('Set as release V34')
  assert.match(container.textContent, /Unable to connect/)
  assert.deepEqual(releases(container), ['V12'])
  state.loseReleaseReply = false
  await click('Set as release V34')
  assert.deepEqual(state.writes[1], state.writes[2])
  assert.doesNotMatch(container.textContent, /Unable to connect/)
  await click('Reload versions')
  assert.deepEqual(releases(container), ['V34'])
  state.failSave = true
  await click('Clear release V34')
  assert.match(container.textContent, /Save failed/)
  assert.deepEqual(releases(container), ['V34'])
  state.failSave = false
  await click('Clear release V34')
  assert.deepEqual(releases(container), [])
})

test('S20 single pending release blocks competing choices and is discarded on account switch', async t => {
  const { state, show, button, container } = versions(t)
  await show()
  const pending = Promise.withResolvers()
  state.pendingWrite = pending.promise
  await act(async () => {
    button('Set as release V12').emit('click')
    button('Set as release V34').emit('click')
  })
  assert.deepEqual(state.writes, [['/api/versions/id-12/release', { release: true }]])
  assert.equal(button('Set as release V34').getAttribute('disabled'), '')
  assert.equal(button('Reload versions').getAttribute('disabled'), '')
  assert.deepEqual(releases(container), [])
  state.account = 'two'
  await show()
  assert.equal(state.writeSignal.aborted, true)
  await act(async () => pending.resolve())
  assert.deepEqual(releases(container), [])
})

function sheetClipboard(t) {
  const writes = []
  const clipboard = { writeText: async text => { writes.push(text) } }
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: clipboard })
  t.after(() => { delete globalThis.navigator.clipboard })
  return writes
}

test('S21 export follows the release across filters, switches and clears, independently of the open draft', async t => {
  const { state, show, click, button, container } = versions(t)
  const copies = sheetClipboard(t)
  await show()
  assert.match(container.textContent, /Set a release to export a Markdown sheet/)
  for (const name of ['Download Markdown', 'Copy Markdown']) {
    assert.equal(button(name).getAttribute('disabled'), '')
  }
  assert.deepEqual(state.sheetReads, [])
  await click('Set as release V34')
  await click('Favorites')
  assert.deepEqual(releases(container), [])
  assert.match(container.textContent, /Release sheet · V34/)
  state.sheet = {
    song_title: 'First light', rating: 5, blind_wins: 2, blind_total: 3,
    sections: [{ kind: 'verse', text: 'Wake up\r\nLook out' }, { kind: 'chorus', text: 'Daylight' }],
    genes: { genre: 'Pop', mood: 'Bright', instruments: ['Piano', 'Bass'], vocals: 'Duet', perspective: 'I' },
  }
  await click('Copy Markdown')
  assert.deepEqual(state.sheetReads, ['/api/songs/song/release-sheet'])
  assert.match(container.textContent, /Release sheet copied/)
  assert.equal(copies[0], [
    '# Release sheet · First light', '', '- **Release** · V34',
    '- Rating · 5 / 5', '- Blind win rate · 66.7% (2 / 3)', '',
    '## Musical genes', '', '- Genre · Pop', '- Mood · Bright',
    '- Instruments · Piano, Bass', '- Vocals · Duet', '- Perspective · I', '',
    '## Lyrics', '', '### Verse', '', '```', 'Wake up', 'Look out', '```', '',
    '### Chorus', '', '```', 'Daylight', '```', '',
  ].join('\n'))
  await click('Set as release V12')
  assert.doesNotMatch(container.textContent, /Release sheet copied/)
  state.lang = 'zh'
  await show()
  await click('复制 Markdown')
  assert.match(copies[1], /# 发布单 · First light\n\n- \*\*正式版\*\* · V12/)
  assert.match(copies[1], /评分 · 5 \/ 5\n- 盲听胜率 · 66.7% \(2 \/ 3\)/)
  assert.match(copies[1], /乐器 · Piano、Bass/)
  assert.match(copies[1], /## 歌词\n\n### 主歌[^]*### 副歌/)
  assert.match(container.textContent, /发布单已复制/)
  await click('取消正式版 V12')
  assert.match(container.textContent, /请先设定正式版/)
  assert.equal(button('复制 Markdown').getAttribute('disabled'), '')
  assert.equal(button('下载 Markdown').getAttribute('disabled'), '')
  assert.equal(state.writes.length, 3)
  assert.deepEqual(state.audio, [])
})

test('S21 manual releases degrade gracefully with absent fields and distinguish zero wins from no rounds', async t => {
  const { state, show, click } = versions(t)
  const copies = sheetClipboard(t)
  await show()
  await click('Set as release V12')
  state.sheet = { rating: null, blind_total: 0, blind_wins: 0 }
  await click('Copy Markdown')
  assert.equal(copies[0], [
    '# Release sheet · Synthetic song', '', '- **Release** · V12', '- Rating · Unrated',
    '- Blind win rate · No blind results', '', '## Lyrics', '', 'No saved lyrics.', '',
  ].join('\n'))
  state.lang = 'zh'
  await show()
  state.sheet = { song_title: '', rating: undefined, blind_total: undefined, sections: [], genes: {} }
  await click('复制 Markdown')
  assert.match(copies[1], /未命名歌曲[^]*未评分[^]*暂无盲听战绩[^]*暂无已保存的歌词/)
  assert.doesNotMatch(copies[1], /undefined|null|NaN|%|音乐基因/)
  state.sheet = { rating: 0, blind_wins: 0, blind_total: 3, genes: { mood: '平静' } }
  await click('复制 Markdown')
  assert.match(copies[2], /未评分\n- 盲听胜率 · 0% \(0 \/ 3\)\n\n## 音乐基因\n\n- 情绪 · 平静/)
})

test('S21 escapes Markdown and HTML, fences arbitrary lyric lines and downloads identical UTF-8 text', async t => {
  const { state, show, click, container } = versions(t)
  const copies = sheetClipboard(t)
  const links = []
  const create = globalThis.document.createElement
  t.mock.method(globalThis.document, 'createElement', name => {
    const element = create(name)
    if (name === 'a') element.click = () => links.push([element.download, element.href])
    return element
  })
  await show()
  await click('Set as release V12')
  const lyrics = '  🎵\n````\n# Heading\n\n[link](url)\n<img>\n~~~\n  end  '
  state.sheet = {
    song_title: 'A *song* [link](url)\r\n# <b> & \\ | `',
    genes: { genre: 'Rock\n> _loud_', instruments: ['A|B', '![x](y)'], ignored: 'omit' },
    sections: [{ kind: 'pre_chorus', text: lyrics }], params: { note: 'omit' },
  }
  await click('Copy Markdown')
  const text = copies[0]
  assert.equal(text.split('\n')[0], '# Release sheet · A \\*song\\* \\[link\\]\\(url\\) \\# \\<b\\> \\& \\\\ \\| \\`')
  assert.ok(text.includes('Genre · Rock \\> \\_loud\\_'))
  assert.ok(text.includes('Instruments · A\\|B, \\!\\[x\\]\\(y\\)'))
  assert.ok(text.endsWith('### Pre-chorus\n\n`````\n' + lyrics + '\n`````\n'))
  assert.doesNotMatch(text, /omit|id-12/)
  await click('Download Markdown')
  assert.match(container.textContent, /Download started/)
  assert.deepEqual(links, [['quya-release-v12.md', 'blob:clip-0']])
  assert.equal(state.download.type, 'text/markdown;charset=utf-8')
  assert.equal(await state.download.text(), text)
  await new Promise(resolve => globalThis.setTimeout(resolve, 0))
  assert.deepEqual(state.revoked, ['blob:clip-0'])
})

test('S21 rejects stale, missing or failed snapshots and offers a download when the clipboard is blocked', async t => {
  const { state, show, click, button, container } = versions(t)
  const copies = sheetClipboard(t)
  await show()
  await click('Set as release V34')
  for (const invalid of [{ is_release: false }, { version_id: 'id-12' }, { version_number: 12 }]) {
    state.sheet = invalid
    await click('Copy Markdown')
    assert.match(container.textContent, /Reload versions and try again/)
  }
  assert.deepEqual(copies, [])
  state.sheet = null
  await click('Download Markdown')
  assert.equal(state.download, undefined)
  assert.match(container.textContent, /Release sheet unavailable/)
  state.sheet = {}
  globalThis.navigator.clipboard.writeText = async () => { throw new Error('Blocked') }
  await click('Copy Markdown')
  assert.match(container.textContent, /Could not copy. Try Download Markdown/)
  assert.equal(button('Download Markdown').getAttribute('disabled'), null)
  state.offline = true
  await click('Reload versions')
  assert.equal(button('Copy Markdown').getAttribute('disabled'), '')
})

test('S21 cancels late reads on a switch of release, song or account and blocks duplicate exports', async t => {
  const { state, show, click, button } = versions(t)
  const copies = sheetClipboard(t)
  await show()
  await click('Set as release V12')
  for (const change of ['release', 'songId', 'account']) {
    const pending = Promise.withResolvers()
    state.pendingSheet = pending.promise
    const before = state.sheetReads.length
    await act(async () => {
      button('Copy Markdown').emit('click')
      button('Copy Markdown').emit('click')
    })
    assert.equal(state.sheetReads.length, before + 1)
    assert.equal(button('Download Markdown').getAttribute('disabled'), '')
    if (change === 'release') await click('Set as release V34')
    else {
      state[change] = 'other'
      await show()
      await click('Set as release V12')
    }
    assert.equal(state.sheetSignal.aborted, true)
    await act(async () => pending.resolve())
    assert.deepEqual(copies, [])
  }
  await click('Copy Markdown')
  assert.equal(copies.length, 1)
  assert.equal(state.sheetReads.at(-1), '/api/songs/other/release-sheet')
})

test('S18 scores and clear cover rounds older than the 20 visible results', async t => {
  const ui = versions(t)
  const { show, compare, click, metadata, container, state } = ui
  t.mock.method(Math, 'random', () => 0)
  await show()
  await compare()
  for (let i = 0; i < 21; i++) {
    await hearBoth(ui)
    await click(i === 0 ? chooseFirst : chooseSecond)
    await click('Exit blind listening')
  }
  assert.equal(state.historyReads, 0)
  const tree = container.findAll('OL')[0].findAll('LI')
  assert.match(tree[0].textContent, /V12.*1 \/ 21 · 4\.8%/)
  assert.match(tree[1].textContent, /V34.*20 \/ 21 · 95\.2%.*Recommended winner/)
  await click(recent)
  const list = container.findAll('OL')[0]
  assert.equal(list.findAll('LI').length, 20)
  assert.doesNotMatch(list.textContent, /Winner · V12/)
  assert.ok(metadata().includes(scoreLabel + '1 / 2120 / 21'))
  await click(clearAll)
  await click(confirmClear)
  await click('Reload versions')
  assert.match(container.textContent, /No blind results yet/)
  assert.ok(metadata().includes(scoreLabel + '0 / 00 / 0'))
})

function searchableVersions(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ui = versions(t, [12, 34, 56])
  const { container, state } = ui
  Object.assign(state.initial[0], { tags: ['night', 'demo'], change_summary: 'Harbor Mix' })
  Object.assign(state.initial[1], { tags: ['demo'], change_summary: 'Radio Mix' })
  Object.assign(state.initial[2], { tags: ['night', 'demo'], change_summary: 'Instrumental' })
  state.savedText = { 'id-12': ['first', 'Under the MOON 100%_'], 'id-34': ['星光 moon'] }
  const field = label => container.findAll('INPUT').find(el => el.getAttribute('aria-label') === label)
  const search = () => container.findAll('INPUT')[0]
  const type = (input, text) => act(async () => {
    input.value = text
    input.emit('input')
  })
  const tick = () => act(async () => t.mock.timers.tick(250))
  const query = async text => {
    await type(search(), text)
    await tick()
  }
  const language = lang => act(async () => {
    const select = container.findAll('SELECT')[1]
    select.value = lang
    select.emit('change')
  })
  const names = () => container.findAll('OL').at(-1).findAll('LI').map(el => el.findAll('STRONG')[0].textContent)
  return { ...ui, field, search, type, tick, query, language, names }
}

test('S23 adds and removes confirmed tags, validates inputs, persists across reload and blocks form submission', async t => {
  const { show, state, container, field, search, type, click, button } = searchableVersions(t)
  await show()
  const input = field('New tag · V34')
  const add = 'Add tag · V34'
  for (const tag of [' ', '  demo ', 'x，y', 'x,y', '長'.repeat(33)]) {
    await type(input, tag)
    assert.notEqual(button(add).getAttribute('disabled'), null)
  }
  assert.equal(state.writes.length, 0)
  await type(input, '  Live 夜  ')
  await act(async () => {
    assert.ok(search().emit('keydown', { key: 'Enter' }).defaultPrevented)
    input.emit('keydown', { key: 'Enter', isComposing: true })
    assert.equal(state.writes.length, 0)
    assert.ok(input.emit('keydown', { key: 'Enter' }).defaultPrevented)
    button(add).emit('click')
  })
  assert.deepEqual(state.writes, [['/api/versions/id-34/tags', { tags: ['demo', 'Live 夜'] }]])
  assert.equal(input.value, '')
  await click('Reload versions')
  await click('Remove tag · V34 · Live 夜')
  await click('Remove tag · V34 · demo')
  assert.deepEqual(state.writes.slice(1), [
    ['/api/versions/id-34/tags', { tags: ['demo'] }], ['/api/versions/id-34/tags', { tags: [] }],
  ])
  await click('Reload versions')
  assert.doesNotMatch(container.textContent, /Live 夜/)
  assert.equal(button('demo').getAttribute('aria-pressed'), 'false')
})

test('S23 debounces literal name, V number and saved lyric searches without changing the comparison', async t => {
  const { show, state, container, query, click, search, type, compare, names, metadata } = searchableVersions(t)
  await show()
  await compare()
  const pair = metadata()
  const reads = state.lyricReads.length
  const treeReads = state.reads
  assert.match(container.textContent, /Harbor Mix/)
  await type(search(), 'ha')
  await query('  hArBoR  ')
  assert.deepEqual(names(), ['V12'])
  assert.deepEqual(state.searches.map(row => [row.url, row.query]), [['/api/songs/song/version-search', 'hArBoR']])
  await query('v34')
  assert.deepEqual(names(), ['V34'])
  assert.match(container.textContent, /Parent V12/)
  await query('100%_')
  assert.deepEqual(names(), ['V12'])
  await query('星光')
  assert.deepEqual(names(), ['V34'])
  await query('moon')
  assert.deepEqual(names(), ['V12', 'V34'])
  await click('night')
  assert.deepEqual(names(), ['V12'])
  assert.equal(metadata(), pair)
  assert.equal(state.lyricReads.length, reads)
  assert.equal(state.reads, treeReads)
  assert.deepEqual(state.writes, [])
})

test('S23 intersects all selected tags, keyword, favorites and stars, then clears all filters in one click', async t => {
  const { show, state, search, click, query, button, names, container } = searchableVersions(t)
  state.initial[2].tags = ['night']
  await show()
  await click('night')
  assert.deepEqual(names(), ['V12', 'V56'])
  await click('demo')
  assert.deepEqual(names(), ['V12'])
  await query('moon')
  await click('night')
  assert.deepEqual(names(), ['V12', 'V34'])
  await click('Favorites')
  assert.deepEqual(names(), ['V12'])
  await click('Rating ≥ 4')
  assert.deepEqual(names(), ['V12'])
  await click('night')
  await click('Remove tag · V12 · demo')
  assert.deepEqual(names(), [])
  assert.match(container.textContent, /No versions match these filters\./)
  assert.equal(state.searches.length, 1)
  await click('Clear filters')
  assert.equal(search().value, '')
  assert.equal(button('All').getAttribute('aria-pressed'), 'true')
  for (const tag of ['night', 'demo']) assert.equal(button(tag).getAttribute('aria-pressed'), 'false')
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
  assert.equal(state.searches.length, 1)
})

test('S23 switches all search and tag controls and empty state across three languages without refetch', async t => {
  const { show, state, search, query, language, field, container, click, names } = searchableVersions(t)
  await show()
  assert.ok(field('New tag · V12'))
  await query('absent')
  assert.match(container.textContent, /No versions match these filters\./)
  await language('zh')
  assert.match(container.textContent, /搜索版本.*清除筛选.*没有符合筛选条件的版本。/)
  await language('zh-Hant')
  assert.match(container.textContent, /搜尋版本.*清除篩選.*沒有符合篩選條件的版本。/)
  assert.equal(search().value, 'absent')
  assert.equal(state.searches.length, 1)
  await click('清除篩選')
  assert.ok(field('新標籤 · V12'))
  await click('刪除標籤 · V12 · night')
  await language('zh')
  assert.ok(field('新标签 · V12'))
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
})

test('S23 a lost tag reply blocks stale edits until a successful reload, even if the first reload fails', async t => {
  const { show, state, field, type, click, button } = searchableVersions(t)
  state.initial[0].tags = ['old']
  await show()
  const input = field('New tag · V12')
  await type(input, 'first')
  state.loseTagReply = true
  await click('Add tag · V12')
  state.loseTagReply = false
  state.offline = true
  await click('Reload versions')
  await type(input, 'second')
  await act(async () => input.emit('keydown', { key: 'Enter' }))
  assert.deepEqual(state.writes, [['/api/versions/id-12/tags', { tags: ['old', 'first'] }]])
  for (const control of [input, button('Add tag · V12'), button('Remove tag · V12 · old')]) {
    assert.notEqual(control.getAttribute('disabled'), null)
  }
  state.offline = false
  await click('Reload versions')
  assert.equal(button('Remove tag · V12 · first').getAttribute('disabled'), null)
  await type(field('New tag · V12'), 'second')
  await click('Add tag · V12')
  assert.deepEqual(state.writes.at(-1)[1].tags, ['old', 'first', 'second'])
  await click('Reload versions')
  for (const tag of ['old', 'first', 'second']) button('Remove tag · V12 · ' + tag)
})

test('S23 a lost add reply can only retry the original list before the next add', async t => {
  const { show, state, field, type, click, button } = searchableVersions(t)
  state.initial[0].tags = ['old']
  await show()
  const treeReads = state.reads
  const input = field('New tag · V12')
  await type(input, 'first')
  state.loseTagReply = true
  await click('Add tag · V12')
  state.loseTagReply = false
  assert.notEqual(input.getAttribute('disabled'), null)
  await type(input, 'second')
  await act(async () => input.emit('keydown', { key: 'Enter' }))
  assert.equal(state.writes.length, 1)
  await click('Retry tag change · V12')
  assert.equal(state.reads, treeReads)
  assert.equal(input.value, '')
  await type(input, 'second')
  await click('Add tag · V12')
  const url = '/api/versions/id-12/tags'
  assert.deepEqual(state.writes, [
    [url, { tags: ['old', 'first'] }],
    [url, { tags: ['old', 'first'] }],
    [url, { tags: ['old', 'first', 'second'] }],
  ])
  await click('Reload versions')
  for (const tag of ['old', 'first', 'second']) button('Remove tag · V12 · ' + tag)
})

test('S23 retries only the original deletion after a lost reply even when filters hide the version', async t => {
  const { show, state, click, button, names, container } = searchableVersions(t)
  await show()
  state.loseTagReply = true
  await click('Remove tag · V34 · demo')
  await click('night')
  assert.deepEqual(names(), ['V12', 'V56'])
  await click('Retry tag change · V34')
  state.loseTagReply = false
  await act(async () => {
    button('Retry tag change · V34').emit('click')
    button('Retry tag change · V34').emit('click')
  })
  assert.deepEqual(state.writes, Array(3).fill(['/api/versions/id-34/tags', { tags: [] }]))
  await click('Clear filters')
  assert.doesNotMatch(container.textContent, /Retry tag change/)
  await click('Reload versions')
  await click('demo')
  assert.deepEqual(names(), ['V12', 'V56'])
})

test('S23 loads legacy BOM tags alongside ordinary versions and writes the normalized list', async t => {
  const { show, state, names, click, field, type, container } = searchableVersions(t)
  state.initial[0].tags = ['\uFEFFnight', 'night', '\uFEFF']
  state.initial.length = 2
  await show()
  assert.doesNotMatch(container.textContent, /Could not load versions/)
  assert.deepEqual(names(), ['V12', 'V34'])
  await click('night')
  assert.deepEqual(names(), ['V12'])
  await type(field('New tag · V12'), '\uFEFF dawn \uFEFF')
  await click('Add tag · V12')
  assert.deepEqual(state.writes, [['/api/versions/id-12/tags', { tags: ['night', 'dawn'] }]])
  await click('Reload versions')
  await click('Remove tag · V12 · night')
  assert.deepEqual(state.writes.at(-1)[1].tags, ['dawn'])
})

test('S23 keeps failed tag edits retryable and a selected last tag removable after deletion', async t => {
  const { show, state, field, type, container, click, button, names } = searchableVersions(t)
  await show()
  const input = field('New tag · V12')
  await type(input, 'solo')
  state.failSave = true
  await click('Add tag · V12')
  assert.match(container.textContent, /Could not confirm the tag change/)
  assert.equal(input.value, 'solo')
  assert.doesNotMatch(container.textContent, /solo/)
  state.failSave = false
  await click('Retry tag change · V12')
  assert.deepEqual(state.writes[1], state.writes[0])
  assert.equal(input.value, '')
  await click('solo')
  assert.deepEqual(names(), ['V12'])
  await click('Remove tag · V12 · solo')
  assert.equal(button('solo').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(names(), [])
  await click('solo')
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
  assert.doesNotMatch(container.textContent, /solo|Could not confirm the tag change/)
})

test('S23 drops late searches, retries malformed results and refreshes on saved draft changes', async t => {
  const { show, state, query, tick, click, names, container } = searchableVersions(t)
  await show()
  let finish
  state.delayedSearch = new Promise(resolve => { finish = resolve })
  await query('moon')
  assert.match(container.textContent, /Searching versions/)
  state.delayedSearch = undefined
  await query('Radio')
  assert.ok(state.searches[0].signal.aborted)
  await act(async () => finish(['id-12']))
  assert.deepEqual(names(), ['V34'])
  state.delayedSearch = Promise.resolve([null])
  await query('星光')
  assert.match(container.textContent, /Could not search versions/)
  assert.doesNotMatch(container.textContent, /No versions match/)
  state.delayedSearch = undefined
  await click('Retry search')
  await tick()
  assert.deepEqual(names(), ['V34'])
  state.savedText['id-12'] = ['星光']
  state.revision = 2
  await show()
  await tick()
  assert.deepEqual(names(), ['V12', 'V34'])
  state.delayedSearch = new Promise(resolve => { finish = resolve })
  await query('late')
  await click('Clear filters')
  await act(async () => finish([]))
  assert.ok(state.searches.at(-1).signal.aborted)
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
})

test('S23 switches songs and accounts without leaking active searches, tags or pending writes', async t => {
  const { show, state, type, query, field, search, click, names, container } = searchableVersions(t)
  await show()
  await query('moon')
  await click('night')
  await type(field('New tag · V12'), 'private')
  let finish
  state.pendingWrite = new Promise(resolve => { finish = resolve })
  await click('Add tag · V12')
  state.songId = 'next'
  await show()
  assert.ok(state.writeSignal.aborted)
  await act(async () => finish())
  assert.equal(search().value, '')
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
  assert.doesNotMatch(container.textContent, /private/)
  state.delayedSearch = new Promise(resolve => { finish = resolve })
  await query('late')
  state.account = 'two'
  await show()
  await act(async () => finish([]))
  assert.ok(state.searches.at(-1).signal.aborted)
  assert.equal(search().value, '')
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
})

test('S23 enforces the tag cap and localizes query, save, favorites and rating feedback', async t => {
  const { state, show, container, names, click, button, language, query, field, type } = searchableVersions(t)
  state.initial[0].tags = Array.from({ length: 12 }, (_, n) => 'tag-' + n)
  state.initial[0].favorite = false
  state.initial[0].rating = 3
  await show()
  assert.match(container.textContent, /Limit of 12 tags reached/)
  assert.equal(field('New tag · V12'), undefined)
  await click('Remove tag · V12 · tag-10')
  await language('zh-Hant')
  const input = field('新標籤 · V12')
  await type(input, 'tag-1')
  assert.match(container.textContent, /此標籤已存在/)
  await type(input, 'tag-10')
  state.failSave = true
  await click('新增標籤 · V12')
  assert.match(container.textContent, /無法確認標籤是否已儲存/)
  assert.ok(button('重試標籤修改 · V12'))
  await language('zh')
  assert.match(container.textContent, /无法确认标签是否已保存/)
  state.failSave = false
  await click('重试标签修改 · V12')
  assert.match(container.textContent, /已达到 12 个标签的上限/)
  await language('zh-Hant')
  await query('字'.repeat(201))
  assert.match(container.textContent, /搜尋詞最多 200 個字元/)
  await query('    ')
  assert.equal(state.searches.length, 0)
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
  await click('Favorites')
  assert.match(container.textContent, /尚未收藏任何版本/)
  await click('Rating ≥ 4')
  assert.match(container.textContent, /尚無評分達 4 星的版本/)
  await click('清除篩選')
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
})

test('S23 a failed search is distinct from empty, reload refreshes matches and clear preserves order and release', async t => {
  const { state, show, container, query, tick, click, names, language } = searchableVersions(t)
  state.initial[2].is_release = true
  state.initial[2].rating = 5
  await show()
  await act(async () => {
    const sort = container.findAll('SELECT')[0]
    sort.value = 'highest'
    sort.emit('change')
  })
  state.failSearch = true
  await query('星光')
  await language('zh')
  assert.match(container.textContent, /无法搜索版本。.*重试搜索/)
  assert.doesNotMatch(container.textContent, /没有符合筛选条件的版本/)
  await language('zh-Hant')
  assert.match(container.textContent, /無法搜尋版本。.*重試搜尋/)
  state.failSearch = false
  await click('重試搜尋')
  await tick()
  assert.deepEqual(names(), ['V34'])
  state.savedText['id-12'] = ['星光']
  await click('Reload versions')
  await tick()
  assert.deepEqual(names(), ['V12', 'V34'])
  await click('清除篩選')
  assert.deepEqual(names(), ['V56', 'V12', 'V34'])
  assert.match(container.findAll('OL').at(-1).findAll('LI')[0].textContent, /V56.*Release/)
  assert.equal(state.searches.length, 3)
  assert.deepEqual(state.writes, [])
})

test('version batch multi-select and favorite changes survive filters with per-item failures', async t => {
  const { show, click, button, container, state } = versions(t, [12, 34, 56])
  await show()
  assert.match(container.textContent, /Select versions to edit them together/)
  assert.notEqual(button('Favorite selected').getAttribute('disabled'), null)
  await click('Select V34')
  await click('Select V56')
  await click('Favorites')
  assert.match(container.textContent, /Selected \(2\) · V34, V56/)
  state.missing = 'id-56'
  await click('Favorite selected')
  assert.deepEqual(state.batches[0], { action: 'favorite', version_ids: ['id-34', 'id-56'] })
  assert.match(container.textContent, /V34 · Added to favorites/)
  assert.match(container.textContent, /V56 · Version unavailable/)
  assert.equal(button('Remove from favorites V34').getAttribute('aria-pressed'), 'true')
  await click('Select V12')
  await click('Select V34')
  await click('Unfavorite selected')
  assert.match(container.textContent, /V12 · Removed from favoritesV34 · Removed from favorites/)
  await click('All')
  assert.equal(button('Add to favorites V34').getAttribute('aria-pressed'), 'false')
  await click('Select V12')
  await click('Clear selection')
  assert.equal(button('Select V12').getAttribute('aria-pressed'), 'false')
  assert.equal(state.batches.length, 2)
})

test('version batch preview blocks hidden children and referenced drafts, cancel sends no deletion', async t => {
  const { show, click, button, container, state } = versions(t, [12, 34, 56])
  state.referenced = 'id-56'
  await show()
  await click('Select V12')
  await click('Select V56')
  await click('Favorites')
  await click('Preview deletion')
  assert.match(container.textContent, /V12 · Kept because it has child versions/)
  assert.match(container.textContent, /V56 · Kept because generation history uses this draft/)
  assert.match(container.textContent, /No selected versions can be deleted/)
  assert.notEqual(button('Delete listed leaves').getAttribute('disabled'), null)
  await click('Version tree language · 简体中文')
  assert.match(container.textContent, /有子版本，已保留/)
  await click('版本树语言 · 繁體中文')
  assert.match(container.textContent, /生成記錄引用了此草稿，已保留/)
  await click('取消刪除')
  assert.deepEqual(state.batches.map(item => item.action), ['preview_delete'])
})

for (const nextB of [56, 34]) {
  test('version comparison during pending batch deletion checks the latest pair with B = V' + nextB, async t => {
    const { show, click, button, container, state } = versions(t, [12, 34, 56])
    const beforeB = nextB === 56 ? 34 : 56
    state.readPair = () => {
      const id = state.comparisons.at(-1).url.split('/').at(-1)
      return { a: savedPair.a, b: { ...savedPair.b, id, version_number: Number(id.slice(3)), lyrics: ['line-' + id] } }
    }
    await show()
    await click('Compare versions')
    await click('Set as A · V12')
    await click('Set as B · V' + beforeB)
    await click('Select V34')
    await click('Preview deletion')
    const pending = Promise.withResolvers()
    state.batchReply = async (payload, nodes) => {
      assert.deepEqual(payload, { action: 'delete', version_ids: ['id-34'] })
      await pending.promise
      nodes.splice(nodes.findIndex(node => node.id === 'id-34'), 1)
      return [{ version_id: 'id-34', status: 'deleted' }]
    }
    await click('Delete listed leaves')
    await act(async () => {
      const picker = comparisonPanel(container).findAll('SELECT')[1]
      picker.value = 'id-' + nextB
      picker.emit('change')
    })
    assert.ok(comparisonPanel(container).textContent.includes('line-id-' + nextB))
    await act(async () => pending.resolve())
    assert.match(container.textContent, /V34 · Deleted/)
    assert.equal(button('Set as A · V12').getAttribute('aria-pressed'), String(nextB === 56),
      'Only clear the current comparison when it contains the deleted leaf')
    assert.equal(button('Set as B · V56').getAttribute('aria-pressed'), String(nextB === 56))
    const panel = comparisonPanel(container)
    assert.doesNotMatch(panel.textContent, /line-id-34/)
    assert.equal(panel.textContent.includes('line-id-56'), nextB === 56)
  })
}

test('version batch confirms only previewed leaves, keeps late parents and clears deleted comparisons', async t => {
  const { show, click, compare, button, container, state, metadata } = versions(t, [12, 34, 56])
  await show()
  await compare()
  assert.ok(metadata())
  for (const number of [34, 12, 56]) await click('Select V' + number)
  await click('Preview deletion')
  assert.match(container.textContent, /V34 · Will be deleted/)
  assert.match(container.textContent, /V12 · Kept because it has child versions/)
  assert.equal(state.batches.length, 1)
  state.newParent = 'id-56'
  await click('Delete listed leaves')
  assert.deepEqual(state.batches[1], { action: 'delete', version_ids: ['id-34', 'id-56'] })
  assert.match(container.textContent, /V34 · DeletedV12 · Kept because it has child versionsV56 · Kept because it has child versions/)
  assert.equal(metadata(), undefined)
  assert.equal(container.findAll('BUTTON').some(el => el.getAttribute('aria-label') === 'Select V34'), false)
  assert.equal(button('Select V56').getAttribute('aria-pressed'), 'false')
  await click('Version tree language · 繁體中文')
  assert.match(container.textContent, /V34 · 已刪除/)
})

test('version batch rejects incomplete replies, invalidates old previews on reload and isolates songs', async t => {
  const { show, click, container, state, button } = versions(t)
  await show()
  await click('Select V34')
  state.batchReply = () => []
  await click('Preview deletion')
  assert.match(container.textContent, /Could not confirm the results/)
  assert.doesNotMatch(container.textContent, /Delete listed leaves/)
  state.batchReply = undefined
  await click('Preview deletion')
  await click('Reload versions')
  assert.doesNotMatch(container.textContent, /Delete listed leaves/)
  await click('Preview deletion')
  state.songId = 'another'
  await show()
  assert.equal(button('Select V34').getAttribute('aria-pressed'), 'false')
  assert.doesNotMatch(container.textContent, /Delete listed leaves/)
  assert.ok(state.batches.every(batch => batch.action === 'preview_delete'))
})

test('version batch displays empty state in three languages and protects unsaved draft edits', async t => {
  const empty = versions(t, [])
  await empty.show()
  assert.match(empty.container.textContent, /No versions available for batch actions/)
  assert.notEqual(empty.button('Preview deletion').getAttribute('disabled'), null)
  await empty.click('Version tree language · 简体中文')
  assert.match(empty.container.textContent, /暂无可批量操作的版本/)
  await empty.click('版本树语言 · 繁體中文')
  assert.match(empty.container.textContent, /目前沒有可批次操作的版本/)
  const draft = versions(t, [12])
  draft.state.currentId = 'id-12'
  draft.state.dirty = true
  await draft.show()
  await draft.click('Select V12')
  await draft.click('Preview deletion')
  assert.match(draft.container.textContent, /Save the current draft before deleting it/)
  assert.notEqual(draft.button('Delete listed leaves').getAttribute('disabled'), null)
})

test('milestones pin visible links without moving tree rows and survive tag filtering and reload', async t => {
  const { show, click, state, names, container, query, button } = searchableVersions(t)
  const links = () => container.findAll('NAV').flatMap(nav => nav.findAll('A')).map(a => a.getAttribute('href'))
  await show()
  await click('Milestones')
  assert.match(container.textContent, /No milestones yet/)
  await click('All')
  await click('Mark milestone V56')
  await click('Mark milestone V34')
  assert.deepEqual(state.writes, [56, 34].map(id => ['/api/versions/id-' + id + '/milestone', { milestone: true }]))
  await click('Reload versions')
  assert.deepEqual(names(), ['V12', 'V34', 'V56'])
  assert.deepEqual(links(), ['#version-id-34', '#version-id-56'])
  for (const target of links()) assert.ok(container.findAll('LI').some(li => '#' + li.getAttribute('id') === target))
  assert.match(container.textContent, /Pinned milestones · 2V34 · Radio MixV56 · Instrumental/)
  await click('Milestones')
  await click('night')
  await click('demo')
  assert.deepEqual(names(), ['V56'])
  assert.deepEqual(links(), ['#version-id-56'])
  await query('moon')
  assert.deepEqual(links(), [])
  assert.match(container.textContent, /No versions match these filters/)
  await click('Clear filters')
  await click('Remove milestone V34')
  assert.deepEqual(state.writes.at(-1)[1], { milestone: false })
  assert.deepEqual(links(), ['#version-id-56'])
  assert.equal(button('Remove from favorites V12').getAttribute('aria-pressed'), 'true')
})

test('milestone errors, pending actions and account changes never publish an unconfirmed pin', async t => {
  const { state, show, click, container, button } = versions(t)
  state.failSave = true
  await show()
  await click('Mark milestone V12')
  assert.match(container.textContent, /Could not confirm the milestone change/)
  await click('Version tree language · 简体中文')
  assert.match(container.textContent, /无法确认里程碑修改/)
  await click('版本树语言 · 繁體中文')
  assert.match(container.textContent, /無法確認里程碑變更/)
  state.failSave = false
  await click('標記里程碑 V12')
  assert.match(container.textContent, /置頂里程碑/)
  await click('只看里程碑')
  await click('取消里程碑 V12')
  assert.match(container.textContent, /尚無里程碑/)
  await click('全部')
  let finish
  state.pendingWrite = new Promise(resolve => { finish = resolve })
  await click('標記里程碑 V34')
  assert.equal(button('標記里程碑 V12').getAttribute('disabled'), '')
  assert.match(container.textContent, /正在儲存里程碑/)
  state.account = 'other'
  await show()
  assert.ok(state.writeSignal.aborted)
  await act(async () => finish())
  assert.equal(button('Mark milestone V34').getAttribute('aria-pressed'), 'false')
  assert.doesNotMatch(container.textContent, /Pinned milestones/)
})
