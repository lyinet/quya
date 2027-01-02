import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import test from 'node:test'
import './render.mjs'
import { archive, releaseExample } from '../projectArchiveFixture.mjs'
import { readProjectArchive, readTarEntries } from '../../src/projectExport.ts'

const require = createRequire(import.meta.url)
const { releaseCatalog, checkRelease } = require('../../src/releasePackage.ts')
const { buildReleaseArchive, verifyReleaseArchive } = require('../../src/releaseArchive.ts')
const signal = new AbortController().signal
const prompt = '  暖色\n🌅  '
const edits = new Map([['song', { prompt }], ['s2', { prompt: 'Clouds' }]])
const paths = ['versions.json', 'lyrics.json', 'generations.json', 'cover-prompts.json', 'manifest.json', 'SHA256SUMS']
const hash = data => createHash('sha256').update(data).digest('hex')

async function catalog(data = releaseExample()) {
  return releaseCatalog((await readProjectArchive(archive(data), 'p1', signal)).snapshot)
}

test('release package pins generated lyric snapshots, links tracks and hashes exact UTF-8 bytes', async () => {
  const source = await catalog()
  const { file, digest } = await buildReleaseArchive(source, edits, signal)
  assert.equal(file.type, 'application/x-tar')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const entries = readTarEntries(bytes, paths)
  const read = path => Buffer.from(entries.get(path)).toString('utf8')
  const manifest = JSON.parse(read('manifest.json'))
  assert.equal(manifest.format, 'quya-release')
  assert.equal(manifest.version, 1)
  assert.equal(manifest.project_id, 'p1')
  assert.equal(manifest.project_name, 'Synthetic project')
  assert.deepEqual(manifest.tracks, [
    { song_id: 'song', title: 'Morning', version_id: 'two', version_number: 2, lyric_revision: 1, generation_job_id: 'job' },
    { song_id: 's2', title: '雲 $&', version_id: 'child', version_number: 2, lyric_revision: 1, generation_job_id: 'b' },
  ])
  assert.equal(digest, hash(entries.get('manifest.json')))
  assert.deepEqual(manifest.files, paths.slice(0, 4).map(path => ({
    path, bytes: Buffer.byteLength(read(path)), sha256: hash(entries.get(path)), records: 2,
  })))
  assert.equal(read('SHA256SUMS'), paths.slice(0, 5).map(path => hash(entries.get(path)) + '  ' + path + '\n').join(''))
  for (const path of paths.slice(0, 4)) {
    assert.deepEqual(JSON.parse(read(path)).map(row => row.version_id), ['two', 'child'])
  }
  const lyrics = JSON.parse(read('lyrics.json'))
  assert.deepEqual(lyrics[0].sections, [{ kind: 'verse', text: '  海風 🌙\n\n光  ' }, { kind: 'chorus', text: 'Echo' }])
  assert.deepEqual(JSON.parse(read('cover-prompts.json'))[0], { song_id: 'song', version_id: 'two', prompt })
  assert.deepEqual(JSON.parse(read('generations.json'))[0], {
    id: 'job', song_id: 'song', version_id: 'two', kind: 'music', status: 'succeeded', provider: 'mock',
    model: 'mock-music', provider_profile: 'balanced', attempts: 2, source_version_id: 'one', source_revision: 3,
    created_at: '2026-05-04T14:00:00Z',
  })
  assert.doesNotMatch(Buffer.from(bytes).toString('utf8'), /omit-|Later|audio_url|forbidden_words/)
  const repeat = await buildReleaseArchive(source, edits, signal)
  assert.deepEqual(new Uint8Array(await repeat.file.arrayBuffer()), bytes)
})

test('release choices are per song and cannot silently substitute a different version or omit a song', async () => {
  const docs = releaseExample()
  docs['versions.json'][1].is_release = false
  const source = await catalog(docs)
  assert.equal(checkRelease(source, edits).tracks[0].selected.info.version_id, 'three')
  for (const [versionId, code] of [['one', 'missingJob'], ['child', 'missingVersion'], ['unknown', 'missingVersion']]) {
    const invalid = new Map(edits).set('song', { versionId, prompt })
    const report = checkRelease(source, invalid)
    assert.equal(report.complete, 1)
    assert.deepEqual(report.tracks[0].issues, [code])
    await assert.rejects(buildReleaseArchive(source, invalid, signal), /Incomplete project/)
  }
  const marked = await catalog()
  const manual = new Map(edits).set('song', { versionId: 'three', prompt })
  const { manifest } = await buildReleaseArchive(marked, manual, signal)
  assert.equal(manifest.tracks[0].generation_job_id, 'latest')
  assert.equal(checkRelease(marked, edits).tracks[0].selected.info.version_id, 'two')
  const empty = releaseExample()
  for (const key of Object.keys(empty).slice(1)) empty[key] = []
  await assert.rejects(buildReleaseArchive(await catalog(empty), edits, signal), /Incomplete project/)
  docs['versions.json'][1].is_release = docs['versions.json'][2].is_release = true
  await assert.rejects(catalog(docs), /Conflicting release/)
})

