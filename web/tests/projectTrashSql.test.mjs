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
  db.function('jsonb_typeof', value => Array.isArray(JSON.parse(value)) ? 'array' : 'object')
  db.function('jsonb_array_length', value => JSON.parse(value).length)
  db.exec(read('migrations/0032_version_discussions.sql'))
  function statement(prefix, source = trash) {
    const start = source.indexOf('"' + prefix)
    assert.notEqual(start, -1, prefix)
    return db.prepare(source.slice(start + 1, source.indexOf('"', start + 1)).replace(/ FOR UPDATE( OF j)?$/, ''))
  }
  return {
    db, readProject: statement('SELECT deleted_at FROM projects'),
    list: statement('SELECT * FROM projects_with_discussions WHERE deleted_at IS NULL AND user_id = $1\n', repository),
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

test('discussion SQL persists per version, aggregates across songs and follows trash, restore and cascade', t => {
  const { db, list, move, restore, purge, recycle } = fixture(t)
  db.exec(`
    ALTER TABLE lyrics ADD COLUMN revision INTEGER DEFAULT 1;
    ALTER TABLE generation_jobs ADD COLUMN params TEXT;
    ALTER TABLE song_versions ADD COLUMN parent_version_id TEXT;
    ALTER TABLE song_versions ADD COLUMN favorite INTEGER DEFAULT 0;
    ALTER TABLE song_versions ADD COLUMN milestone INTEGER DEFAULT 0;
    ALTER TABLE song_versions ADD COLUMN change_summary TEXT DEFAULT '';
    ALTER TABLE song_versions ADD COLUMN tags TEXT DEFAULT '[]';
    ALTER TABLE song_versions ADD COLUMN is_release INTEGER DEFAULT 0;
    ALTER TABLE song_versions ADD COLUMN satisfaction INTEGER;
    CREATE TABLE blind_scores(user_id TEXT, song_id TEXT, version_id TEXT, blind_wins INTEGER, blind_total INTEGER);
    INSERT INTO songs VALUES ('s2','a','p','Other song');
    INSERT INTO song_versions(id,song_id,version_number) VALUES ('v3','s2',1), ('other','t',1);
  `)
  const src = read('src/version_discussion.rs')
  function sql(from, prefix) {
    const i = from.indexOf('"' + prefix)
    assert.notEqual(i, -1, prefix)
    return db.prepare(from.slice(i + 1, from.indexOf('"', i + 1)).replace('FOR SHARE OF p FOR NO KEY UPDATE OF v', ''))
  }
  const canWrite = sql(src, 'SELECT v.id FROM projects')
  const view = sql(src, 'SELECT d.revision, d.threads')
  const save = sql(src, 'INSERT INTO version_discussions')
  const tree = sql(repository, 'SELECT v.id, v.version_number, v.parent_version_id, v.created_at,')
  const detail = sql(repository, 'SELECT v.*, COALESCE(d.unresolved_count, 0)')
  const projectCounts = () => list.all(page).map(item => item.unresolved_count)
  const counts = () => tree.all({ $1: 'a', $2: 's', $3: 10, $4: 0 }).map(row => row.unresolved_count)
  const args = { $1: 'a', $2: 'v2' }
  const write = (id, revision, threads) => save.run({ $1: id, $2: revision, $3: JSON.stringify(threads),
    $4: threads.filter(t => !t.resolved).length })
  const open = { resolved: false, replies: [{ body: 'synthetic' }] }
  const closed = { ...open, resolved: true }
  for (const query of [canWrite, view, detail]) {
    assert.equal(query.get({ ...args, $1: 'b' }), undefined)
    assert.equal(query.get({ ...args, $2: 'other' }), undefined)
    assert.ok(query.get(args))
  }
  assert.deepEqual(projectCounts(), [0, 0])
  assert.deepEqual(counts(), [0, 0])
  write('v1', 1, [open])
  write('v2', 1, [open, closed])
  write('v3', 1, [open, open])
  write('other', 1, [open])
  assert.deepEqual(projectCounts(), [4, 0])
  assert.deepEqual(counts(), [1, 1])
  assert.deepEqual(JSON.parse(view.get(args).threads), [open, closed])
  assert.equal(detail.get(args).unresolved_count, 1)
  assert.equal('threads' in detail.get(args), false)
  write('v2', 2, [closed, closed])
  assert.deepEqual(projectCounts(), [3, 0])
  assert.deepEqual(counts(), [1, 0])
  write('v2', 3, [open, closed])
  move.get(owner)
  assert.deepEqual(projectCounts(), [0])
  for (const query of [canWrite, view, detail]) assert.equal(query.get(args), undefined)
  restore.get({ ...owner, $3: recycle.get(page).deleted_at })
  assert.equal(view.get(args).revision, 3)
  assert.deepEqual(projectCounts(), [4, 0])
  db.exec("DELETE FROM song_versions WHERE id='v3'")
  assert.deepEqual(projectCounts(), [2, 0])
  move.get(owner)
  purge.get({ ...owner, $3: recycle.get(page).deleted_at })
  assert.deepEqual(db.prepare('SELECT version_id FROM version_discussions').all().map(r => r.version_id), ['other'])
})
