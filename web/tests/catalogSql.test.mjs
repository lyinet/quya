// Execute the repository's SQL on isolated synthetic rows. PostgreSQL locking,
// migrations and SQLx decoding are covered separately in integration/catalog.rs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const source = readFileSync(new URL('../../server/src/repository.rs', import.meta.url), 'utf8')
function statement(db, prefix) {
  const start = source.indexOf('"' + prefix)
  assert.notEqual(start, -1, prefix)
  return db.prepare(source.slice(start + 1, source.indexOf('"', start + 1)))
}

test('template SQL isolates lookup, name conflicts, rename, deletion and remaining list', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.function('now', () => 10)
  db.exec(`
    CREATE TABLE project_templates(id TEXT, user_id TEXT, name TEXT, description TEXT,
      song_count INTEGER, version_count INTEGER, created_at INTEGER, updated_at INTEGER, snapshot TEXT);
    INSERT INTO project_templates(id,user_id,name,snapshot) VALUES
      ('first','a','First','{}'), ('second','a','Second','{}'), ('other','b','New','{}');
  `)
  const read = statement(db, 'SELECT * FROM project_templates WHERE')
  const taken = statement(db, 'SELECT EXISTS(SELECT 1 FROM project_templates')
  const rename = statement(db, 'UPDATE project_templates SET name')
  const remove = statement(db, 'DELETE FROM project_templates WHERE')
  const list = statement(db, 'SELECT id, user_id, name, description, song_count')
  const conflicts = (name, id) => Object.values(taken.get({ $1: 'a', $2: name, $3: id }))[0]
  const foreign = { $1: 'b', $2: 'first' }
  const owner = { $1: 'a', $2: 'first' }
  assert.equal(read.get(foreign), undefined)
  assert.equal(rename.get({ ...foreign, $3: 'Changed' }), undefined)
  assert.equal(remove.get(foreign), undefined)
  assert.equal(read.get(owner).name, 'First')
  assert.equal(conflicts('SECOND', 'first'), 1)
  assert.equal(conflicts('First', null), 1)
  assert.equal(conflicts('FIRST', 'first'), 0)
  assert.equal(conflicts('New', 'first'), 0)
  assert.equal(rename.get({ ...owner, $3: 'New' }).name, 'New')
  assert.equal(read.get(owner).snapshot, '{}')
  assert.equal(remove.get(owner).id, 'first')
  assert.equal(remove.get(owner), undefined)
  assert.equal(read.get(owner), undefined)
  assert.deepEqual(list.all({ $1: 'a', $2: 21, $3: 0 }).map(row => row.id), ['second'])
  assert.deepEqual(list.all({ $1: 'b', $2: 21, $3: 0 }).map(row => row.id), ['other'])
})

