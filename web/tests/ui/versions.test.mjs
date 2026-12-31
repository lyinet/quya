import assert from 'node:assert/strict'
import test from 'node:test'
import { act, h, Locale, mount, VersionTree } from './render.mjs'

function versions(t) {
  const ui = mount(t)
  const initial = [12, 34].map((number, index) => ({
    id: 'id-' + number, version_number: number, parent_version_id: index ? 'id-12' : null,
    created_at: '2026-02-03T04:05:06Z', is_draft: false, status: 'succeeded',
    mock: true, favorite: !index, rating: index ? 2 : 4,
  }))
  // Deliberately reuse the same version IDs in otherwise independent test libraries.
  const libraries = new Map()
  const state = { lang: 'en', account: 'one', songId: 'song', latest: null, reads: 0, writes: [] }
  const bytes = new WeakMap()
  const sources = new Map()
  state.audio = []
  state.revoked = []
  t.mock.method(globalThis.URL, 'createObjectURL', blob => {
    const url = 'blob:clip-' + sources.size
    sources.set(url, bytes.get(blob))
    return url
  })
  t.mock.method(globalThis.URL, 'revokeObjectURL', url => state.revoked.push(url))
  const api = async (url, { method, body, responseType, signal }) => {
    const scope = JSON.stringify([state.account, state.songId])
    if (!libraries.has(scope)) libraries.set(scope, globalThis.structuredClone(initial))
    const nodes = libraries.get(scope)
    if (url.endsWith('/audio') && responseType === 'blob') {
      state.audio.push(url)
      if (state.failAudio === url) throw new TypeError()
      const blob = new globalThis.Blob(['synthetic'])
      bytes.set(blob, url)
      return blob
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
    if (field === 'reuse') {
      if (id === state.missing) throw new Error('Missing snapshot')
      return {
        source: { version_id: id, version_number: node.version_number },
        genes: { genre: 'genre-' + id }, choruses: [],
        audio_url: state.silent === id ? undefined : '/api/generations/' + id + '/audio',
      }
    }
    if (method !== 'PUT') throw new Error('Unexpected request')
    state.writes.push([url, JSON.parse(body)])
    if (state.pendingWrite) {
      state.writeSignal = signal
      await state.pendingWrite
      signal.throwIfAborted()
    }
    if (state.failSave) throw new Error('Save failed')
    Object.assign(node, JSON.parse(body))
  }
  const show = () => ui.render(h(Locale.Provider, { value: state.lang }, h('form', null,
    h(VersionTree, {
      key: state.account, api: (...args) => api(...args), songId: state.songId, latest: state.latest, currentId: 'draft',
      allowReuse: true, base: {}, onReuse: assert.fail,
    }),
    state.draftAudio && h('audio'),
  )))
  const compare = async () => {
    await ui.click('Set as A · V12')
    await ui.click('Set as B · V34')
  }
  const metadata = () => ui.container.findAll('TABLE')[0]?.textContent
  const dialog = () => ui.container.findAll('DIALOG')[0]
  const player = () => ui.container.findAll('AUDIO')[0]
  const playing = () => act(async () => player().emit('playing'))
  const source = () => sources.get(player().currentSrc)
  return { ...ui, state, show, compare, metadata, dialog, player, playing, source }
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
  test('blind order ' + draw + ' stays anonymous until playback and choice, then writes only the winner', async t => {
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
