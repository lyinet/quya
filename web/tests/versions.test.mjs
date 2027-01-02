import assert from 'node:assert/strict'
import test from 'node:test'
import { language } from '../src/language.ts'
import {
  blindWinRate, comparisonReducer, emptyComparison, loadVersions, needsVersionRead, recommendedVersionId,
  isRestoredVersion, restoreLyricsPath, saveBlindResult, saveFavorite, saveRating, saveRelease, saveTags, searchVersions, validVersionTag,
  versionCopy, versionMetadata, versionOrders, versionRows, visibleVersionRows,
} from '../src/versions.ts'

function version(number, parent = null) {
  return {
    id: 'id-' + number, version_number: number, parent_version_id: parent && 'id-' + parent,
    created_at: '2026-02-03T04:05:06Z', favorite: false, rating: null,
    status: parent ? 'succeeded' : null, mock: parent ? true : null, is_draft: !parent,
  }
}

test('version tree preserves siblings, intervening roots, grandchildren and parent labels in filtered rows', () => {
  const input = [version(3), version(2, 1), version(4, 1), version(1), version(5, 2), version(6, 3)]
  input[4].favorite = true
  const rows = versionRows(input)
  assert.deepEqual(rows.map(({ node, depth, parent }) => [node.version_number, depth, parent]), [
    [1, 0, undefined], [2, 1, 1], [5, 2, 2], [4, 1, 1], [3, 0, undefined], [6, 1, 3],
  ])
  assert.equal(rows.filter(({ node }) => node.favorite)[0].parent, 2)
  assert.equal(input[0].version_number, 3)
  assert.deepEqual(versionRows([]), [])
  assert.equal(versionRows([version(3, 1)])[0].depth, 0)
})

test('version labels align and comparison covers local creation time, every status, mock, live and no job', () => {
  assert.equal(language(null), 'en')
  assert.deepEqual(Object.keys(versionCopy).sort(), ['en', 'zh', 'zh-Hant'])
  assert.deepEqual(Object.keys(versionCopy.en).sort(), Object.keys(versionCopy.zh).sort())
  assert.deepEqual(Object.keys(versionCopy.en).sort(), Object.keys(versionCopy['zh-Hant']).sort())
  for (const key of Object.keys(versionCopy.en)) {
    assert.match(versionCopy.en[key], /[a-z]/i)
    assert.match(versionCopy.zh[key], /\p{Script=Han}/u)
    assert.match(versionCopy['zh-Hant'][key], /\p{Script=Han}/u)
  }
  const root = version(1)
  const child = version(2, 1)
  assert.deepEqual(versionMetadata(child), {
    created: new Date(child.created_at).toLocaleString('en-US'), status: 'Succeeded', mode: 'Simulated provider',
    rating: 'Unrated', favoriteStatus: 'No', blindScore: '0 / 0',
  })
  for (const [lang, copy] of Object.entries(versionCopy)) {
    assert.equal(versionMetadata(root, lang).status, copy.draft)
    assert.equal(versionMetadata({ ...root, is_draft: false }, lang).status, copy.manual)
    assert.equal(versionMetadata(root, lang).mode, copy.noMode)
    assert.equal(versionMetadata(child, lang).mode, copy.mock)
    assert.equal(versionMetadata({ ...child, mock: false }, lang).mode, copy.live)
    for (const status of ['queued', 'running', 'failed', 'succeeded']) {
      assert.equal(versionMetadata({ ...child, status }, lang).status, copy[status])
    }
  }
})

test('traditional version metadata uses the traditional locale and copy', () => {
  const node = { ...version(2, 1), status: 'succeeded', mock: true, rating: 4 }
  const metadata = versionMetadata(node, 'zh-Hant')
  assert.equal(metadata.status, versionCopy['zh-Hant'].succeeded)
  assert.equal(metadata.mode, versionCopy['zh-Hant'].mock)
  assert.equal(metadata.rating, '4 / 5')
  assert.equal(metadata.created, new Date(node.created_at).toLocaleString('zh-Hant'))
})

