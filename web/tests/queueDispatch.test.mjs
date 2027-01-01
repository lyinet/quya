// Exercise the production queue selection and ranking SQL on synthetic rows.
// SQLite cannot check PostgreSQL row locks, transactions or SQLx decoding.
// The Rust integration tests cover those paths with a disposable PostgreSQL DB.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { URL } from 'node:url'

const server = path => readFileSync(new URL('../../server/' + path, import.meta.url), 'utf8')
const generations = server('src/generations.rs')
const worker = server('src/jobs.rs').split('pub async fn run_once')[1]
const migration = server('migrations/0017_generation_queue_pause.sql')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  // Use seconds on a fixed clock in place of PostgreSQL timestamps.
  db.function('now', () => 100)
  db.function('ceil', Math.ceil)
  db.function('greatest', (a, b) => Math.max(a, b))
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('a'), ('b');
    CREATE TABLE generation_queue_state (id BOOLEAN PRIMARY KEY, version INTEGER);
    INSERT INTO generation_queue_state VALUES (TRUE, 7);
    CREATE TABLE generation_jobs (
      id TEXT PRIMARY KEY, user_id TEXT, status TEXT, queue_priority INTEGER,
      available_at REAL, created_at INTEGER, source_draft_id TEXT, source_revision INTEGER, freeze_id TEXT
    );
  `)
  db.exec(migration.replace('CREATE OR REPLACE VIEW', 'CREATE VIEW')
    .replace(/CEIL\(EXTRACT\(EPOCH FROM available_at - statement_timestamp\(\)\)\)::bigint/i, 'ceil(available_at - now())'))

  // Keep the worker WHERE, ORDER BY and LIMIT together. Omit only the row
  // lock and the payload projection, neither of which is used for selection.
  const claim = db.prepare('SELECT id ' + worker.match(/END AS prompt\s+([\s\S]+?) FOR UPDATE SKIP LOCKED/)[1])
  const rank = db.prepare('SELECT queue_position, estimated_wait_seconds FROM generation_queue_positions WHERE id = ?')
  const failures = generations.match(/const FAILED_PREVIEWS: &str = "([^"]+)"/)[1]
  const counts = db.prepare(generations.split('async fn queue_snapshot')[1].match(/"(SELECT [^"]+)"/)[1]
    .replace('{FAILED_PREVIEWS}', () => failures))
  const pause = db.prepare(generations.match(/"(INSERT INTO generation_queue_pauses [^"]+)"/)[1])
  const resume = db.prepare(generations.match(/"(DELETE FROM generation_queue_pauses [^"]+)"/)[1])
  return {
    db, next: () => claim.get()?.id, position: id => Object.values(rank.get(id)),
    snapshot: id => ({ ...counts.get({ $1: id }) }),
    pause: id => pause.run({ $1: id }).changes, resume: id => resume.run({ $1: id }).changes,
  }
}

test('queue SQL keeps account pause and retry eligibility independent of queue membership', t => {
  const { db, snapshot, pause, resume } = fixture(t)
  const empty = { paused: 0, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 7 }
  assert.deepEqual(snapshot('a'), empty)
  assert.equal(pause('a'), 1)
  assert.equal(pause('a'), 0)
  assert.deepEqual(snapshot('a'), { ...empty, paused: 1 })
  assert.deepEqual(snapshot('b'), empty)
  db.exec(`
    INSERT INTO generation_jobs VALUES
      ('failed','a','failed',1,90,1,'draft',1,'old'),
      ('legacy','a','queued',2,90,2,NULL,NULL,NULL);
  `)
  assert.deepEqual(snapshot('a'), { ...empty, paused: 1, failed_count: 1, retryable_count: 1 })
  db.exec("INSERT INTO generation_jobs VALUES ('retry','a','queued',3,90,3,'draft',1,'new')")
  assert.deepEqual(snapshot('a'), { ...empty, paused: 1, queued_count: 1, failed_count: 1 })
  assert.equal(resume('a'), 1)
  assert.equal(resume('a'), 0)
  assert.deepEqual(snapshot('a'), { ...empty, queued_count: 1, failed_count: 1 })
})

test('queue SQL skips paused claims, preserves rank and respects leases, backoff and priority on resume', t => {
  const { db, pause, resume, next, position } = fixture(t)
  pause('a')
  db.exec(`
    INSERT INTO generation_jobs VALUES
      ('running','a','running',0,150,1,'d0',1,'h0'),
      ('first','a','queued',1,90,2,'d1',1,'h1'),
      ('second','a','queued',2,90,3,'d2',1,'h2'),
      ('ready','b','queued',3,90,4,'d3',1,'h3'),
      ('later','b','queued',4,107.2,5,'d4',1,'h4');
  `)
  assert.equal(next(), 'ready')
  assert.deepEqual(position('first'), [1, null])
  assert.deepEqual(position('second'), [2, null])
  assert.deepEqual(position('ready'), [3, 2]) // Running work still counts.
  assert.deepEqual(position('later'), [4, 8])
  db.exec("UPDATE generation_jobs SET available_at=99 WHERE id='running'")
  assert.equal(next(), 'running')
  db.exec("UPDATE generation_jobs SET status='queued', queue_priority=5 WHERE id='running'")
  assert.equal(next(), 'ready')
  db.exec("UPDATE generation_jobs SET status='succeeded' WHERE id='ready'")
  assert.equal(next(), undefined)
  db.exec("UPDATE generation_jobs SET queue_priority=0 WHERE id='second'")
  assert.deepEqual(position('second'), [1, null])
  assert.equal(next(), undefined)
  resume('a')
  assert.equal(next(), 'second')
  assert.deepEqual(position('second'), [1, 1])
  db.exec("UPDATE generation_jobs SET available_at=110 WHERE id='second'")
  assert.equal(next(), 'first')
  assert.deepEqual(position('second'), [1, 10])
})
