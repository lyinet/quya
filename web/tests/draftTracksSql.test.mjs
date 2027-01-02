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
    INSERT INTO lyrics(version_id,draft_id,sections,revision) VALUES ('old','legacy','[]',6);
  `)
  db.exec(read('migrations/0034_draft_melody.sql').replaceAll('::jsonb', '')
    .replaceAll('jsonb_typeof', 'json_type').replaceAll('jsonb_array_length', 'json_array_length'))
  db.exec(read('migrations/0035_draft_alignment.sql').replaceAll('jsonb_typeof', 'json_type'))
  db.exec(read('migrations/0041_draft_section_reviews.sql')
    .replaceAll('jsonb_typeof', 'json_type').replaceAll('jsonb_array_length', 'json_array_length'))
  // SQLite cannot add a composite foreign key with ALTER TABLE. Apply both
  // clauses of 0037 at table creation and exercise the same checks and FK.
  const merge = read('migrations/0037_draft_merge.sql')
  const [, column, key] = merge.match(/ADD COLUMN ([^;]+);\s+ALTER TABLE draft_snapshots ADD ([^;]+);/)
  db.exec(read('migrations/0036_draft_history.sql')
    .replace('sections JSONB', column + ', sections JSONB')
    .replace('PRIMARY KEY (draft_id, revision)', key + ', PRIMARY KEY (draft_id, revision)'))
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
    db,
    readDraft: (id = 'draft', owner = 'owner') => detail.get({ $1: owner, $2: id }),
    create: (melody, alignment = null, content = sections) => insert.get({
      $1: 'version', $2: 'draft', $3: content, $4: JSON.stringify(melody), $5: alignment,
    }),
    edit: (melody, alignment = null, content = sections) => update.run({
      $1: 'version', $2: content, $3: JSON.stringify(melody), $4: alignment,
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

function historyFixture(t) {
  const { db, readDraft, create, edit } = fixture(t)
  const history = read('src/drafts/history.rs')
  const query = prefix => {
    const from = history.indexOf('"' + prefix)
    assert.notEqual(from, -1)
    return db.prepare(history.slice(from + 1, history.indexOf('"', from + 1)))
  }
  const lookup = query('SELECT h.draft_id')
  const list = query('SELECT h.revision')
  const record = query('INSERT INTO draft_snapshots')
  const update = query('UPDATE lyrics SET head_revision')
  const byOwner = { $1: 'owner', $2: 'draft' }
  const snapshot = n => lookup.get({ ...byOwner, $3: n })
  const save = (parent, fork = 0, right = null) =>
    record.get({ $1: 'draft', $2: parent, $3: fork, $4: right })
  const apply = (revision, target, row) => update.get({
    $1: 'draft', $2: target, $3: row.sections, $4: row.melody, $5: row.alignment, $6: revision,
  })
  return { db, readDraft, create, edit, lookup, list, byOwner, snapshot, save, apply }
}

test('section energy SQL keeps independent plans and generation settings across saves and checkouts', t => {
  const { readDraft, create, edit, snapshot, save, apply } = historyFixture(t)
  const section = { kind: 'verse', text: 'Fixture', chords: ['C'], energy_plan: { level: 1, density: 'sparse' } }
  const planned = JSON.stringify([section])
  const melody = [{ pitch: 64, start: 4, end: 8 }]
  create(melody, null, planned)
  save(null)
  assert.equal(readDraft().sections, planned)
  const applied = JSON.stringify([{ ...section, energy_plan: { level: 4, density: 'medium' },
    arrangement: { ...section.energy_plan, cue: 'space' } }])
  edit(melody, null, applied)
  save(1)
  assert.equal(readDraft().sections, applied)
  assert.equal(snapshot(1).sections, planned)
  assert.equal(snapshot(2).sections, applied)
  assert.equal(readDraft('draft', 'guest'), undefined)
  apply(2, 1, snapshot(1))
  assert.equal(readDraft().sections, planned)
  apply(3, 2, snapshot(2))
  assert.equal(readDraft().sections, applied)
  assert.deepEqual(JSON.parse(readDraft().melody), melody)
})

test('draft merge SQL records both parents, keeps both branches and rejects missing or invalid parents', t => {
  const { db, readDraft, create, list, byOwner, snapshot, save, apply } = historyFixture(t)
  const row = (text, chords) => JSON.stringify([
    { kind: 'verse', text, chords }, { kind: 'chorus', text: text + ' tail', chords },
  ])
  create([])
  save(null)
  apply(1, 2, { ...snapshot(1), sections: row('Left', ['F']) })
  save(1)
  apply(2, 3, { ...snapshot(1), sections: row('Right', ['C']) })
  save(1, 1)
  const left = snapshot(2)
  const right = snapshot(3)
  apply(3, 1, snapshot(1))
  const sections = JSON.stringify([JSON.parse(left.sections)[0], JSON.parse(right.sections)[1]])
  assert.equal(apply(3, 4, left), undefined)
  apply(4, 5, { ...right, sections })
  assert.throws(() => save(2, 1, 4), /FOREIGN KEY/)
  for (const args of [[2, 1, 2], [2, 0, 3], [2, 1, 5]]) assert.throws(() => save(...args), /CHECK/)
  save(2, 1, 3)
  assert.equal(readDraft().head_revision, 5)
  assert.equal(snapshot(5).sections, sections)
  assert.deepEqual({ ...list.all(byOwner).at(-1) }, { revision: 5, parent_revision: 2, merge_revision: 3, fork: 1 })
  assert.deepEqual(snapshot(2), left)
  assert.deepEqual(snapshot(3), right)
  db.exec("DELETE FROM lyrics WHERE draft_id='draft'")
  assert.deepEqual(list.all(byOwner), [])
})

test('draft history SQL backfills once, isolates owners, forks, checks out and keeps both paths', t => {
  const { db, readDraft, create, edit, lookup, list, byOwner, snapshot, save, apply } = historyFixture(t)
  assert.equal(readDraft('legacy').head_revision, 6)
  assert.deepEqual(list.all({ ...byOwner, $2: 'legacy' }).map(n => n.revision), [6])
  const melody = [{ pitch: 63, start: 1, end: 12 }]
  create(melody, JSON.stringify({ settings: { meter: '4/4', bars_per_line: 1 }, lines: [] }))
  save(null)
  const origin = snapshot(1)
  edit([])
  save(1)
  const second = snapshot(2)
  assert.equal(lookup.get({ ...byOwner, $1: 'other', $3: 1 }), undefined)
  assert.deepEqual(list.all({ ...byOwner, $1: 'other' }), [])
  assert.equal(apply(1, 1, origin), undefined)
  assert.equal(apply(2, 3, origin).revision, 3)
  save(1, 1)
  assert.equal(readDraft().head_revision, 3)
  assert.deepEqual({ ...snapshot(3), revision: 1 }, { ...origin })
  assert.throws(() => save(1, 1), /UNIQUE/)
  assert.equal(apply(3, 2, second).revision, 4)
  assert.equal(readDraft().head_revision, 2)
  assert.equal(readDraft().alignment, null)
  assert.equal(snapshot(4), undefined)
  edit(melody)
  save(2)
  assert.equal(readDraft().head_revision, 5)
  assert.deepEqual(list.all(byOwner).map(n => [n.revision, n.parent_revision, n.fork]),
    [[1, null, 0], [2, 1, 0], [3, 1, 1], [5, 2, 0]])
  assert.deepEqual(snapshot(1), origin)
  assert.deepEqual(snapshot(2), second)
  assert.throws(() => db.exec("UPDATE draft_snapshots SET parent_revision=6 WHERE revision=5"), /CHECK/)
  db.exec("DELETE FROM lyrics WHERE draft_id='draft'")
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM draft_snapshots').get().total, 1)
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

test('section review SQL reopens counts and detached replies without changing lyric content or revision', t => {
  const { db, create, readDraft, edit } = fixture(t)
  const verse = { kind: 'verse', text: 'Dawn' }
  const chorus = { kind: 'chorus', text: 'Echo' }
  create([], null, JSON.stringify([verse, chorus]))
  const queries = read('src/drafts/review.rs').split('"')
  const save = db.prepare(queries.find(s => s.startsWith('INSERT INTO draft_section_reviews')))
  const load = db.prepare(queries.find(s => s.startsWith('SELECT version, threads FROM draft_section_reviews')))
  const thread = { section: 2, original_section: 2, quote: chorus.text, source_revision: 1, source_kind: 'chorus',
    comment: { id: 'root', body: 'Lift this phrase' }, replies: [{ id: 'child', body: 'Try a harmony' }], resolved: false }
  const store = (version, sections, orphaned) => save.run({
    $1: 'draft', $2: version, $3: JSON.stringify([thread]), $4: JSON.stringify({ sections, orphaned }),
  })
  assert.equal(readDraft().review_counts, null)
  store(2, [0, 1], 0)
  assert.deepEqual(JSON.parse(readDraft().review_counts), { sections: [0, 1], orphaned: 0 })
  assert.equal(readDraft('draft', 'guest'), undefined)
  assert.equal(readDraft().revision, 1)
  assert.deepEqual(JSON.parse(readDraft().sections), [verse, chorus])
  db.exec('BEGIN')
  edit([], null, JSON.stringify([verse]))
  thread.section = null
  store(3, [0], 1)
  db.exec('COMMIT')
  assert.deepEqual(JSON.parse(readDraft().review_counts), { sections: [0], orphaned: 1 })
  const saved = load.get({ $1: 'draft' })
  assert.equal(saved.version, 3)
  assert.deepEqual(JSON.parse(saved.threads), [thread])
  assert.deepEqual(JSON.parse(readDraft().sections), [verse])
  db.exec("DELETE FROM lyrics WHERE draft_id='draft'")
  assert.equal(load.get({ $1: 'draft' }), undefined)
})
