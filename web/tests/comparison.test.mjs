import assert from 'node:assert/strict'
import test from 'node:test'
import { loadAudio, playSide, stopAudio } from '../src/audio.ts'
import { compareGenes } from '../src/fusion.ts'
import { language } from '../src/language.ts'
import { comparisonReducer, emptyComparison, versionCopy, versionRows, versionSource } from '../src/versions.ts'

const select = (selection, side, id) => comparisonReducer(selection, { side, id })

test('either slot can be first, replaced or deselected without moving the other version', () => {
  const first = select(emptyComparison, 'B', 'v3')
  const pair = select(first, 'A', 'v5')
  assert.deepEqual(first, { A: null, B: 'v3' })
  assert.deepEqual(pair, { A: 'v5', B: 'v3' })
  assert.deepEqual(select(pair, 'A', 'v1'), { A: 'v1', B: 'v3' })
  assert.deepEqual(select(pair, 'B', 'v2'), { A: 'v5', B: 'v2' })
  assert.deepEqual(select(pair, 'A', 'v5'), first)
  assert.deepEqual(select(first, 'B', 'v3'), emptyComparison)
  assert.deepEqual(emptyComparison, { A: null, B: null })
})

test('a version cannot compare with itself, even when replacing an occupied slot', () => {
  const a = select(emptyComparison, 'A', 'v1')
  assert.equal(select(a, 'B', 'v1'), a)
  const pair = select(a, 'B', 'v2')
  assert.equal(select(pair, 'A', 'v2'), pair)
  assert.equal(select(pair, 'B', 'v1'), pair)
})

test('sources retain parent numbers when filtering and labels default to English', () => {
  const rows = versionRows([
    { id: 'root', version_number: 2, parent_version_id: null, status: null, is_draft: true },
    { id: 'preview', version_number: 7, parent_version_id: 'root', status: 'succeeded', favorite: true },
    { id: 'manual', version_number: 9, parent_version_id: null, status: null, is_draft: false },
  ])
  const [child] = rows.filter(row => row.node.favorite)
  assert.equal(versionSource(child.node, child.parent), 'Generated preview · Parent V2')
  assert.equal(versionSource(child.node, child.parent, 'zh'), '生成试听 · 父版本 V2')
  assert.equal(versionSource(rows[0].node, rows[0].parent), 'Draft · Root')
  assert.equal(versionSource(rows[2].node, rows[2].parent, 'zh'), '手动版本 · 根版本')
  assert.equal(versionCopy[language(null)].clear, 'Clear comparison')
  assert.equal(versionCopy[language('zh')].clear, '清除对比')
})

test('only the five musical fields count, with exact text and ordered instrument entries', () => {
  const a = { title: 'Ignored', genre: 'pop', mood: 'bright', instruments: ['bell', '笛子'], vocals: 'solo', perspective: 'I' }
  const b = { ...a, title: 'Other', mood: 'calm', instruments: [...a.instruments], perspective: 'we' }
  const rows = compareGenes(a, b)
  assert.deepEqual(rows.map(({ key, same }) => [key, same]), [
    ['genre', true], ['mood', false], ['instruments', true], ['vocals', true], ['perspective', false],
  ])
  assert.deepEqual(rows[1], { key: 'mood', left: 'bright', right: 'calm', same: false })
  assert.equal(compareGenes(a, { ...b, instruments: ['笛子', 'bell'] })[2].same, false)
  assert.equal(compareGenes(a, { ...b, instruments: ['bell, 笛子'] })[2].same, false)
  assert.ok(compareGenes(a, { ...b, genre: 'Pop', instruments: ['bell'], vocals: 'duet' }).every(row => !row.same))
  assert.ok(compareGenes(a, { ...b, mood: a.mood, perspective: a.perspective }).every(row => row.same))
})

test('partial manual versions never borrow missing fields from the draft', () => {
  const rows = compareGenes({ genre: 'jazz', instruments: ['drums'] }, { vocals: 'solo' })
  assert.deepEqual(rows.map(row => row.same), [false, true, false, false, true])
  assert.deepEqual(rows[1], { key: 'mood', left: undefined, right: undefined, same: true })
})

const audioPath = n => `/api/generations/00000000-0000-4000-8000-00000000000${n}/audio`

test('authenticated audio reads are GET-only, switch a single player, replay and stop on clear', async () => {
  const calls = []
  const signal = new globalThis.AbortController().signal
  const api = async (path, options) => {
    assert.deepEqual(options, { signal, responseType: 'blob' })
    calls.push(path)
    return new globalThis.Blob([new Uint8Array([calls.length])])
  }
  const sources = { A: await loadAudio(api, audioPath(1), signal), B: await loadAudio(api, audioPath(2), signal) }
  const events = []
  const player = {
    src: '', currentTime: 0,
    pause() { events.push('pause') },
    async play() { events.push(this.src) },
    removeAttribute(key) { assert.equal(key, 'src'); this.src = '' },
    load() { events.push('reset') },
  }
  try {
    assert.notEqual(sources.A, sources.B)
    await playSide(player, sources, 'A')
    assert.equal(player.src, sources.A)
    await playSide(player, sources, 'B')
    assert.equal(player.src, sources.B)
    player.currentTime = 0.75
    await playSide(player, sources, 'B')
    assert.equal(player.currentTime, 0)
    await playSide(player, { ...sources, A: '' }, 'A')
    assert.equal(player.src, sources.B)
    stopAudio(player)
    assert.equal(player.src, '')
    assert.deepEqual(events, ['pause', sources.A, 'pause', sources.B, 'pause', sources.B, 'pause', 'reset'])
    assert.deepEqual(calls, [audioPath(1), audioPath(2)])
  } finally {
    for (const src of Object.values(sources)) globalThis.URL.revokeObjectURL(src)
  }
})

test('clearing while audio is in flight discards the result, and unrelated URLs never reach the API', async () => {
  const controller = new globalThis.AbortController()
  let reads = 0
  const api = async () => {
    reads++
    controller.abort()
    return new globalThis.Blob([])
  }
  for (const path of ['/api/generations', 'https://invalid.example' + audioPath(1), audioPath(1) + '?x']) {
    await assert.rejects(loadAudio(api, path, controller.signal), /Invalid preview path/)
  }
  await assert.rejects(loadAudio(api, audioPath(1), controller.signal), { name: 'AbortError' })
  await assert.rejects(loadAudio(api, audioPath(2), controller.signal), { name: 'AbortError' })
  assert.equal(reads, 1)
})
