import assert from 'node:assert/strict'
import test from 'node:test'
import { language } from '../src/language.ts'
import {
  comparisonReducer, emptyComparison, loadVersions, needsVersionRead, saveFavorite, versionCopy, versionMetadata, versionRows,
} from '../src/versions.ts'

function version(number, parent = null) {
  return {
    id: 'id-' + number, version_number: number, parent_version_id: parent && 'id-' + parent,
    created_at: '2026-02-03T04:05:06Z', favorite: false,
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
  assert.deepEqual(Object.keys(versionCopy).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(versionCopy.en).sort(), Object.keys(versionCopy.zh).sort())
  for (const key of Object.keys(versionCopy.en)) {
    assert.match(versionCopy.en[key], /[a-z]/i)
    assert.match(versionCopy.zh[key], /\p{Script=Han}/u)
  }
  const root = version(1)
  const child = version(2, 1)
  assert.deepEqual(versionMetadata(child), {
    created: new Date(child.created_at).toLocaleString('en-US'), status: 'Succeeded', mode: 'Simulation',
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

test('clear returns both the partial selection and a full pair to the ordinary tree in one action', () => {
  const a = comparisonReducer(emptyComparison, { side: 'A', id: 'v2' })
  const pair = comparisonReducer(a, { side: 'B', id: 'v1' })
  assert.deepEqual(pair, { A: 'v2', B: 'v1' })
  for (const selection of [emptyComparison, a, pair]) {
    assert.deepEqual(comparisonReducer(selection, 'clear'), { A: null, B: null })
  }
  assert.deepEqual(pair, { A: 'v2', B: 'v1' })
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
    return calls.length === 1 ? Array.from({ length: 100 }, (_, i) => version(i + 1)) : [version(101, 1)]
  }, 'song', signal)
  assert.deepEqual(calls, [0, 100].map(n => '/api/songs/song/version-tree?limit=100&offset=' + n))
  assert.equal(versionRows(nodes)[1].node.version_number, 101)
  assert.equal(versionRows(nodes)[1].parent, 1)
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
