// Exercise the production queue selection and ranking SQL on synthetic rows.
// SQLite cannot check PostgreSQL row locks, transactions or SQLx decoding.
// The Rust integration tests cover those paths with a disposable PostgreSQL DB.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { URL } from 'node:url'

const server = path => {
  const candidates = [
    new URL('../../server/' + path, import.meta.url),
    new URL('../../../server/' + path, import.meta.url),
  ]
  const source = candidates.find(candidate => existsSync(candidate))
  assert.ok(source, `missing server source for ${path}`)
  return readFileSync(source, 'utf8')
}
const generations = server('src/generations.rs')
const worker = server('src/jobs.rs').split('pub async fn run_once')[1]
const migration = server('migrations/0017_generation_queue_pause.sql')
const resumeMigration = server('migrations/0018_generation_queue_resume.sql')

function fixture(t, beforeUpgrade) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  // Use seconds on a fixed clock in place of PostgreSQL timestamps.
  let now = 100
  db.function('statement_timestamp', () => now)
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
    .replace(/CEIL\(EXTRACT\(EPOCH FROM available_at - statement_timestamp\(\)\)\)::bigint/i, 'ceil(available_at - statement_timestamp())'))

  beforeUpgrade?.(db)
  db.exec(resumeMigration)

  // Keep the worker WHERE, ORDER BY and LIMIT together. Omit only the row
  // lock and the payload projection, neither of which is used for selection.
  const future = db.prepare(generations.match(/"(SELECT \$1::timestamptz [^"]+)"/)[1].replace('::timestamptz', ''))
  const expire = db.prepare(worker.match(/"(DELETE FROM generation_queue_pauses [^"]+)"/)[1])
  const bump = db.prepare(generations.match(/"(UPDATE generation_queue_state SET version=[^"]+)"/)[1])
  const claim = db.prepare('SELECT id ' + worker.match(/END AS prompt\s+([\s\S]+?) FOR UPDATE SKIP LOCKED/)[1])
  const rank = db.prepare('SELECT queue_position, estimated_wait_seconds FROM generation_queue_positions WHERE id = ?')
  const failures = generations.match(/const FAILED_PREVIEWS: &str = "([^"]+)"/)[1]
  const counts = db.prepare(generations.split('async fn queue_snapshot')[1].match(/"(SELECT [^"]+)"/)[1]
    .replace('{FAILED_PREVIEWS}', () => failures))
  const pause = db.prepare(generations.match(/"(INSERT INTO generation_queue_pauses [^"]+)"/)[1])
  const resume = db.prepare(generations.match(/"(DELETE FROM generation_queue_pauses [^"]+)"/)[1])
  function changed({ changes }) {
    if (changes) bump.get()
    return changes
  }
  return {
    db, setTime: time => { now = time },
    validDeadline: deadline => !!Object.values(future.get({ $1: deadline }))[0],
    next() {
      changed(expire.run())
      return claim.get()?.id
    },
    position: id => Object.values(rank.get(id)),
    snapshot: id => ({ ...counts.get({ $1: id }) }),
    pause: (id, deadline = null) => changed(pause.run({ $1: id, $2: deadline })),
    resume: id => changed(resume.run({ $1: id })),
  }
}

test('queue SQL keeps account pause and retry eligibility independent of queue membership', t => {
  const { db, snapshot, pause, resume } = fixture(t)
  const empty = { paused: 0, resume_at: null, queued_count: 0, failed_count: 0, retryable_count: 0, queue_version: 7 }
  assert.deepEqual(snapshot('a'), empty)
  assert.equal(pause('a'), 1)
  assert.equal(pause('a'), 0)
  empty.queue_version++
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
  empty.queue_version++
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

test('a newly queued job stays paused until the account explicitly resumes', t => {
  const { db, pause, resume, next, position, snapshot } = fixture(t)
  pause('a')
  db.exec("INSERT INTO generation_jobs VALUES ('new','a','queued',1,90,1,'draft',1,'hold')")
  assert.equal(next(), undefined)
  assert.deepEqual(position('new'), [1, null])
  assert.deepEqual(snapshot('a'), { paused: 1, resume_at: null, queued_count: 1,
    failed_count: 0, retryable_count: 0, queue_version: 8 })
  resume('a')
  assert.equal(next(), 'new')
})

test('the first worker poll at the deadline resumes dispatch and estimates together', t => {
  const { db, pause, next, snapshot, position, setTime, validDeadline } = fixture(t)
  assert.equal(validDeadline(99), false)
  assert.equal(validDeadline(100), false)
  assert.equal(validDeadline(110), true)
  db.exec(`
    INSERT INTO generation_jobs VALUES
      ('first','a','queued',1,90,1,'d1',1,'h1'),
      ('backoff','a','queued',2,130,2,'d2',1,'h2'),
      ('other','b','queued',3,90,3,'d3',1,'h3');
  `)
  assert.equal(pause('a', 110), 1)
  assert.equal(pause('a', 110), 0)
  setTime(109.99)
  assert.equal(next(), 'other')
  assert.deepEqual(position('first'), [1, null])
  assert.deepEqual(position('other'), [3, 1])
  assert.equal(snapshot('a').resume_at, 110)
  assert.equal(snapshot('a').queue_version, 8)
  setTime(110)
  assert.equal(validDeadline(110), false)
  assert.equal(next(), 'first')
  assert.deepEqual(position('first'), [1, 1])
  assert.deepEqual(position('backoff'), [2, 20])
  assert.deepEqual(position('other'), [3, 3])
  assert.equal(snapshot('a').paused, 0)
  assert.equal(snapshot('a').resume_at, null)
  assert.equal(snapshot('a').queue_version, 9)
  // This fixture selects without persisting the claim. Only the sweep bumps here.
  assert.equal(next(), 'first')
  assert.equal(snapshot('b').queue_version, 9)
})

test('manual resume, indefinite pause and replacement timers supersede old deadlines', t => {
  const { db, pause, resume, next, snapshot, setTime } = fixture(t)
  db.exec("INSERT INTO generation_jobs VALUES ('first','a','queued',1,90,1,'d1',1,'h1')")
  pause('a', 110)
  resume('a')
  assert.equal(next(), 'first')
  pause('a')
  setTime(110)
  assert.equal(next(), undefined)
  assert.equal(snapshot('a').resume_at, null)
  pause('a', 120)
  setTime(121) // New pause wins the queue lock before a worker handles the old deadline.
  pause('a', 150)
  assert.equal(next(), undefined)
  assert.equal(snapshot('a').resume_at, 150)
  pause('a')
  setTime(151)
  assert.equal(next(), undefined)
  assert.equal(snapshot('a').queue_version, 13)
  assert.equal(snapshot('a').paused, 1)
  resume('a')
  assert.equal(next(), 'first')
})

test('0018 preserves S29 pauses and worker sweeps empty accounts without a Web read', t => {
  const { next, pause, setTime, snapshot } = fixture(t, db => {
    db.exec("INSERT INTO generation_queue_pauses (user_id) VALUES ('a')")
  })
  pause('b', 101)
  setTime(102)
  assert.equal(next(), undefined)
  assert.equal(snapshot('a').paused, 1)
  assert.equal(snapshot('a').resume_at, null)
  assert.equal(snapshot('b').paused, 0)
  assert.equal(snapshot('b').queue_version, 9)
  pause('a', 103)
  pause('b', 103)
  setTime(103)
  assert.equal(next(), undefined)
  assert.equal(snapshot('a').paused, 0)
  assert.equal(snapshot('b').paused, 0)
  assert.equal(snapshot('b').queue_version, 12)
})
