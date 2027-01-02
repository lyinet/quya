import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { backupArchive, backupExample } from '../projectArchiveFixture.mjs'
import './render.mjs'

const require = createRequire(import.meta.url)
const { readBackup } = require('../../src/projectBackup.ts')
const { restoreBackup } = require('../../src/projectRestore.ts')
const { alignSections } = require('../../src/alignment.ts')
const signal = new AbortController().signal
const verify = file => readBackup(file, 'p1', signal)

test('backup integrity restores a checked-out draft with a merge, attachment and inert queued job in two separate namespaces', async () => {
  const docs = backupExample()
  const draft = docs['lyrics.json'][0]
  draft.alignment = alignSections(draft.sections, { meter: '4/4', bars_per_line: 1 })
  docs['history.json'][1].alignment = draft.alignment
  const file = backupArchive(docs)
  const { receipt } = await verify(file)
  assert.equal(receipt.total, 11)
  assert.equal(receipt.drafts, 1)
  assert.equal(receipt.attachments, 1)
  const first = await restoreBackup(file, receipt, signal)
  const second = await restoreBackup(file, receipt, signal)
  assert.notEqual(first.namespace, second.namespace)
  assert.notEqual(first.projectId, 'p1')
  assert.deepEqual(first.counts, [1, 1, 2, 1, 2, 4])
  const [root, output] = first.versions
  const source = first.inspect(root.id)
  const generated = first.inspect(output.id)
  assert.equal(source.lyric.head_revision, 2)
  assert.equal(source.history[3].merge_revision, 3)
  assert.deepEqual(source.history[1].alignment, draft.alignment)
  assert.deepEqual(source.lyric.melody, draft.melody)
  assert.equal(source.history[1].attached_version_id, output.id)
  assert.equal(generated.version.parent_version_id, root.id)
  assert.equal(generated.job.source_version_id, root.id)
  assert.equal(generated.job.source_revision, 6)
  assert.equal(generated.job.source_snapshot_revision, 2)
  assert.equal(generated.job.id, generated.version.generation_job_id)
  assert.equal(generated.job.version_id, output.id)
  assert.equal(second.inspect(root.id), undefined)
  source.lyric.sections[0].text = 'Local edit'
  assert.equal(first.inspect(root.id).lyric.sections[0].text, 'Synthetic tide')
  assert.equal(first.undo(), 11)
  assert.equal(first.total, 0)
  assert.equal(first.inspect(root.id), undefined)
  assert.equal(first.undo(), 0)
  assert.equal(second.total, 11)
  assert.equal(second.undo(), 11)
})

test('backup integrity rejects broken hashes, altered links and inconsistent history even with fresh checksums', async () => {
  for (const edit of [
    data => { data['versions.json'][0].parent_version_id = 'two' },
    data => { data['lyrics.json'][0].head_revision = 4 },
    data => { data['lyrics.json'][0].sections[0].text = 'Other' },
    data => { data['lyrics.json'][0].melody[0].end = 99999 },
    data => { data['lyrics.json'][0].alignment = { settings: { meter: '4/4', bars_per_line: 0 } } },
    data => { data['history.json'][3].merge_revision = 2 },
    data => { data['history.json'][3].merge_revision = 4 },
    data => { data['history.json'][0].attached_version_id = 'two' },
    data => { data['history.json'][1].attached_version_id = 'missing' },
    data => { data['history.json'][0].version_id = 'two' },
    data => { data['history.json'].push(data['history.json'][1]) },
    data => { data['generations.json'][0].source_version_id = 'two' },
    data => { data['generations.json'][0].status = 'running' },
    data => { data['generations.json'][0].source_snapshot_revision = 3 },
    data => { data['generations.json'][1].source_snapshot_revision = 4 },
  ]) {
    const data = backupExample()
    edit(data)
    await assert.rejects(verify(backupArchive(data)), { reason: 'corrupt' })
  }
  for (const edit of [
    manifest => { manifest.files[5].records = 0 },
    manifest => { manifest.files[0].sha256 = '0'.repeat(64) },
    manifest => { manifest.files[2].bytes += 1 },
  ]) await assert.rejects(verify(backupArchive(undefined, edit)), { reason: 'corrupt' })
  const original = backupArchive()
  for (const offset of [0, 518, original.size - 1536, original.size - 1]) {
    const bytes = new Uint8Array(await original.arrayBuffer())
    bytes[offset] ^= 1
    await assert.rejects(verify(new globalThis.Blob([bytes])), { reason: 'corrupt' })
  }
})

test('backup integrity blocks incompatible, replaced, aborted and foreign inputs before allocating any namespace', async t => {
  const file = backupArchive()
  const { receipt } = await verify(file)
  const allocate = t.mock.method(globalThis.crypto, 'randomUUID')
  const future = backupArchive(undefined, manifest => { manifest.version = 7 })
  const changed = backupExample()
  changed['project.json'].name = 'New name'
  for (const [candidate, reason] of [
    [future, 'incompatible'], [backupArchive(backupExample('p2')), 'wrongProject'],
    [file.slice(1), 'corrupt'], [backupArchive(changed), 'corrupt'],
  ]) await assert.rejects(restoreBackup(candidate, receipt, signal), { reason })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(restoreBackup(file, receipt, controller.signal), { name: 'AbortError' })
  assert.equal(allocate.mock.callCount(), 0)
})

test('backup integrity restores empty lists and preserves a zero budget', async () => {
  const docs = backupExample()
  for (const rows of Object.values(docs)) if (Array.isArray(rows)) rows.length = 0
  docs['project.json'].budget_credits = '0'
  const file = backupArchive(docs)
  const { receipt } = await verify(file)
  const drill = await restoreBackup(file, receipt, signal)
  assert.deepEqual(drill.counts, [1, 0, 0, 0, 0, 0])
  assert.equal(drill.undo(), 1)
})

test('backup integrity rejects a second root even when the archive and merge references are intact', async () => {
  const docs = backupExample()
  // Simulate a lost parent reference on the checked-out head before export.
  // The manifest and every digest are produced from these exact rows.
  docs['history.json'][1].parent_revision = null
  await assert.rejects(verify(backupArchive(docs)), { reason: 'corrupt' })
})

test('backup integrity accepts independent drafts with a single retained root after revision one', async () => {
  const docs = backupExample()
  docs['versions.json'].push({ id: 'legacy', song_id: 'song', version_number: 3,
    parent_version_id: null, generation_job_id: null })
  docs['lyrics.json'].push({ ...structuredClone(docs['lyrics.json'][0]),
    version_id: 'legacy', head_revision: 8, revision: 10 })
  docs['history.json'].push({ ...structuredClone(docs['history.json'][1]),
    version_id: 'legacy', revision: 8, parent_revision: null, attached_version_id: null })
  const file = backupArchive(docs)
  const { receipt } = await verify(file)
  const drill = await restoreBackup(file, receipt, signal)
  assert.equal(drill.drafts, 2)
  const legacy = drill.inspect(drill.versions[2].id)
  assert.equal(legacy.lyric.head_revision, 8)
  assert.equal(legacy.history[0].parent_revision, null)
  assert.equal(drill.undo(), 14)
})
