import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { archive, example } from './projectArchiveFixture.mjs'
import { exportCopy, verifyProjectArchive } from '../src/projectExport.ts'
import { projectArchivePath, projectBackupPath, projectLanguage } from '../src/projects.ts'

const verify = file => verifyProjectArchive(file, 'p1', new AbortController().signal)

function projectFixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const source = readFileSync(new URL('../../server/src/project_export.rs', import.meta.url), 'utf8')
  const queries = new Map(Array.from(source.matchAll(/const (\w+): &str = "([^"]+)";/g),
    ([, name, sql]) => [name, sql]))
  db.exec(`
    CREATE TABLE projects(id TEXT, user_id TEXT, name TEXT, description TEXT, created_at INT, updated_at INT, deleted_at INT);
    INSERT INTO projects VALUES ('p1','a','Sea','',1,2,NULL), ('empty','a','Empty','',2,3,NULL), ('p2','b','Other','',3,4,NULL);
    CREATE TABLE songs(id TEXT, user_id TEXT, project_id TEXT, title TEXT, created_at INT, updated_at INT);
    INSERT INTO songs VALUES ('s1','a','p1','First',1,1), ('s2','b','p2','Second',2,2), ('s3','a','p1','Third',3,3);
    CREATE VIEW active_songs AS SELECT s.* FROM songs s JOIN projects p ON p.id=s.project_id
      AND p.user_id=s.user_id WHERE p.deleted_at IS NULL;
    CREATE TABLE song_versions(id TEXT, song_id TEXT, version_number INT, parent_version_id TEXT, generation_job_id TEXT,
      change_summary TEXT, tags TEXT, favorite INT, milestone INT, is_release INT, satisfaction INT, model TEXT,
      cost_credits INT, created_at INT, audio_url TEXT);
    INSERT INTO song_versions VALUES
      ('leaf','s1',8,'root','job','Child','[]',0,0,1,3,'mock',5,1,'excluded'),
      ('root','s1',3,NULL,NULL,'Root','["海"]',1,1,0,4,NULL,0,1,NULL),
      ('other','s2',2,NULL,NULL,'Foreign','[]',0,0,0,NULL,NULL,0,3,NULL);
    CREATE TABLE lyrics(version_id TEXT, revision INT, sections TEXT, forbidden_words TEXT, created_at INT, updated_at INT, draft_id TEXT);
    INSERT INTO lyrics VALUES ('root',2,'[{"text":"海"}]','[]',1,2,'draft'), ('other',1,'[]','[]',1,2,'foreign');
    CREATE TABLE generation_jobs(id TEXT, song_id TEXT, user_id TEXT, kind TEXT, status TEXT, attempts INT, error_code TEXT,
      cost_credits INT, source_revision INT, source_draft_id TEXT, params TEXT, result TEXT, created_at INT, updated_at INT);
    INSERT INTO generation_jobs VALUES
      ('job','s1','a','music','succeeded',1,NULL,5,2,'draft','{"provider":"mock","provider_profile":"fast"}','excluded',1,2),
      ('failed','s1','a','music','failed',3,'timeout',0,1,'foreign','{}','excluded',3,4),
      ('denied','s1','b','music','failed',3,NULL,0,1,NULL,'{}','excluded',1,2),
      ('outside','s2','b','music','queued',0,NULL,0,1,NULL,'{}','excluded',1,2);
  `)
  const read = (key, user = 'a', id = 'p1') => db.prepare(queries.get(key)).all({ $1: user, $2: id })
  return { db, queries, read }
}

test('project export uses the five scoped projections for empty, foreign, active and trashed projects', t => {
  const { db, queries, read } = projectFixture(t)
  assert.deepEqual([...queries.keys()], ['PROJECT', 'SONGS', 'VERSIONS', 'LYRICS', 'GENERATIONS'])
  for (const key of queries.keys()) {
    assert.deepEqual(read(key, 'b'), [])
    assert.deepEqual(read(key, 'a', 'p2'), [])
    assert.equal(read(key, 'a', 'empty').length, Number(key === 'PROJECT'))
    assert.doesNotMatch(JSON.stringify(read(key)), /excluded|user_id|audio_url|params|result|draft_id/)
  }
  assert.deepEqual(read('SONGS').map(row => row.id), ['s1', 's3'])
  assert.deepEqual(read('VERSIONS').map(v => [v.id, v.parent_version_id, v.milestone, v.generation_job_id]),
    [['root', null, 1, null], ['leaf', 'root', 0, 'job']])
  assert.equal(read('LYRICS')[0].sections, '[{"text":"海"}]')
  assert.deepEqual(read('GENERATIONS').map(j => [j.id, j.source_version_id, j.version_id, j.provider_profile, j.cost_credits]),
    [['job', 'root', 'leaf', 'fast', 5], ['failed', null, null, null, 0]])
  db.exec("UPDATE projects SET deleted_at=10 WHERE id='p1'")
  for (const key of queries.keys()) assert.deepEqual(read(key), [])
})

