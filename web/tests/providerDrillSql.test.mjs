// Run the account log and task projection against synthetic in-memory rows.
// Adapt PostgreSQL's JSONB length and key-existence syntax for SQLite.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const read = path => readFileSync(new URL('../../server/' + path, import.meta.url), 'utf8')
const source = read('src/generations/drill.rs')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('owner'),('guest');
    CREATE TABLE generation_tasks(id TEXT PRIMARY KEY, user_id TEXT, freeze_id TEXT, status TEXT,
      progress_percent INTEGER, params TEXT, updated_at INTEGER);
    INSERT INTO generation_tasks VALUES
      ('one','owner','hold','running',60,'{"provider":"mock"}',1),
      ('two','owner','hold2','queued',0,'{"provider":"mock"}',2),
      ('three','guest','hold3','running',25,'{"provider":"mock"}',3),
      ('four','owner','hold4','running',25,'{"provider":"mock","simulate_recovery":"failover"}',4);
  `)
  db.exec(read('migrations/0039_provider_drills.sql').replaceAll('jsonb_array_length', 'json_array_length'))
  db.function('preview_recovery', id => JSON.stringify({ provider: id === 'one' ? 'mock_b' : 'mock_a' }))
  function statement(prefix) {
    const query = source.split('"').find(part => part.startsWith(prefix))
    assert.ok(query, prefix)
    return db.prepare(query.replaceAll(/params \? '([a-z_]+)'/g, "json_type(params, '$.$1') IS NOT NULL"))
  }
  const save = statement('INSERT INTO provider_drills')
  const get = statement('SELECT revision, records')
  const standby = statement('SELECT EXISTS')
  const jobs = statement('SELECT id, status, progress_percent')
  return {
    db,
    write: (version, rows) => save.run({ $1: 'owner', $2: version + 1, $3: JSON.stringify(rows), $4: version }).changes,
    load: owner => get.get({ $1: owner }),
    active: owner => Object.values(standby.get({ $1: owner }))[0],
    tasks: () => jobs.all({ $1: 'owner' }).map(row => ({ ...row })),
  }
}

const primary = { active: 'mock_a' }
const backup = { active: 'mock_b' }

test('provider drill SQL preserves running and queued previews through switch, completion and undo', t => {
  const { db, write, active, load, tasks } = fixture(t)
  assert.equal(active('owner'), 0)
  assert.equal(write(0, [primary]), 1)
  const before = tasks()
  assert.deepEqual(before.map(item => item.id), ['two', 'one'])
  assert.equal(write(1, [backup, primary]), 1)
  assert.equal(active('owner'), 1)
  assert.equal(active('guest'), 0)
  assert.equal(load('guest'), undefined)
  assert.deepEqual(tasks(), before)
  db.exec("UPDATE generation_tasks SET status='succeeded', progress_percent=100 WHERE id='one'")
  assert.equal(write(2, [primary, backup, primary]), 1)
  assert.equal(active('owner'), 0)
  assert.deepEqual(JSON.parse(load('owner').records), [primary, backup, primary])
  assert.deepEqual(tasks()[1], { id: 'one', status: 'succeeded', progress_percent: 100, provider: 'mock_b' })
  assert.equal(db.prepare("SELECT freeze_id FROM generation_tasks WHERE id='one'").get().freeze_id, 'hold')
})

test('provider drill SQL rejects stale revisions and malformed or oversized logs', t => {
  const { write, active, load } = fixture(t)
  assert.equal(write(0, [primary]), 1)
  assert.equal(write(1, [backup, primary]), 1)
  assert.equal(write(1, [primary, primary]), 0)
  for (const rows of [[], [{}], [{ active: 'invalid' }], Array(21).fill(primary)]) {
    assert.throws(() => write(2, rows), /CHECK constraint failed/)
  }
  assert.equal(active('owner'), 1)
  assert.equal(load('owner').revision, 2)
})
