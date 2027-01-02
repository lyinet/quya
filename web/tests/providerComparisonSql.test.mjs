// Exercise the migration and production statements with synthetic rows in memory.
// SQLite handles the JSON operators directly. Only PostgreSQL's row lock is omitted.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const read = file => readFileSync(new URL('../../server/' + file, import.meta.url), 'utf8')
const sql = [read('src/generations/comparison.rs'), read('src/generations.rs')].join('\n').split('"')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE active_songs(id TEXT PRIMARY KEY, project_id TEXT, user_id TEXT);
    CREATE TABLE song_versions(id TEXT PRIMARY KEY, song_id TEXT, params TEXT);
    CREATE TABLE lyrics(draft_id TEXT PRIMARY KEY, revision INTEGER, head_revision INTEGER, version_id TEXT, sections TEXT);
    INSERT INTO users VALUES ('owner'),('guest');
    INSERT INTO active_songs VALUES ('one','p1','owner'),('two','p2','guest');
    INSERT INTO song_versions VALUES ('v1','one','{}'),('v2','two','{}');
    INSERT INTO lyrics VALUES ('x',3,1,'v1','[]'),('y',2,2,'v1','[]'),('z',5,5,'v2','[]');
  `)
  db.exec(read('migrations/0040_provider_comparisons.sql'))
  function statement(prefix) {
    const query = sql.find(part => part.startsWith(prefix))
    assert.ok(query, prefix)
    return db.prepare(query.replace('FOR UPDATE OF l', ''))
  }
  const draft = statement('SELECT s.id AS song_id, s.project_id, l.revision')
  const load = statement('SELECT version, pair, wins_a')
  const upsert = statement('INSERT INTO provider_comparisons')
  const totals = statement('SELECT SUM(wins_a)')
  return {
    db,
    source: (owner, id) => draft.get({ $1: owner, $2: id }),
    read: (owner, id) => load.get({ $1: owner, $2: id }),
    save: (owner, id, version, pair, a, b, ties) => upsert.run({
      $1: owner, $2: id, $3: version, $4: JSON.stringify(pair), $5: a, $6: b, $7: ties,
    }),
    totals: owner => Object.values(totals.get({ $1: owner })),
  }
}

const pair = { revision: 3, reversed: true, first: 'tone1', second: 'tone2', vote: null }

test('provider comparison SQL isolates draft ownership, persists undo and totals only the current account', t => {
  const f = fixture(t)
  assert.equal(f.source('owner', 'x').head_revision, 1)
  assert.equal(f.source('guest', 'x'), undefined)
  assert.equal(f.source('owner', 'z'), undefined)
  f.save('owner', 'x', 1, pair, 0, 0, 0)
  assert.equal(f.read('guest', 'x'), undefined)
  f.save('guest', 'z', 2, { ...pair, revision: 5, vote: 'second' }, 1, 0, 0)
  f.save('owner', 'y', 2, { ...pair, revision: 2, vote: 'tie' }, 0, 0, 1)
  f.save('owner', 'x', 2, { ...pair, vote: 'first' }, 0, 1, 0)
  assert.deepEqual(f.totals('owner'), [0, 1, 1])
  assert.deepEqual(f.totals('guest'), [1, 0, 0])
  f.save('owner', 'x', 3, pair, 0, 0, 0)
  assert.deepEqual(JSON.parse(f.read('owner', 'x').pair), pair)
  assert.equal(f.read('owner', 'x').version, 3)
  assert.deepEqual(f.totals('owner'), [0, 0, 1])
  f.db.exec("DELETE FROM lyrics WHERE draft_id='y'")
  assert.equal(f.read('owner', 'y'), undefined)
  assert.deepEqual(f.totals('owner'), [0, 0, 0])
})

test('provider comparison SQL rejects empty or identical audio, invalid versions and negative counts', t => {
  const { save, read } = fixture(t)
  save('owner', 'x', 1, pair, 0, 0, 0)
  for (const patch of [{ first: '' }, { second: null }, { first: pair.second }]) {
    assert.throws(() => save('owner', 'x', 2, { ...pair, ...patch }, 0, 0, 0), /CHECK constraint failed/)
  }
  for (const params of [[0, 0, 0, 0], [2, -1, 0, 0], [2, 0, -1, 0], [2, 0, 0, -1]]) {
    const [version, ...counts] = params
    assert.throws(() => save('owner', 'x', version, pair, ...counts), /CHECK constraint failed/)
  }
  assert.equal(read('owner', 'x').version, 1)
})
