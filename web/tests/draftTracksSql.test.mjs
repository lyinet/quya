// Exercise the draft SQL with synthetic rows. PostgreSQL locking is covered by the Rust DB tests.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const read = path => readFileSync(new URL('../../server/' + path, import.meta.url), 'utf8')
const sql = read('src/drafts.rs')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.function('clock_timestamp', () => 123)
  db.exec(`
    CREATE TABLE lyrics(id INTEGER PRIMARY KEY, version_id TEXT UNIQUE, draft_id TEXT UNIQUE,
      sections TEXT, revision INTEGER DEFAULT 1, updated_at INTEGER);
    CREATE TABLE projects(id TEXT, name TEXT);
    CREATE TABLE active_songs(id TEXT, project_id TEXT, user_id TEXT, title TEXT);
    CREATE TABLE song_versions(id TEXT, song_id TEXT, version_number INTEGER, params TEXT);
    CREATE TABLE generation_jobs(id TEXT, source_draft_id TEXT, user_id TEXT, source_revision INTEGER, created_at INTEGER);
    INSERT INTO projects VALUES ('project','Fixture');
    INSERT INTO active_songs VALUES ('song','project','owner','Fixture');
    INSERT INTO song_versions VALUES ('version','song',1,'{}'),('old','song',2,'{}');
    INSERT INTO lyrics(version_id,draft_id,sections) VALUES ('old','legacy','[]');
  `)
  db.exec(read('migrations/0034_draft_melody.sql').replaceAll('::jsonb', '')
    .replaceAll('jsonb_typeof', 'json_type').replaceAll('jsonb_array_length', 'json_array_length'))
  db.exec(read('migrations/0035_draft_alignment.sql').replaceAll('jsonb_typeof', 'json_type'))
  const statement = prefix => {
    const start = sql.indexOf('"' + prefix)
    assert.notEqual(start, -1)
    return db.prepare(sql.slice(start + 1, sql.indexOf('"', start + 1)).replace('::uuid', ''))
  }
  const detail = statement('SELECT l.draft_id AS id')
  const insert = statement('INSERT INTO lyrics (version_id, draft_id')
  const update = statement('UPDATE lyrics SET sections')
  const sections = JSON.stringify([{ kind: 'verse', text: 'Fixture' }])
  return {
    readDraft: (id = 'draft', owner = 'owner') => detail.get({ $1: owner, $2: id }),
    create: (melody, alignment = null) => insert.get({
      $1: 'version', $2: 'draft', $3: sections, $4: JSON.stringify(melody), $5: alignment,
    }),
    edit: (melody, alignment = null) => update.run({
      $1: 'version', $2: sections, $3: JSON.stringify(melody), $4: alignment,
    }),
  }
}

test('draft SQL migrates legacy rows, writes a melody, reopens by owner and clears the track', t => {
  const { readDraft, create, edit } = fixture(t)
  assert.deepEqual(JSON.parse(readDraft('legacy').melody), [])
  const notes = [{ pitch: 60, start: 0, end: 4 }, { pitch: 61, start: 4, end: 8 }]
  create(notes)
  assert.equal(readDraft('draft', 'guest'), undefined)
  assert.deepEqual(JSON.parse(readDraft().melody), notes)
  assert.equal(readDraft().revision, 1)
  edit(notes.slice(1))
  assert.deepEqual(JSON.parse(readDraft().melody), notes.slice(1))
  assert.equal(readDraft().revision, 2)
  assert.throws(() => edit({}), /CHECK/)
  assert.throws(() => edit(Array(513).fill(notes[0])), /CHECK/)
  edit([])
  assert.deepEqual(JSON.parse(readDraft().melody), [])
  assert.equal(readDraft().revision, 3)
})

test('draft SQL stores the alignment alongside the melody and clears it independently', t => {
  const { readDraft, create, edit } = fixture(t)
  assert.equal(readDraft('legacy').alignment, null)
  const melody = [{ pitch: 64, start: 1, end: 2 }]
  const alignment = JSON.stringify({
    settings: { meter: '4/4', bars_per_line: 1 },
    lines: [{ section: 1, line: 1, syllables: 2, bars: [2], delta: -2, flagged: true }],
  })
  create(melody, alignment)
  assert.equal(readDraft().alignment, alignment)
  assert.throws(() => edit([], '[]'), /CHECK/)
  assert.equal(readDraft().revision, 1)
  assert.deepEqual(JSON.parse(readDraft().melody), melody)
  edit(melody, null)
  assert.equal(readDraft().alignment, null)
  assert.equal(readDraft().revision, 2)
  assert.deepEqual(JSON.parse(readDraft().melody), melody)
})
