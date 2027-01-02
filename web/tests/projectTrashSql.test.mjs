// Exercise the production visibility and lifecycle statements, using only
// synthetic rows. SQLite does not verify PostgreSQL row locks or triggers.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const read = file => readFileSync(new URL('../../server/' + file, import.meta.url), 'utf8')
const trash = read('src/project_trash.rs')
const repository = read('src/repository.rs')
const migration = read('migrations/0026_project_trash.sql')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = 100
  db.function('clock_timestamp', () => ++now)
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, description TEXT, created_at INT);
    CREATE TABLE songs(id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT REFERENCES projects ON DELETE CASCADE, title TEXT);
    CREATE TABLE generation_jobs(id TEXT PRIMARY KEY, user_id TEXT, song_id TEXT REFERENCES songs ON DELETE CASCADE,
      status TEXT, freeze_id TEXT, attempts INT);
    CREATE TABLE generation_job_events(job_id TEXT REFERENCES generation_jobs ON DELETE CASCADE, status TEXT);
    CREATE TABLE song_versions(id TEXT PRIMARY KEY, song_id TEXT REFERENCES songs ON DELETE CASCADE,
      version_number INT, generation_job_id TEXT REFERENCES generation_jobs, created_at INT, cost_credits INT, model TEXT, params TEXT);
    CREATE TABLE lyrics(version_id TEXT REFERENCES song_versions ON DELETE CASCADE, draft_id TEXT, sections TEXT, updated_at INT);
    CREATE TABLE blind_results(song_id TEXT REFERENCES songs ON DELETE CASCADE);
    CREATE TABLE music_genes(song_id TEXT REFERENCES songs ON DELETE CASCADE);
    INSERT INTO projects VALUES ('p','a','Dawn','Demo',12), ('q','b','Other','Demo',11), ('empty','a','Empty','',9);
    INSERT INTO songs VALUES ('s','a','p','Echo'), ('t','b','q','Other');
    INSERT INTO generation_jobs VALUES ('job','a','s','succeeded','settled',2), ('waiting','a','s','queued','held',0),
      ('other','b','t','running','other',1), ('unlinked','a',NULL,'queued',NULL,0);
    INSERT INTO generation_job_events VALUES ('job','succeeded'),('waiting','queued');
    INSERT INTO song_versions VALUES ('v1','s',1,NULL,10,0,NULL,'{}'), ('v2','s',2,'job',11,5,'mock','{}');
    INSERT INTO lyrics VALUES ('v1','draft','[]',11);
    INSERT INTO blind_results VALUES ('s');
    INSERT INTO music_genes VALUES ('s');
  `)
  db.exec(migration.split('CREATE OR REPLACE VIEW')[0])
  function statement(prefix, source = trash) {
    const start = source.indexOf('"' + prefix)
    assert.notEqual(start, -1, prefix)
    return db.prepare(source.slice(start + 1, source.indexOf('"', start + 1)).replace(/ FOR UPDATE( OF j)?$/, ''))
  }
  return {
    db, readProject: statement('SELECT deleted_at FROM projects'),
    list: statement('SELECT * FROM projects WHERE deleted_at IS NULL AND user_id = $1\n', repository),
    drafts: statement('SELECT l.draft_id AS id, p.name', read('src/drafts.rs')),
    compare: db.prepare(read('src/drafts/comparison.sql')),
    recycle: statement('SELECT id, name, description, deleted_at'),
    move: statement('UPDATE projects SET deleted_at=clock_timestamp()'),
    restore: statement('UPDATE projects SET deleted_at=NULL'),
    purge: statement('DELETE FROM projects'),
    running: statement('SELECT EXISTS(SELECT 1 FROM generation_jobs'),
    pending: statement('SELECT j.id FROM generation_jobs'),
    schedule: statement('INSERT INTO project_artifact_cleanup'),
  }
}
const owner = { $1: 'a', $2: 'p' }
const page = { $1: 'a', $2: 21, $3: 0 }

test('project trash SQL isolates accounts, restores the full tree and excludes deleted projects from normal reads', t => {
  const { db, list, drafts, compare, readProject, recycle, move, restore, purge, running } = fixture(t)
  const foreign = { $1: 'b', $2: 'p' }
  const ids = statement => statement.all(page).map(row => row.id)
  const pair = { $1: 'a', $2: 'v1', $3: 'v2' }
  const saved = compare.all(pair)
  assert.equal(saved.length, 2)
  assert.deepEqual(ids(recycle), [])
  assert.deepEqual(ids(drafts), ['draft'])
  assert.deepEqual(ids(list), ['p', 'empty'])
  assert.equal(readProject.get(foreign), undefined)
  assert.equal(move.get(foreign), undefined)
  assert.equal(Object.values(running.get(owner))[0], 0)
  assert.equal(Object.values(running.get({ $1: 'b', $2: 'q' }))[0], 1)
  assert.equal(purge.get({ ...owner, $3: 100 }), undefined)
  assert.equal(move.get(owner).id, 'p')
  assert.equal(move.get(owner), undefined)
  assert.deepEqual(ids(list), ['empty'])
  assert.deepEqual(ids(drafts), [])
  assert.deepEqual(compare.all(pair), [])
  assert.deepEqual(ids(recycle), ['p'])
  assert.deepEqual(recycle.all({ ...page, $1: 'b' }), [])
  const deleted = recycle.get(page).deleted_at
  assert.equal(deleted, 101)
  for (const change of [restore, purge]) {
    assert.equal(change.get({ ...foreign, $3: deleted }), undefined)
    assert.equal(change.get({ ...owner, $3: deleted - 1 }), undefined)
  }
  assert.equal(restore.get({ ...owner, $3: deleted }).id, 'p')
  assert.deepEqual(ids(list), ['p', 'empty'])
  assert.deepEqual(ids(drafts), ['draft'])
  assert.deepEqual(compare.all(pair), saved)
  assert.equal(db.prepare("SELECT status FROM active_generation_jobs WHERE id='waiting'").get().status, 'queued')
  move.get(owner)
  assert.equal(purge.get({ ...owner, $3: deleted }), undefined)
  assert.equal(recycle.get(page).deleted_at, 102)
})

test('project trash SQL selects only outstanding holds, schedules scoped audio cleanup and cascades irreversible purge', t => {
  const { db, move, recycle, pending, schedule, purge, restore } = fixture(t)
  move.get(owner)
  const confirmed = { ...owner, $3: recycle.get(page).deleted_at }
  const cleanup = db.prepare('SELECT job_id, attempt FROM project_artifact_cleanup')
  assert.deepEqual(pending.all(owner).map(row => row.id), ['waiting'])
  assert.deepEqual(pending.all({ ...owner, $1: 'b' }), [])
  for (const end of ['ROLLBACK', 'COMMIT']) {
    db.exec('BEGIN')
    schedule.run(owner)
    assert.equal(purge.get(confirmed).id, 'p')
    db.exec(end)
    if (end === 'ROLLBACK') {
      assert.deepEqual(cleanup.all(), [])
      assert.equal(recycle.get(page).id, 'p')
    }
  }
  assert.deepEqual(cleanup.all().map(row => ({ ...row })), [{ job_id: 'job', attempt: 2 }])
  assert.deepEqual(recycle.all(page), [])
  assert.equal(restore.get(confirmed), undefined)
  assert.equal(purge.get(confirmed), undefined)
  for (const table of ['generation_job_events', 'song_versions', 'lyrics', 'music_genes', 'blind_results']) {
    assert.deepEqual(db.prepare('SELECT * FROM ' + table).all(), [])
  }
  assert.deepEqual(db.prepare('SELECT id FROM songs').all().map(row => row.id), ['t'])
  assert.deepEqual(db.prepare('SELECT id FROM generation_jobs ORDER BY id').all().map(row => row.id), ['other', 'unlinked'])
})
