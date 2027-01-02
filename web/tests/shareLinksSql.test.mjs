// Run the repository's visibility, issuance and revocation SQL on synthetic rows.
// SQLite has no PostgreSQL FOR SHARE locks or interval type.
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const read = file => readFileSync(new URL('../../server/' + file, import.meta.url), 'utf8')
const repo = read('src/shares.rs')
const hash = label => createHash('sha256').update(label).digest()

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = 100
  let id = 0
  db.function('clock_timestamp', () => now)
  db.function('gen_random_uuid', () => String(++id))
  db.function('octet_length', bytes => bytes.length)
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, deleted_at INT);
    CREATE TABLE songs(id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT REFERENCES projects, title TEXT);
    CREATE TABLE song_versions(id TEXT PRIMARY KEY, song_id TEXT REFERENCES songs, version_number INT,
      is_release INT, params TEXT, cost_credits INT);
    CREATE TABLE lyrics(version_id TEXT REFERENCES song_versions ON DELETE CASCADE, revision INT, sections TEXT);
    INSERT INTO projects VALUES ('p','owner','Fixture',NULL),('other','guest','Other',NULL);
    INSERT INTO songs VALUES ('s','owner','p','Song'),('t','guest','other','Hidden');
    INSERT INTO song_versions VALUES ('v1','s',1,0,'private',3),('v2','s',2,1,'private',5),('v3','t',1,0,'hidden',7);
    INSERT INTO lyrics VALUES ('v1',7,'[]');
  `)
  db.exec(read('migrations/0033_share_links.sql').replace(/DEFAULT (\w+\(\))/g, 'DEFAULT ($1)'))
  function statement(prefix, source = repo) {
    const start = source.indexOf('"' + prefix)
    assert.notEqual(start, -1)
    return db.prepare(source.slice(start + 1, source.indexOf('"', start + 1))
      .replace('make_interval(secs => $4)', '$4'))
  }
  const target = db.prepare(read('src/shares/target.sql').replace('FOR SHARE OF p', ''))
  const insert = statement('INSERT INTO share_links')
  const create = (user, project, version, label) => {
    const row = target.get({ $1: user, $2: project, $3: version })
    if (row) return insert.get({ $1: row.id, $2: version, $3: hash(label), $4: 60 })
  }
  const select = db.prepare(read('src/shares/read.sql'))
  const head = statement('SELECT 1 FROM share_links')
  return {
    db, create, see: label => select.all({ $1: hash(label) }),
    check: label => !!head.get({ $1: hash(label) }),
    list: statement('SELECT id, created_at, expires_at FROM share_links'),
    revoke: statement('DELETE FROM share_links WHERE id'),
    trash: statement('DELETE FROM share_links WHERE project_id', read('src/project_trash.rs')),
    at: time => { now = time },
  }
}

test('share issuance checks both scopes and stores a digest with no cleartext column', t => {
  const { db, create, see, list } = fixture(t)
  assert.equal(create('guest', 'p', null, 'foreign'), undefined)
  assert.equal(create('guest', null, 'v1', 'foreign'), undefined)
  create('owner', 'p', null, 'project')
  create('owner', null, 'v1', 'version')
  assert.deepEqual(db.prepare('PRAGMA table_info(share_links)').all().map(c => c.name),
    ['id', 'project_id', 'version_id', 'token_hash', 'created_at', 'expires_at'])
  const stored = db.prepare('SELECT token_hash FROM share_links WHERE version_id IS NULL').get()
  assert.ok(hash('project').equals(stored.token_hash))
  assert.match(repo, /\.bind\(token_hash\(&token\)\?\)/)
  assert.deepEqual(see('project').map(v => v.version_number), [2, 1])
  assert.deepEqual(see('version').map(v => v.version_number), [1])
  assert.equal(see('version')[0].revision, 7)
  assert.deepEqual(see('unknown'), [])
  for (const version of [null, 'v1']) {
    const items = list.all({ $1: 'p', $2: version })
    assert.equal(items.length, 1)
    assert.deepEqual(Object.keys(items[0]), ['id', 'created_at', 'expires_at'])
  }
})

test('only owner can revoke and both public methods fail exactly at expiry', t => {
  const { create, revoke, at, check, see, list } = fixture(t)
  const { id } = create('owner', 'p', null, 'short')
  create('owner', null, 'v1', 'lasting')
  assert.equal(revoke.get({ $1: id, $2: 'guest' }), undefined)
  assert.ok(check('short'))
  assert.equal(revoke.get({ $1: id, $2: 'owner' }).id, id)
  assert.equal(check('short'), false)
  assert.deepEqual(see('short'), [])
  at(159)
  assert.ok(check('lasting'))
  assert.equal(see('lasting').length, 1)
  at(160)
  assert.equal(check('lasting'), false)
  assert.deepEqual(see('lasting'), [])
  assert.deepEqual(list.all({ $1: 'p', $2: 'v1' }), [])
})

test('a deleted version never widens to a project and restored projects keep old links revoked', t => {
  const { db, create, trash, check, see } = fixture(t)
  create('owner', 'p', null, 'all')
  create('owner', null, 'v1', 'single')
  db.exec("DELETE FROM song_versions WHERE id='v1'")
  assert.deepEqual(see('single'), [])
  assert.equal(check('single'), false)
  assert.equal(see('all').length, 1)
  db.exec("UPDATE projects SET deleted_at=110 WHERE id='p'")
  assert.equal(create('owner', 'p', null, 'trashed'), undefined)
  assert.deepEqual(see('all'), [])
  assert.equal(check('all'), false)
  trash.run({ $1: 'p' })
  db.exec("UPDATE projects SET deleted_at=NULL WHERE id='p'")
  assert.equal(check('all'), false)
})