test('version comparison SQL preserves A/B order and returns no content for cross-song or inaccessible pairs', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE songs(id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE song_versions(id TEXT PRIMARY KEY, song_id TEXT, version_number INTEGER,
      created_at TEXT, cost_credits INTEGER, model TEXT, params TEXT);
    CREATE TABLE lyrics(version_id TEXT PRIMARY KEY, sections TEXT);
    INSERT INTO songs VALUES ('one','owner'), ('two','owner'), ('three','another');
    CREATE VIEW active_songs AS SELECT * FROM songs;
    INSERT INTO song_versions VALUES
      ('draft','one',1,'2027-01-01T01:00:00Z',0,NULL,'{}'),
      ('preview','one',2,'2027-01-01T02:00:00Z',5,'mock','{"tempo":100}'),
      ('other','two',1,'2027-01-02T02:00:00Z',3,'mock','{}'),
      ('foreign','three',1,'2027-01-01T03:00:00Z',3,'mock','{}');
    INSERT INTO lyrics VALUES ('preview','[{"text":"echo"}]'), ('foreign','[{"text":"other"}]');
  `)
  const statement = db.prepare(readFileSync(new URL('../../server/src/drafts/comparison.sql', import.meta.url), 'utf8'))
  const compare = (a, b, user = 'owner') => statement.all({ $1: user, $2: a, $3: b })
  const [a, b] = compare('preview', 'draft')
  assert.deepEqual({ ...a }, { id: 'preview', song_id: 'one', same_song: 1, version_number: 2,
    created_at: '2027-01-01T02:00:00Z', cost_credits: 5, model: 'mock', params: '{"tempo":100}', sections: '[{"text":"echo"}]' })
  assert.equal(b.sections, null)
  assert.equal(b.cost_credits, 0)
  assert.deepEqual(compare('draft', 'preview'), [b, a])
  assert.deepEqual(compare('preview', 'preview'), [])
  assert.deepEqual(compare('draft', 'preview', 'another'), [])
  for (const outside of ['foreign', 'absent']) {
    assert.deepEqual(compare('draft', outside), [])
    assert.deepEqual(compare(outside, 'preview'), [])
  }
  const cross = compare('preview', 'other')
  assert.equal(cross.length, 1)
  const { same_song, ...data } = cross[0]
  assert.equal(same_song, 0)
  assert.ok(Object.values(data).every(value => value === null))
})

test('version batch SQL checks the whole song, referenced drafts and mixed ownership', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const batch = readFileSync(new URL('../../server/src/version_batch.rs', import.meta.url), 'utf8')
  // The fixture expands PostgreSQL array binding into four SQLite values.
  function query(prefix) {
    const at = batch.indexOf('"' + prefix)
    assert.notEqual(at, -1, prefix)
    const sql = batch.slice(at + 1, batch.indexOf('"', at + 1))
    return db.prepare(sql.replace(' FOR NO KEY UPDATE', '').replace('= ANY($2)', 'IN ($2, $4, $5, $6)'))
  }
  db.exec(`
    CREATE TABLE songs(id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE song_versions(id TEXT PRIMARY KEY, song_id TEXT, parent_version_id TEXT REFERENCES song_versions(id), favorite INTEGER DEFAULT 0);
    CREATE TABLE lyrics(version_id TEXT, draft_id TEXT);
    CREATE TABLE generation_jobs(source_draft_id TEXT);
    INSERT INTO songs VALUES ('song','owner'), ('other','outsider');
    CREATE VIEW active_songs AS SELECT * FROM songs;
    INSERT INTO song_versions(id,song_id,parent_version_id) VALUES
      ('root','song',NULL),('child','song','root'),('draft','song',NULL),('leaf','song','root'),('foreign','other',NULL);
    INSERT INTO lyrics VALUES ('draft','source');
    INSERT INTO generation_jobs VALUES ('source');
  `)
  const lock = query('SELECT id FROM active_songs')
  const classify = query('SELECT v.id,')
  const edit = query('UPDATE song_versions SET favorite')
  const remove = query('DELETE FROM song_versions')
  const selected = { $1: 'song', $2: 'root', $4: 'draft', $5: 'leaf', $6: 'foreign' }
  assert.equal(lock.get({ $1: 'outsider', $2: 'song' }), undefined)
  assert.equal(lock.get({ $1: 'owner', $2: 'song' }).id, 'song')
  const inspect = () => classify.all(selected).map(row => Object.values(row)).sort()
  assert.deepEqual(inspect(), [['draft', 0, 1], ['leaf', 0, 0], ['root', 1, 0]])
  for (const value of [1, 0]) {
    assert.deepEqual(edit.all({ ...selected, $3: value }).map(row => row.id).sort(), ['draft', 'leaf', 'root'])
    assert.equal(db.prepare("SELECT favorite FROM song_versions WHERE id='leaf'").get().favorite, value)
    assert.equal(db.prepare("SELECT favorite FROM song_versions WHERE id='foreign'").get().favorite, 0)
  }
  db.exec("INSERT INTO song_versions VALUES ('late','song','leaf',0)")
  assert.deepEqual(inspect()[1], ['leaf', 1, 0])
  assert.equal(remove.get({ $1: 'song', $2: 'foreign' }), undefined)
  assert.equal(remove.get({ $1: 'song', $2: 'late' }).id, 'late')
  assert.deepEqual(inspect()[1], ['leaf', 0, 0])
  assert.equal(remove.get({ $1: 'song', $2: 'leaf' }).id, 'leaf')
  assert.deepEqual(inspect(), [['draft', 0, 1], ['root', 1, 0]])
})

test('milestone SQL defaults off, isolates active songs and leaves tags and releases intact', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE active_songs(id TEXT, user_id TEXT);
    CREATE TABLE song_versions(id TEXT, song_id TEXT, tags TEXT, is_release INTEGER);
    INSERT INTO active_songs VALUES ('mine','a'),('other','b');
    INSERT INTO song_versions VALUES ('first','mine','night',1), ('second','mine','demo',0),
      ('foreign','other','demo',0), ('trashed','inactive','demo',0);
  `)
  db.exec(readFileSync(new URL('../../server/migrations/0027_version_milestones.sql', import.meta.url), 'utf8'))
  const set = statement(db, 'UPDATE song_versions SET milestone')
  const mark = (id, value) => set.get({ $1: 'a', $2: id, $3: value })?.id
  for (const id of ['foreign', 'trashed', 'missing']) assert.equal(mark(id, 1), undefined)
  for (const id of ['first', 'first', 'second']) assert.equal(mark(id, 1), id)
  const pins = () => db.prepare('SELECT id FROM song_versions WHERE milestone ORDER BY id').all().map(v => v.id)
  assert.deepEqual(pins(), ['first', 'second'])
  assert.equal(mark('first', 0), 'first')
  assert.deepEqual(pins(), ['second'])
  assert.deepEqual({ ...db.prepare("SELECT tags, is_release FROM song_versions WHERE id='first'").get() },
    { tags: 'night', is_release: 1 })
})
