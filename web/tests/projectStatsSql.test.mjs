// Execute the exact aggregate on synthetic tables. SQLite timestamps are
// integers, and greatest() emulates PostgreSQL's handling of NULL arguments.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const sql = readFileSync(new URL('../../server/src/project_stats.sql', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../../server/migrations/0024_project_version_activity.sql', import.meta.url), 'utf8')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.function('greatest', { varargs: true }, (...values) => Math.max(...values.filter(v => v !== null)))
  db.exec(`
    CREATE TABLE projects(id TEXT, user_id TEXT, updated_at INTEGER);
    CREATE TABLE songs(id TEXT, user_id TEXT, project_id TEXT, updated_at INTEGER);
    CREATE TABLE song_versions(id TEXT, song_id TEXT, created_at INTEGER);
    CREATE TABLE lyrics(version_id TEXT, updated_at INTEGER);
    CREATE TABLE generation_jobs(song_id TEXT,user_id TEXT,status TEXT,freeze_id TEXT,cost_credits INTEGER,updated_at INTEGER);
    CREATE TABLE credit_ledger(user_id TEXT,freeze_id TEXT,kind TEXT,balance_delta INTEGER,frozen_delta INTEGER,created_at INTEGER);
    CREATE TABLE blind_results(song_id TEXT, user_id TEXT, played_at INTEGER);
    INSERT INTO projects VALUES ('p','a',1), ('empty','a',2), ('other','b',3);
    ALTER TABLE projects ADD COLUMN deleted_at INTEGER;
    INSERT INTO songs VALUES ('one','a','p',4), ('two','a','p',5), ('foreign','b','other',1000);
    INSERT INTO song_versions VALUES ('v1','one',6),('v2','one',7),('v3','one',8),('foreign','foreign',999);
    INSERT INTO lyrics VALUES ('v1',9), ('v2',10);
    INSERT INTO generation_jobs VALUES ('foreign','b','succeeded','other',80,999), (NULL,'a','succeeded',NULL,90,888);
    INSERT INTO credit_ledger VALUES ('b','other','settle',0,-80,999), ('a',NULL,'top_up',100,0,1000);
  `)
  const query = db.prepare(sql)
  return { db, stats: (id = 'p', user = 'a') => query.get({ $1: user, $2: id }) }
}

test('project trash hides statistics until the same project is restored', t => {
  const { db, stats } = fixture(t)
  db.exec("INSERT INTO generation_jobs VALUES ('one','a','succeeded',NULL,5,42)")
  const before = stats()
  assert.equal(before.credits_spent, 5)
  db.exec("UPDATE projects SET deleted_at=50 WHERE id='p'")
  assert.equal(stats(), undefined)
  db.exec("UPDATE projects SET deleted_at=NULL WHERE id='p'")
  assert.deepEqual(stats(), before)
})

test('project stats return zeroes for empty projects and no rows across accounts', t => {
  const { stats } = fixture(t)
  assert.deepEqual({ ...stats('empty') }, {
    project_id: 'empty', song_count: 0, version_count: 0, job_count: 0, queued: 0, running: 0,
    succeeded: 0, failed: 0, cancelled: 0, credits_spent: 0, credits_returned: 0, last_activity_at: 2,
  })
  assert.equal(stats('p', 'b'), undefined)
  assert.equal(stats('other'), undefined)
  assert.equal(stats('missing'), undefined)
  assert.equal(stats('other', 'b').credits_spent, 80)
  assert.equal(stats().last_activity_at, 10)
})

test('project stats count each job once despite multiple versions and include only actual charges', t => {
  const { db, stats } = fixture(t)
  db.exec(`
    INSERT INTO generation_jobs VALUES
      ('one','a','queued','hold',5,11), ('one','a','running','active',5,12),
      ('one','a','succeeded','paid',5,13), ('one','a','cancelled','cancel',5,14),
      ('one','a','failed','error',5,15), ('two','a','succeeded',NULL,2,16);
    INSERT INTO credit_ledger VALUES
      ('a',NULL,'freeze',-5,5,11), ('a','paid','settle',2,-5,17),
      ('a','cancel','refund',5,-5,18), ('a','error','refund',5,-5,19),
      ('b','active','refund',5,-5,999), ('a','unrelated','refund',8,-8,888);
  `)
  assert.deepEqual({ ...stats() }, {
    project_id: 'p', song_count: 2, version_count: 3, job_count: 6, queued: 1, running: 1,
    succeeded: 2, failed: 1, cancelled: 1, credits_spent: 5, credits_returned: 12, last_activity_at: 19,
  })
  db.exec("INSERT INTO blind_results VALUES ('one','a',20),('foreign','b',999)")
  assert.equal(stats().last_activity_at, 20)
  db.exec("UPDATE generation_jobs SET updated_at=21 WHERE status='running'")
  assert.equal(stats().last_activity_at, 21)
  db.exec("DELETE FROM song_versions WHERE song_id='one'")
  assert.equal(stats().credits_spent, 5)
  assert.equal(stats().job_count, 6)
})

test('project stats cancellation returns the hold without posting any consumption', t => {
  const { db, stats } = fixture(t)
  db.exec("INSERT INTO generation_jobs VALUES ('one','a','running','test',5,11)")
  assert.equal(stats().credits_spent, 0)
  assert.equal(stats().credits_returned, 0)
  db.exec(`
    UPDATE generation_jobs SET status='cancelled', updated_at=12 WHERE freeze_id='test';
    INSERT INTO credit_ledger VALUES ('a','test','refund',5,-5,12);
  `)
  assert.equal(stats().cancelled, 1)
  assert.equal(stats().credits_spent, 0)
  assert.equal(stats().credits_returned, 5)
})

test('project stats activity update targets the affected project and never moves time backwards', t => {
  const { db, stats } = fixture(t)
  let clock = 25
  db.function('statement_timestamp', () => clock)
  // Execute the UPDATE in the trigger with a synthetic OLD.song_id.
  const update = db.prepare(migration.match(/UPDATE projects AS p[^;]+/)[0].replace('OLD.song_id', '$song'))
  assert.equal(update.run({ song: 'one' }).changes, 1)
  assert.equal(stats().last_activity_at, 25)
  assert.equal(stats('empty').last_activity_at, 2)
  assert.equal(stats('other', 'b').last_activity_at, 1000)
  clock = 20
  assert.equal(update.run({ song: 'two' }).changes, 0)
  assert.equal(stats().last_activity_at, 25)
})