test('project export checks exact bytes, Unicode, record totals and projects larger than one page', async () => {
  assert.equal(projectArchivePath('p1'), '/api/projects/p1/export')
  const data = example()
  for (let i = 0; i < 110; ++i) data['songs.json'].push({ id: 's' + i, project_id: 'p1', title: 'Song' })
  const entries = await verify(archive(data))
  assert.deepEqual(entries.map(item => item.records), [1, 111, 2, 1, 1])
  assert.ok(entries[3].bytes > 512)
  assert.equal(projectLanguage('unknown'), 'en')
  for (const copy of Object.values(exportCopy)) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(exportCopy.en).sort())
    for (const text of Object.values(copy)) assert.ok(text.trim())
  }
})

test('project export rejects truncated, changed, duplicate, foreign and extra files', async () => {
  const file = archive()
  for (const change of [
    m => m.files.pop(), m => { m.files[0] = m.files[1] }, m => m.files[2].records++,
    m => m.files[3].bytes++, m => { m.files[4].sha256 = '0'.repeat(64) },
    m => { m.version = 2 }, m => { m.project_id = 'foreign' },
  ]) await assert.rejects(verify(archive(example(), change)), TypeError)
  for (const offset of [0, 149, 156, 512 + 8, file.size - 1]) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    bytes[offset] ^= 1
    await assert.rejects(verify(new globalThis.Blob([bytes])), TypeError)
  }
  await assert.rejects(verify(file.slice(0, -512)), TypeError)
  await assert.rejects(verify(archive({ ...example(), '../extra.json': [] })), TypeError)
  await assert.rejects(verify(archive(example('p2'))), TypeError)
})

test('project export rejects broken version and generation references even with correct digests', async () => {
  for (const change of [
    data => { data['project.json'].id = 'unknown' },
    data => { data['songs.json'][0].project_id = 'other' },
    data => { data['versions.json'][1].parent_version_id = 'missing' },
    data => { data['versions.json'][0].parent_version_id = 'two' },
    data => { data['versions.json'][1].version_number = 1 },
    data => data['versions.json'].push(data['versions.json'][0]),
    data => { data['lyrics.json'][0].version_id = 'foreign' },
    data => { data['generations.json'][0].source_version_id = 'unknown' },
    data => { data['generations.json'][0].version_id = null },
  ]) {
    const data = example()
    change(data)
    await assert.rejects(verify(archive(data)), TypeError)
  }
})

test('project backup SQL scopes all six documents and pins a checked-out revision with its attachment', t => {
  assert.equal(projectBackupPath('p/1'), '/api/projects/p%2F1/backup')
  const { db, queries, read } = projectFixture(t)
  const source = readFileSync(new URL('../../server/src/project_export/backup.rs', import.meta.url), 'utf8')
  for (const [, key, sql] of source.matchAll(/const (\w+): &str =\s*"([^"]+)";/g)) queries.set(key, sql)
  assert.equal(queries.size, 6)
  db.exec(`
    ALTER TABLE projects ADD COLUMN budget_credits INTEGER DEFAULT 0;
    ALTER TABLE lyrics ADD COLUMN head_revision INTEGER DEFAULT 1;
    ALTER TABLE lyrics ADD COLUMN melody TEXT DEFAULT '[]';
    ALTER TABLE lyrics ADD COLUMN alignment TEXT;
    CREATE TABLE draft_snapshots(draft_id TEXT, revision INTEGER, parent_revision INTEGER,
      merge_revision INTEGER, fork INTEGER, sections TEXT, melody TEXT, alignment TEXT);
    INSERT INTO draft_snapshots VALUES ('draft',1,NULL,NULL,0,'[]','[]',NULL),
      ('foreign',1,NULL,NULL,0,'excluded','[]',NULL);
    CREATE TABLE draft_generation_attachments(draft_id TEXT, revision INTEGER, version_id TEXT);
    INSERT INTO draft_generation_attachments VALUES ('draft',1,'leaf');
    UPDATE generation_jobs SET params=json_set(params,'$.source_head_revision',1) WHERE id='job';
  `)
  for (const key of queries.keys()) {
    assert.deepEqual(read(key, 'b'), [])
    assert.deepEqual(read(key, 'a', 'p2'), [])
    assert.equal(read(key, 'a', 'empty').length, Number(key === 'PROJECT'))
    assert.doesNotMatch(JSON.stringify(read(key)), /excluded|user_id|audio_url|params|result|draft_id/)
  }
  assert.equal(read('PROJECT')[0].budget_credits, '0')
  assert.equal(read('LYRICS')[0].head_revision, 1)
  assert.equal(read('HISTORY')[0].attached_version_id, 'leaf')
  assert.deepEqual(read('GENERATIONS').map(row => [row.id, row.source_revision, row.source_snapshot_revision]),
    [['job', 2, 1], ['failed', 1, null]])
  db.exec("UPDATE projects SET deleted_at=10 WHERE id='p1'")
  for (const key of queries.keys()) assert.deepEqual(read(key), [])
})