test('release preflight blocks a future source revision but permits historical and current previews', async () => {
  const docs = releaseExample()
  const job = docs['generations.json'][0]
  const draft = docs['lyrics.json'].find(row => row.version_id === job.source_version_id)
  assert.equal(draft.revision, 9)
  job.source_revision = 10
  // Rebuild the whole input TAR with correct checksums. Only the revision link is impossible.
  const future = await catalog(docs)
  await assert.rejects(buildReleaseArchive(future, edits, signal), /Incomplete project/,
    'A job referencing revision 10 must not export when its source is only at revision 9')
  assert.deepEqual(checkRelease(future, edits).tracks[0].issues, ['missingMetadata'])
  const alternative = new Map(edits).set('song', { versionId: 'three', prompt })
  assert.ok(checkRelease(future, alternative).ready)
  for (const revision of [3, 9]) {
    job.source_revision = revision
    const valid = await catalog(docs)
    assert.ok(checkRelease(valid, edits).ready)
    const result = await buildReleaseArchive(valid, edits, signal)
    assert.equal(result.manifest.tracks[0].lyric_revision, 1)
  }
  docs['lyrics.json'] = docs['lyrics.json'].filter(row => row !== draft)
  assert.deepEqual(checkRelease(await catalog(docs), edits).tracks[0].issues, ['missingMetadata'])
})

test('release preflight identifies incomplete snapshots, missing jobs, invalid metadata and prompt bounds', async () => {
  for (const [issue, change] of [
    ['missingTitle', docs => { docs['songs.json'][0].title = ' ' }],
    ['missingLyrics', docs => docs['lyrics.json'].splice(1, 1)],
    ['missingLyrics', docs => { docs['lyrics.json'][1].revision = 0 }],
    ['missingLyrics', docs => { docs['lyrics.json'][1].sections = [null] }],
    ['missingLyrics', docs => { docs['lyrics.json'][1].sections[0].kind = 'invalid' }],
    ['missingLyrics', docs => { docs['lyrics.json'][1].sections[1].text = ' ' }],
    ['missingJob', docs => { docs['generations.json'][0].status = 'failed' }],
    ['missingMetadata', docs => { docs['versions.json'][1].model = null }],
    ['missingMetadata', docs => { docs['generations.json'][0].provider = '' }],
    ['missingMetadata', docs => { docs['generations.json'][0].provider_profile = 'bad' }],
    ['missingMetadata', docs => { docs['generations.json'][0].source_version_id = 'three' }],
    ['missingMetadata', docs => { docs['generations.json'][0].source_revision = 0 }],
    ['missingMetadata', docs => { docs['generations.json'][0].attempts = -1 }],
  ]) {
    const docs = releaseExample()
    change(docs)
    const source = await catalog(docs)
    assert.deepEqual(checkRelease(source, edits).tracks[0].issues, [issue])
    await assert.rejects(buildReleaseArchive(source, edits, signal), /Incomplete project/)
  }
  const source = await catalog()
  for (const [text, issues] of [
    ['  \n', ['missingPrompt']], ['x\0y', ['invalidPrompt']], ['🌙'.repeat(2001), ['invalidPrompt']], ['🌙'.repeat(2000), []],
  ]) {
    const selection = new Map(edits).set('s2', { prompt: text })
    assert.deepEqual(checkRelease(source, selection).tracks[1].issues, issues)
  }
})

test('release verification rejects corruption in every file, wrong digest, truncation and cancellation', async () => {
  const source = await catalog()
  const { file, digest } = await buildReleaseArchive(source, edits, signal)
  const bytes = new Uint8Array(await file.arrayBuffer())
  for (const data of readTarEntries(bytes, paths).values()) {
    const damaged = bytes.slice()
    damaged[data.byteOffset + 2] ^= 1
    await assert.rejects(verifyReleaseArchive(new globalThis.Blob([damaged]), digest, signal), TypeError)
  }
  await assert.rejects(verifyReleaseArchive(file, '0'.repeat(64), signal), TypeError)
  await assert.rejects(verifyReleaseArchive(file.slice(0, -1), digest, signal), TypeError)
  await assert.rejects(buildReleaseArchive(source, edits, AbortSignal.abort()), { name: 'AbortError' })
})
