// Exercise the production migration and statements on synthetic rows.
// PostgreSQL's row locks are exercised separately by the server integration test.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const read = path => readFileSync(new URL('../../server/' + path, import.meta.url), 'utf8')
const attachment = read('src/generations/attachment.rs')
const queries = read('src/generations.rs')

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE draft_snapshots(draft_id TEXT, revision INTEGER, PRIMARY KEY(draft_id,revision));
    CREATE TABLE song_versions(id TEXT PRIMARY KEY, song_id TEXT, generation_job_id TEXT UNIQUE,
      version_number INTEGER, audio_url TEXT);
    CREATE TABLE active_generation_jobs(id TEXT PRIMARY KEY, user_id TEXT, song_id TEXT, source_draft_id TEXT,
      source_revision INTEGER, params TEXT, status TEXT, attempts INTEGER DEFAULT 0, cost_credits INTEGER DEFAULT 0,
      freeze_id TEXT DEFAULT 'hold', error_code TEXT, created_at INTEGER DEFAULT 1);
    CREATE TABLE generation_job_events(job_id TEXT, sequence INTEGER, status TEXT, attempts INTEGER, stage TEXT,
      PRIMARY KEY(job_id,sequence));
    CREATE TABLE generation_queue_positions(id TEXT, queue_position INTEGER, estimated_wait_seconds INTEGER);
    CREATE TABLE generation_queue_state(version INTEGER);
    INSERT INTO generation_queue_state VALUES(1);
    INSERT INTO draft_snapshots VALUES ('draft',2),('draft',8),('other',2);
    INSERT INTO active_generation_jobs(id,user_id,song_id,source_draft_id,source_revision,params,status)
      VALUES ('job','owner','song','draft',7,'{"source_head_revision":2}','queued'),
             ('replay','owner','song','draft',2,'{}','succeeded'),
             ('legacy','owner','song','draft',1,'{}','succeeded');
    INSERT INTO song_versions VALUES ('result','song','job',3,'/audio'),('second','song','replay',4,'/audio');
  `)
  db.exec(read('migrations/0038_generation_tasks.sql'))
  db.function('preview_recovery', { varargs: true }, () => null)
  function statement(source, start) {
    const index = source.indexOf(start)
    assert.notEqual(index, -1)
    const query = source.slice(index).split('"')[1]
    return db.prepare(query.replace('FOR UPDATE OF h, v', '').replace('::integer', '')
      .replace("j.params - 'sections'", "json_remove(j.params, '$.sections')"))
  }
  const lock = statement(attachment, 'const LOCK_OUTPUT:')
  const detail = statement(queries, 'const DETAIL:')
  const history = statement(queries, 'pub async fn generation_history(')
  return {
    db,
    owned: (overrides = {}) => lock.get({ $1: 'owner', $2: 'job', $3: 'draft', $4: 2, $5: 'result', ...overrides }),
    attach: statement(attachment, 'const ATTACH:'),
    detach: statement(attachment, 'const DETACH:'),
    get: (id = 'job') => detail.get({ $1: 'owner', $2: id }),
    reopen: (user = 'owner') => history.all({ $1: user, $2: 'song' }),
  }
}

test('generation task SQL restores checkpoints for the current attempt only and isolates owners', t => {
  const { db, get, reopen, owned } = setup(t)
  const advance = db.prepare("UPDATE active_generation_jobs SET status=?, attempts=? WHERE id='job'")
  const event = db.prepare("INSERT INTO generation_job_events VALUES ('job',?,'running',?,?)")
  assert.equal(get().progress_percent, 0)
  assert.equal(get('legacy').snapshot_revision, null)
  assert.equal(get().snapshot_revision, 2)
  assert.deepEqual(reopen('guest'), [])
  advance.run('running', 1)
  assert.equal(get().progress_percent, 10)
  for (const [i, stage, percent] of [[1, 'preparing', 25], [2, 'rendering', 60], [3, 'saving', 90]]) {
    event.run(i, 1, stage)
    assert.equal(get().stage, stage)
    assert.equal(reopen().find(row => row.id === 'job').progress_percent, percent)
  }
  for (const status of ['queued', 'failed', 'cancelled']) {
    advance.run(status, 1)
    assert.equal(get().stage, null)
    assert.equal(get().progress_percent, 0)
    assert.equal(owned(), undefined)
  }
  advance.run('running', 2)
  assert.equal(get().stage, null)
  event.run(4, 2, 'preparing')
  assert.equal(get().progress_percent, 25)
  advance.run('succeeded', 2)
  assert.equal(get().progress_percent, 100)
  assert.equal(get().stage, null)
})

test('generation task SQL pins one result per snapshot and undo cannot remove a competing replay', t => {
  const { db, get, owned, attach, detach, reopen } = setup(t)
  db.exec("UPDATE active_generation_jobs SET status='succeeded' WHERE id='job'")
  assert.equal(owned().id, 'result')
  for (const mismatch of [{ $1: 'guest' }, { $2: 'replay' }, { $3: 'other' }, { $4: 8 }, { $5: 'second' }]) {
    assert.equal(owned(mismatch), undefined)
  }
  const original = { $1: 'draft', $2: 2, $3: 'result' }
  const replay = { ...original, $3: 'second' }
  assert.equal(attach.run(original).changes, 1)
  assert.equal(attach.run(original).changes, 0)
  assert.equal(attach.run(replay).changes, 0)
  assert.equal(reopen().find(row => row.id === 'replay').attached_version_id, 'result')
  assert.equal(get('legacy').attached_version_id, null)
  assert.equal(detach.run(original).changes, 1)
  assert.equal(detach.run(original).changes, 0)
  assert.equal(get().version_id, 'result')
  assert.equal(attach.run(replay).changes, 1)
  assert.equal(detach.run(original).changes, 0)
  assert.equal(get().attached_version_id, 'second')
  db.exec("DELETE FROM song_versions WHERE id='second'")
  assert.equal(get().attached_version_id, null)
  assert.equal(reopen().length, 3)
})