test('clear returns both the partial selection and a full pair to the ordinary tree in one action', () => {
  const a = comparisonReducer(emptyComparison, { side: 'A', id: 'v2' })
  const pair = comparisonReducer(a, { side: 'B', id: 'v1' })
  assert.deepEqual(pair, { A: 'v2', B: 'v1' })
  for (const selection of [emptyComparison, a, pair]) {
    assert.deepEqual(comparisonReducer(selection, 'clear'), { A: null, B: null })
  }
  assert.deepEqual(pair, { A: 'v2', B: 'v1' })
})

test('restore lyrics requests are scoped to a source and validate a new child receipt', () => {
  assert.equal(restoreLyricsPath('id-34'), '/api/versions/id-34/restore-lyrics')
  assert.ok(isRestoredVersion({ id: 'new', version_number: 5, parent_version_id: 'id-12' }))
  assert.ok(isRestoredVersion({ id: 'new', version_number: 5, parent_version_id: null }))
  for (const bad of [null, {}, { id: 'new', version_number: 0, parent_version_id: 'id-12' },
    { id: 'new', version_number: 5, parent_version_id: 12 }]) {
    assert.equal(isRestoredVersion(bad), false)
  }
})

test('a restored preview refreshes a stale tree once and leaves failed reads retryable', () => {
  const key = 'song:0'
  const first = { key, latest: null, nodes: [version(1), version(2, 1)] }
  assert.equal(needsVersionRead(undefined, key, null), true)
  assert.equal(needsVersionRead(first, key, null), false)
  assert.equal(needsVersionRead(first, key, 2), false)
  assert.equal(needsVersionRead(first, key, 3), true)
  const failed = { key, latest: 3, nodes: null }
  assert.equal(needsVersionRead(failed, key, 3), false)
  assert.equal(needsVersionRead(failed, 'song:1', 3), true)
  assert.equal(needsVersionRead(failed, key, 4), true)
})

test('read every metadata page in sequence before linking a late child to an early parent', async () => {
  const signal = new globalThis.AbortController().signal
  const calls = []
  const nodes = await loadVersions(async (url, options) => {
    assert.equal(options.signal, signal)
    calls.push(url)
    return calls.length === 1 ? Array.from({ length: 100 }, (_, i) => version(i + 1))
      : [{ ...version(101, 1), rating: 5 }]
  }, 'song', signal)
  assert.deepEqual(calls, [0, 100].map(n => '/api/songs/song/version-tree?limit=100&offset=' + n))
  assert.equal(versionRows(nodes)[1].node.version_number, 101)
  assert.equal(versionRows(nodes)[1].parent, 1)
  assert.equal(visibleVersionRows(versionRows(nodes), 'all', 'highest')[0].node.version_number, 101)
})

