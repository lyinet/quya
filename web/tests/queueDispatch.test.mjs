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
const waitMigration = server('migrations/0025_generation_queue_wait.sql')
const trashMigration = server('migrations/0026_project_trash.sql')
const previewMigration = server('migrations/0028_preview_stages.sql')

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
      available_at REAL, created_at INTEGER, source_draft_id TEXT, source_revision INTEGER, freeze_id TEXT,
      song_id TEXT GENERATED ALWAYS AS (source_draft_id)
    );
    CREATE TABLE generation_job_events (job_id TEXT, sequence INTEGER, attempts INTEGER, status TEXT, updated_at REAL);
    CREATE TABLE projects (id TEXT PRIMARY KEY, user_id TEXT);
    INSERT INTO projects VALUES ('orbit','a'), ('dawn','a'), ('lake','a'), ('other','b');
    CREATE TABLE songs (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, project_id TEXT);
    INSERT INTO songs VALUES ('draft','a','Orbit','orbit'), ('d1','a','Dawn','dawn'), ('d2','a','Lake','lake'),
      ('d3','b','Other','other'), ('d0','a','Dawn','dawn'), ('d4','b','Other','other');
  `)
  db.exec(migration.replace('CREATE OR REPLACE VIEW', 'CREATE VIEW')
    .replace(/CEIL\(EXTRACT\(EPOCH FROM available_at - statement_timestamp\(\)\)\)::bigint/i, 'ceil(available_at - statement_timestamp())'))

  beforeUpgrade?.(db)
  db.exec(resumeMigration)
  for (const sql of [waitMigration, trashMigration, previewMigration]) db.exec(sql.replace('CREATE OR REPLACE VIEW', 'DROP VIEW generation_queue_positions; CREATE VIEW')
    .replaceAll('::bigint', '').replace('EXTRACT(EPOCH FROM done.updated_at - started.updated_at)', '(done.updated_at - started.updated_at)')
    .replace('EXTRACT(EPOCH FROM available_at - statement_timestamp())', '(available_at - statement_timestamp())'))

  // Keep the worker WHERE, ORDER BY and LIMIT together. Omit only the row
  // lock and the payload projection, neither of which is used for selection.
  const future = db.prepare(generations.match(/"(SELECT \$1::timestamptz [^"]+)"/)[1].replace('::timestamptz', ''))
  const expire = db.prepare(worker.match(/"(DELETE FROM generation_queue_pauses [^"]+)"/)[1])
  const bump = db.prepare(generations.match(/"(UPDATE generation_queue_state SET version=[^"]+)"/)[1])
  const claim = db.prepare('SELECT id ' + worker.match(/END AS prompt\s+([\s\S]+?) FOR UPDATE SKIP LOCKED/)[1])
  const rank = db.prepare('SELECT queue_position, estimated_wait_seconds FROM generation_queue_positions WHERE id = ?')
  const failures = generations.match(/const FAILED_PREVIEWS: &str = "([^"]+)"/)[1]
  const counts = db.prepare(generations.split('async fn queue_snapshot')[1].match(/"(SELECT [^"]+)"/)[1]
    .replace('{FAILED_PREVIEWS}', () => failures).replace('::jsonb', '')
    .replace('jsonb_agg', 'json_group_array').replace('jsonb_build_object', 'json_object'))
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
    snapshot(id) {
      const { items, ...snapshot } = counts.get({ $1: id })
      assert.equal(JSON.parse(items).length, snapshot.queued_count)
      return snapshot
    },
    items: id => JSON.parse(counts.get({ $1: id }).items),
    pause: (id, deadline = null) => changed(pause.run({ $1: id, $2: deadline })),
    resume: id => changed(resume.run({ $1: id })),
  }
}

test('project trash excludes jobs from dispatch, estimates, priority, retry and batch cancellation until restore', t => {
  const { db, next, position, snapshot, items } = fixture(t)
  db.exec(`INSERT INTO generation_jobs VALUES
    ('first','a','queued',1,90,1,'d1',1,'h1'), ('last','a','queued',2,90,2,'d2',1,'h2'),
    ('old','a','failed',0,0,0,'d1',2,'h3'), ('sample','a','succeeded',0,0,0,'d1',0,'h0');
    INSERT INTO generation_job_events (job_id, sequence, attempts, status, updated_at) VALUES ('sample',1,1,'running',2), ('sample',2,1,'succeeded',7);`)
  const cancel = db.prepare(generations.match(/"(SELECT id FROM active_generation_jobs\s+WHERE user_id=\$1 AND status='queued'[^"]+) FOR UPDATE"/)[1])
  const before = items('a')
  assert.equal(next(), 'first')
  assert.deepEqual(position('last'), [2, 6])
  assert.equal(snapshot('a').retryable_count, 1)
  db.exec("UPDATE projects SET deleted_at=105 WHERE id='dawn'")
  assert.equal(next(), 'last')
  assert.deepEqual(position('last'), [1, 1])
  assert.deepEqual(items('a').map(item => item.id), ['last'])
  assert.deepEqual(cancel.all({ $1: 'a' }).map(row => row.id), ['last'])
  assert.equal(snapshot('a').failed_count, 0)
  assert.equal(snapshot('a').retryable_count, 0)
  db.exec("UPDATE projects SET deleted_at=NULL WHERE id='dawn'")
  assert.deepEqual(items('a'), before)
  assert.equal(next(), 'first')
  assert.equal(snapshot('a').retryable_count, 1)
})

test('queue priority lists only owned previews and swaps owned slots across songs', t => {
  const { db, items, pause, resume, next } = fixture(t)
  assert.deepEqual(items('a'), [])
  db.exec(`INSERT INTO generation_jobs VALUES
    ('first','a','queued',1,90,1,'d1',1,'h1'),
    ('foreign','b','queued',2,90,2,'d3',1,'h3'),
    ('legacy','a','queued',3,90,3,NULL,NULL,NULL),
    ('last','a','queued',4,90,4,'d2',2,'h2')`)
  assert.deepEqual(items('a'), [
    { id: 'first', song_title: 'Dawn', revision: 1, queue_position: 1, estimated_wait_seconds: 1 },
    { id: 'last', song_title: 'Lake', revision: 2, queue_position: 4, estimated_wait_seconds: 4 },
  ])
  const sql = generations.split('pub async fn reorder_generation')[1].split('pub async fn replay_generation')[0]
  const [owned, , raise, lower] = Array.from(sql.matchAll(/"(SELECT id, status, queue_priority,[^"]+)"/g),
    m => db.prepare(m[1].replace(' FOR UPDATE', '').replace(/\s+FOR UPDATE$/, '').replace('::uuid', '')))
  for (const id of ['foreign', 'legacy', 'missing']) assert.equal(owned.get({ $1: 'a', $2: id }), undefined)
  function neighbor(query, id) {
    const row = owned.get({ $1: 'a', $2: id })
    return query.get({ $1: row.queue_priority, $2: row.available_at, $3: row.created_at, $4: row.id, $5: 'a' })
  }
  pause('a')
  assert.equal(items('a')[1].estimated_wait_seconds, null)
  assert.equal(neighbor(lower, 'first').id, 'last')
  assert.equal(neighbor(raise, 'first'), undefined)
  const target = neighbor(raise, 'last')
  assert.equal(target.id, 'first')
  db.function('clock_timestamp', () => 100)
  db.exec('ALTER TABLE generation_jobs ADD COLUMN updated_at REAL')
  const swap = db.prepare(sql.match(/"(UPDATE generation_jobs[^"]+)"/)[1])
  swap.run({ $1: target.queue_priority, $2: 'last' })
  swap.run({ $1: 4, $2: target.id })
  assert.equal(next(), 'foreign')
  assert.deepEqual(items('a').map(row => row.id), ['last', 'first'])
  assert.equal(items('b')[0].queue_position, 2)
  resume('a')
  assert.equal(next(), 'last')
  db.exec("UPDATE generation_jobs SET status='cancelled' WHERE id='last'")
  assert.equal(next(), 'foreign')
  assert.deepEqual(items('a').map(row => row.id), ['first'])
})

test('queue wait averages the latest 20 successful attempts, excluding holds, pauses and failures', t => {
  const { db, items, pause, position } = fixture(t)
  db.exec(`INSERT INTO generation_jobs VALUES
    ('run','b','running',0,140,0,'d3',1,'h0'),
    ('other','b','queued',1,90,1,'d3',1,'h3'),
    ('first','a','queued',2,90,2,'d1',1,'h1'),
    ('second','a','queued',3,120,3,'d2',2,'h2')`)
  assert.deepEqual(position('first'), [2, 3])
  const sample = db.prepare("INSERT INTO generation_jobs VALUES (?, 'b','succeeded',0,0,0,'d3',1,?)")
  const event = db.prepare('INSERT INTO generation_job_events (job_id, sequence, attempts, status, updated_at) VALUES (?, ?, ?, ?, ?)')
  for (let i = 0; i < 21; i++) {
    const id = 'done-' + i
    sample.run(id, id)
    event.run(id, 1, 1, 'running', -500)
    event.run(id, 2, 1, 'queued', -100)
    event.run(id, 3, 2, 'running', i ? 50 + i - (i % 2 ? 2 : 5) : -30)
    // Mix old three-state jobs with new previews whose last step is very short.
    if (i % 2) db.prepare("INSERT INTO generation_job_events VALUES (?, 4, 2, 'running', ?, 'saving')").run(id, 49.9 + i)
    event.run(id, i % 2 ? 5 : 4, 2, 'succeeded', 50 + i)
  }
  for (const [id, status, attempt, hold] of [
    ['failed', 'failed', 1, 'f'], ['cancelled', 'cancelled', 1, 'c'],
    ['legacy', 'succeeded', 1, null], ['bad', 'succeeded', 2, 'bad'],
  ]) {
    sample.run(id, hold)
    event.run(id, 1, 1, 'running', 1)
    event.run(id, 2, attempt, status, 98)
  }
  assert.deepEqual(position('first'), [2, 8]) // 1 + (one running + one ahead) * 3.5
  assert.equal(items('a')[1].estimated_wait_seconds, 20)
  pause('b')
  assert.deepEqual(position('first'), [2, 5])
  pause('a')
  assert.deepEqual(position('second'), [3, null])
})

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

test('selected jobs SQL restricts the song, account and ID list and requires real holds and full refunds', t => {
  const { db } = fixture(t)
  db.exec(`
    ALTER TABLE generation_jobs ADD COLUMN params TEXT DEFAULT '{"sections":[]}';
    CREATE TABLE credit_ledger(id TEXT, user_id TEXT, kind TEXT, held_amount INTEGER, freeze_id TEXT,
      frozen_delta INTEGER, balance_delta INTEGER);
    INSERT INTO generation_jobs (id,user_id,status,created_at,source_draft_id,source_revision,freeze_id) VALUES
      ('old','a','failed',1,'d1',1,'f1'), ('latest','a','failed',2,'d1',1,'f2'),
      ('partial','a','failed',3,'d1',2,'f3'), ('open','a','running',4,'d1',3,'f4'),
      ('out','a','queued',5,'d1',4,'f5'), ('other','a','queued',6,'d2',1,'f6'),
      ('foreign','b','queued',7,'d3',1,'f7'), ('nohold','a','queued',8,'d1',5,'f7');
    INSERT INTO credit_ledger SELECT freeze_id,user_id,'freeze',7,NULL,7,-7 FROM generation_jobs WHERE id!='nohold';
    INSERT INTO credit_ledger VALUES
      ('r1','a','refund',NULL,'f1',-7,7), ('r2','a','refund',NULL,'f2',-7,7),
      ('r3','a','refund',NULL,'f3',-7,3);
  `)
  const failures = generations.match(/const FAILED_PREVIEWS: &str = "([^"]+)"/)[1]
  const sql = server('src/generations/batch.rs').match(/"(SELECT j.id, j.status,[^"]+)"/)[1]
    .replace('{FAILED_PREVIEWS}', () => failures).replace('FOR UPDATE OF j', '')
    .replace('=ANY($3)', ' IN (SELECT value FROM json_each($3))')
    .replace("jsonb_typeof(j.params->'sections')", "json_type(j.params,'$.sections')")
  const query = db.prepare(sql)
  const args = { $1: 'a', $2: 'd1', $3: JSON.stringify(['foreign', 'old', 'latest', 'partial', 'open', 'other', 'nohold']) }
  const rows = query.all(args)
  assert.deepEqual(rows.map(row => [row.id, row.retryable, row.refunded, row.open_hold]), [
    ['latest', 1, 1, null], ['nohold', 0, 0, null], ['old', 0, 1, null],
    ['open', 0, 0, 7], ['partial', 1, 0, null],
  ])
  assert.deepEqual(query.all({ ...args, $1: 'b' }), [])
  db.exec("UPDATE projects SET deleted_at=1 WHERE id='dawn'")
  assert.deepEqual(query.all(args), [])
})

test('preview stages use the active owner and attempt, stop at cancellation and keep queue estimates intact', t => {
  const { db, position } = fixture(t)
  db.exec(`
    INSERT INTO generation_jobs VALUES ('run','a','running',0,120,0,'d1',1,'h1'), ('other','b','queued',1,90,1,'d3',1,'h3');
    ALTER TABLE generation_jobs ADD COLUMN attempts INTEGER DEFAULT 2;
    ALTER TABLE generation_jobs ADD COLUMN cost_credits INTEGER DEFAULT 0;
    INSERT INTO generation_job_events VALUES ('run',1,2,'running',90,NULL);
    ALTER TABLE generation_job_events ADD COLUMN cost_credits INTEGER DEFAULT 0;
  `)
  db.function('clock_timestamp', () => 100)
  const sql = server('src/jobs/preview.rs').match(/"(WITH locked AS MATERIALIZED [^"]+)"/)[1]
  const record = db.prepare(sql.replace('FOR NO KEY UPDATE', ''))
  const add = (stage, user = 'a', attempt = 2) =>
    record.run({ $1: 'run', $2: user, $3: attempt, $4: stage }).changes
  assert.equal(add('preparing', 'b'), 0)
  assert.equal(add('preparing', 'a', 1), 0)
  assert.throws(() => add('unknown'), /CHECK/)
  assert.equal(add('preparing'), 1)
  db.exec("UPDATE projects SET deleted_at=99 WHERE id='dawn'")
  assert.equal(add('rendering'), 0)
  db.exec("UPDATE projects SET deleted_at=NULL; UPDATE generation_jobs SET available_at=100 WHERE id='run'")
  assert.equal(add('rendering'), 0)
  db.exec("UPDATE generation_jobs SET available_at=120 WHERE id='run'")
  assert.equal(add('rendering'), 1)
  db.exec("UPDATE generation_jobs SET status='cancelled' WHERE id='run'")
  assert.equal(add('saving'), 0)
  assert.deepEqual(db.prepare('SELECT sequence, stage, cost_credits FROM generation_job_events ORDER BY sequence').all()
    .map(Object.values), [[1, null, 0], [2, 'preparing', 0], [3, 'rendering', 0]])
  assert.deepEqual(position('other'), [1, 1])
  // The same owner restriction applies when a browser replays a terminal event stream.
  const query = server('src/repository.rs').match(/"(SELECT e\.\* FROM generation_job_events [^"]+)"/)[1]
  const events = db.prepare(query)
  const read = owner => events.all({ $1: owner, $2: 'run', $3: 2 }).map(row => row.stage)
  assert.deepEqual(read('b'), [])
  assert.deepEqual(read('a'), ['preparing', 'rendering'])
  db.exec("UPDATE projects SET deleted_at=100 WHERE id='dawn'")
  assert.deepEqual(read('a'), [])
})