test('an aborted or failed tree read never returns a partial list', async () => {
  const controller = new globalThis.AbortController()
  let calls = 0
  await assert.rejects(loadVersions(async () => {
    calls++
    controller.abort()
    return Array.from({ length: 100 }, (_, i) => version(i + 1))
  }, 'song', controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
  await assert.rejects(loadVersions(async () => { throw new TypeError('offline') },
    'song', new globalThis.AbortController().signal), TypeError)
})

test('favorite writes send only the requested boolean and failures propagate for retry', async () => {
  const signal = new globalThis.AbortController().signal
  const writes = []
  const api = async (url, options) => {
    assert.equal(url, '/api/versions/id-2/favorite')
    assert.equal(options.signal, signal)
    assert.equal(options.method, 'PUT')
    writes.push(JSON.parse(options.body))
    if (writes.length === 1) throw new TypeError('offline')
  }
  await assert.rejects(saveFavorite(api, 'id-2', true, signal), TypeError)
  await saveFavorite(api, 'id-2', true, signal)
  await saveFavorite(api, 'id-2', false, signal)
  assert.deepEqual(writes, [{ favorite: true }, { favorite: true }, { favorite: false }])
})

test('S20 never merges conflicting releases from pages read across a switch', async () => {
  const signal = new globalThis.AbortController().signal
  const firstPage = Array.from({ length: 100 }, (_, i) => version(i + 1))
  firstPage[0].is_release = true
  const lastPage = [{ ...version(101), is_release: true }]
  const read = () => loadVersions(async url => url.endsWith('offset=0') ? firstPage : lastPage, 'song', signal)
  await assert.rejects(read(), TypeError)
  firstPage[0].is_release = false
  const fresh = await read()
  assert.deepEqual(fresh.filter(node => node.is_release).map(node => node.id), ['id-101'])
})

test('S20 release retries PUT the same explicit choice and never send an owner or song', async () => {
  const signal = new globalThis.AbortController().signal
  const writes = []
  const api = async (url, options) => {
    assert.equal(url, '/api/versions/id-2/release')
    assert.equal(options.method, 'PUT')
    assert.equal(options.signal, signal)
    writes.push(JSON.parse(options.body))
    if (writes.length === 1) throw new TypeError('offline')
  }
  await assert.rejects(saveRelease(api, 'id-2', true, signal), TypeError)
  for (const choice of [true, false, false]) await saveRelease(api, 'id-2', choice, signal)
  assert.deepEqual(writes, [true, true, false, false].map(release => ({ release })))
})

test('S18 confirms one complete, plausible score for each side in either order', async () => {
  const pick = { roundId: 'round', winner_id: 'win', loser_id: 'loss' }
  const win = { version_id: 'win', blind_wins: 2, blind_total: 3 }
  const loss = { version_id: 'loss', blind_wins: 0, blind_total: 1 }
  const save = response => saveBlindResult(async () => response, pick, new AbortController().signal)
  assert.deepEqual(await save([loss, win]), [loss, win])
  for (const response of [
    undefined, null, {}, [], [win], [win, win], [loss, loss], [win, null], [win, loss, win],
    [win, { ...loss, version_id: 'another' }], [{ ...win, blind_wins: 0 }, loss],
    [win, { ...loss, blind_total: 0 }], [win, { ...loss, blind_wins: -1 }],
    [win, { ...loss, blind_wins: 1 }], [{ ...win, blind_wins: 4 }, loss],
    [{ ...win, blind_total: 3.5 }, loss], [{ ...win, blind_wins: '2' }, loss],
    [win, { ...loss, blind_total: Number.MAX_SAFE_INTEGER + 1 }],
  ]) await assert.rejects(save(response), /Invalid blind result scores/)
})

test('rating writes set all five stars, retry a failed save and clear with an explicit null', async () => {
  const signal = new globalThis.AbortController().signal
  const writes = []
  const api = async (url, options) => {
    assert.equal(url, '/api/versions/id-3/rating')
    assert.equal(options.method, 'PUT')
    assert.equal(options.signal, signal)
    writes.push(JSON.parse(options.body))
    if (writes.length === 1) throw new TypeError('offline')
  }
  await assert.rejects(saveRating(api, 'id-3', 1, signal), TypeError)
  for (const value of [1, 2, 3, 4, 5, 5, null, null]) await saveRating(api, 'id-3', value, signal)
  assert.deepEqual(writes, [1, 1, 2, 3, 4, 5, 5, null, null].map(rating => ({ rating })))
})

test('only integer scores from one through five or null can reach the rating API', async () => {
  const signal = new globalThis.AbortController().signal
  for (const value of [undefined, 0, -1, 6, 2.5, NaN, '4', false]) {
    await assert.rejects(saveRating(assert.fail, 'id-3', value, signal), RangeError)
  }
})

function ratedTree() {
  return versionRows([
    version(1), { ...version(2), rating: 4 }, { ...version(3, 1), favorite: true, rating: 4 },
    { ...version(4, 3), rating: 5 }, { ...version(5, 1), favorite: true, rating: 3 },
    { ...version(6, 2), favorite: true },
  ])
}

const numbers = rows => rows.map(({ node }) => node.version_number)

test('all, favorites and rating ≥ 4 filter independently and retain hidden parent labels', () => {
  const rows = ratedTree()
  assert.deepEqual(numbers(visibleVersionRows(rows, 'all', 'tree')), [1, 3, 4, 5, 2, 6])
  assert.deepEqual(numbers(visibleVersionRows(rows, 'favorites', 'tree')), [3, 5, 6])
  const high = visibleVersionRows(rows, 'highRated', 'tree')
  assert.deepEqual(numbers(high), [3, 4, 2])
  assert.equal(high[0].parent, 1)
  assert.deepEqual(visibleVersionRows(versionRows([version(1)]), 'highRated', 'highest'), [])
})

test('rating sort spans branches, breaks ties by version number and keeps unrated versions last both ways', () => {
  const rows = ratedTree()
  assert.deepEqual(numbers(visibleVersionRows(rows, 'all', 'highest')), [4, 2, 3, 5, 1, 6])
  assert.deepEqual(numbers(visibleVersionRows(rows, 'all', 'lowest')), [5, 2, 3, 4, 1, 6])
  assert.deepEqual(numbers(visibleVersionRows(rows, 'favorites', 'lowest')), [5, 3, 6])
  assert.deepEqual(numbers(visibleVersionRows(rows, 'highRated', 'highest')), [4, 2, 3])
  assert.deepEqual(numbers(rows), [1, 3, 4, 5, 2, 6])
})

function scored(number, wins, rounds, parent = null) {
  return { ...version(number, parent), blind_wins: wins, blind_total: rounds }
}

test('S19 descending blind rates span branches, with zero wins ahead of unplayed versions', () => {
  const rows = versionRows([
    version(1), scored(2, 4, 8), scored(3, 2, 3, 1), scored(4, 0, 3, 1),
    scored(5, 0, 0), scored(6, 1, 2, 3), scored(7, 1, 1),
  ])
  assert.equal(versionOrders[0], 'tree')
  assert.deepEqual(numbers(visibleVersionRows(rows, 'all', 'winRate')), [7, 3, 2, 6, 4, 1, 5])
  assert.deepEqual(numbers(visibleVersionRows(rows, 'all', 'tree')), [1, 3, 6, 4, 2, 5, 7])
  assert.equal(blindWinRate(scored(1, 0, 3)), 0)
  assert.equal(blindWinRate(scored(1, 2, 3)), 2 / 3)
})

test('S19 recommends only at three rounds, breaking exact ties by ascending version number', () => {
  const early = scored(1, 2, 2)
  const eligible = scored(4, 2, 3)
  const tied = scored(3, 4, 6)
  assert.equal(recommendedVersionId([early]), undefined)
  assert.equal(recommendedVersionId([early, eligible]), eligible.id)
  assert.equal(recommendedVersionId([eligible, early, tied]), tied.id)
  assert.equal(recommendedVersionId([tied, eligible, early]), tied.id)
  const close = [scored(1, 1, 3), scored(2, 3334, 10000)]
  assert.equal(recommendedVersionId(close), 'id-2')
  assert.deepEqual(numbers(visibleVersionRows(versionRows(close), 'all', 'winRate')), [2, 1])
})

test('S19 empty, legacy and unplayed histories have no rate and no recommendation', () => {
  const nodes = [scored(2, 0, 0), version(1)]
  for (const node of nodes) assert.equal(blindWinRate(node), null)
  assert.equal(recommendedVersionId(nodes), undefined)
  assert.equal(recommendedVersionId([]), undefined)
  assert.deepEqual(numbers(visibleVersionRows(versionRows(nodes), 'all', 'winRate')), [1, 2])
  assert.deepEqual(visibleVersionRows([], 'all', 'winRate'), [])
})

test('a tree response without ratings keeps existing favorites and treats missing scores as unrated', () => {
  const older = { ...version(1), favorite: true }
  delete older.rating
  const rows = versionRows([older, { ...version(2), rating: 2 }])
  assert.equal(versionMetadata(older).rating, 'Unrated')
  assert.equal(versionMetadata(older, 'zh').rating, '未评分')
  assert.deepEqual(numbers(visibleVersionRows(rows, 'favorites', 'tree')), [1])
  assert.deepEqual(numbers(visibleVersionRows(rows, 'all', 'lowest')), [2, 1])
  assert.deepEqual(visibleVersionRows(rows, 'highRated', 'highest'), [])
})

test('reloaded ratings and favorites stay independent in both A/B columns even when a filter hides them', async () => {
  const signal = new globalThis.AbortController().signal
  const stored = [version(1), version(2, 1)]
  const api = async (url, options) => {
    if (url.startsWith('/api/songs/')) return globalThis.structuredClone(stored)
    const [, , , id, field] = url.split('/')
    stored.find(node => node.id === id)[field] = JSON.parse(options.body)[field]
  }
  const pair = comparisonReducer(comparisonReducer(emptyComparison, { side: 'B', id: 'id-1' }),
    { side: 'A', id: 'id-2' })
  const read = async () => versionRows(await loadVersions(api, 'song', signal))
  const compare = (rows, lang) => [pair.A, pair.B].map(id => {
    const { rating, favoriteStatus } = versionMetadata(rows.find(row => row.node.id === id).node, lang)
    return [rating, favoriteStatus]
  })
  await saveRating(api, pair.A, 4, signal)
  await saveFavorite(api, pair.A, true, signal)
  await saveRating(api, pair.B, 1, signal)
  const first = await read()
  assert.deepEqual(numbers(visibleVersionRows(first, 'favorites', 'highest')), [2])
  assert.deepEqual(compare(first), [['4 / 5', 'Yes'], ['1 / 5', 'No']])
  await saveRating(api, pair.A, null, signal)
  const cleared = await read()
  assert.deepEqual(visibleVersionRows(cleared, 'highRated', 'highest'), [])
  assert.deepEqual(compare(cleared, 'zh'), [['未评分', '已收藏'], ['1 / 5', '未收藏']])
  await saveFavorite(api, pair.A, false, signal)
  assert.deepEqual(compare(await read()), [['Unrated', 'No'], ['1 / 5', 'No']])
})

test('S23 sends only the complete tag list, counts code points and rejects malformed metadata', async () => {
  const signal = new globalThis.AbortController().signal
  const calls = []
  const api = async (url, options) => {
    assert.equal(options.signal, signal)
    calls.push([options.method, url, JSON.parse(options.body)])
  }
  const tags = ['原版', 'Demo', 'demo', '🎵'.repeat(32), ...Array.from({ length: 8 }, (_, i) => String(i))]
  assert.equal(validVersionTag('🎵'.repeat(32)), true)
  assert.equal(validVersionTag('🎵'.repeat(33)), false)
  await saveTags(api, 'item', tags, signal)
  await saveTags(api, 'item', [], signal)
  for (const bad of [[...tags, 'extra'], ['demo', 'demo'], [''], [' x '], ['a\nb'], ['a，b'], [null], null]) {
    assert.throws(() => saveTags(api, 'item', bad, signal), RangeError)
    await assert.rejects(loadVersions(async () => [{ ...version(1), tags: bad }], 'song', signal), TypeError)
  }
  await assert.rejects(loadVersions(async () => [{ ...version(1), change_summary: {} }], 'song', signal), TypeError)
  assert.deepEqual(calls, [
    ['PUT', '/api/versions/item/tags', { tags }], ['PUT', '/api/versions/item/tags', { tags: [] }],
  ])
})

test('S23 accepts old BOM edges on reads only and preserves interior characters and case', async () => {
  const { signal } = new AbortController()
  const tags = ['\uFEFFnight', '夜 \uFEFF', '\uFEFF', 'night', 'Night', 'a\uFEFFb']
  const page = [{ ...version(1), tags }, { ...version(2), tags: ['demo'] }]
  const nodes = await loadVersions(async () => page, 'song', signal)
  assert.deepEqual(nodes.map(node => node.tags), [['night', '夜', 'Night', 'a\uFEFFb'], ['demo']])
  assert.equal(page[0].tags[0], '\uFEFFnight')
  assert.equal(validVersionTag('a\uFEFFb'), true)
  for (const bad of ['\uFEFFnight', 'night\uFEFF', '\uFEFF', '\u0085night']) {
    assert.equal(validVersionTag(bad), false)
    assert.throws(() => saveTags(assert.fail, 'item', [bad], signal), RangeError)
  }
  for (const bad of ['\u0085night', '\uFEFFa,b', '\uFEFFa\nb', '\uFEFF' + 'a'.repeat(32)]) {
    await assert.rejects(loadVersions(async () => [{ ...version(1), tags: [bad] }], 'song', signal), TypeError)
  }
})

test('S23 search keeps literal lyric fragments in the request body and rejects invalid IDs', async () => {
  const signal = new globalThis.AbortController().signal
  const query = '月光 %_/+?#'
  const ids = await searchVersions(async (url, options) => {
    assert.equal(url, '/api/songs/song/version-search')
    assert.equal(options.method, 'POST')
    assert.equal(options.signal, signal)
    assert.deepEqual(JSON.parse(options.body), { query })
    return ['id-2', 'id-4']
  }, 'song', query, signal)
  assert.deepEqual([...ids], ['id-2', 'id-4'])
  for (const value of [null, 'id-2', [null], [1], { ids: [] }]) {
    await assert.rejects(searchVersions(async () => value, 'song', query, signal), TypeError)
  }
})

test('S23 combines matches with tags across pages, keeping the original parent and sort order', async () => {
  const signal = new globalThis.AbortController().signal
  const pages = [
    Array.from({ length: 100 }, (_, i) => ({
      ...version(i + 1), tags: ['demo', 'night'], rating: 4, favorite: true,
    })),
    [
      { ...version(101, 1), tags: ['night', 'demo'], rating: 5, favorite: true },
      { ...version(102, 2), tags: ['night', 'Demo'], rating: 5, favorite: true },
    ],
  ]
  const rows = versionRows(await loadVersions(async () => pages.shift(), 'song', signal))
  const ids = new Set(['id-2', 'id-101', 'id-102', 'id-other-song'])
  const result = visibleVersionRows(rows, 'favorites', 'highest', ['demo', 'night'], ids)
  assert.deepEqual(result.map(({ node, parent }) => [node.version_number, parent]), [[101, 1], [2, undefined]])
  assert.equal(rows.length, 102)
})

test('milestones span pages, retain hidden parents, reject malformed flags and support old nodes', async () => {
  const signal = new AbortController().signal
  const pages = [Array.from({ length: 100 }, (_, i) => version(i + 1)),
    [{ ...version(101, 1), milestone: true, tags: ['night'] }]]
  pages[0][1].milestone = true
  const rows = versionRows(await loadVersions(async () => pages.shift(), 'song', signal))
  assert.deepEqual(numbers(visibleVersionRows(rows, 'milestones', 'tree')), [101, 2])
  const visible = visibleVersionRows(rows, 'milestones', 'tree', ['night'])
  assert.deepEqual(numbers(visible), [101])
  assert.equal(visible[0].parent, 1)
  await assert.rejects(loadVersions(async () => [{ ...version(1), milestone: 'false' }], 'song', signal), TypeError)
})
