import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const source = readFileSync(new URL('../../server/src/credit_audit.rs', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../../server/migrations/0026_project_trash.sql', import.meta.url), 'utf8')
const sql = Object.fromEntries([...source.matchAll(/const (\w+): &str = "([^"]+)";/g)]
  .map(([, name, text]) => [name, text.replaceAll('::uuid', '')]))

function ledger(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE projects(id TEXT PRIMARY KEY, user_id TEXT, name TEXT, deleted_at INTEGER);
    CREATE TABLE songs(id TEXT PRIMARY KEY, project_id TEXT, user_id TEXT, title TEXT);
    CREATE TABLE generation_jobs(id TEXT PRIMARY KEY, user_id TEXT, song_id TEXT, freeze_id TEXT UNIQUE);
    CREATE TABLE credit_accounts(user_id TEXT PRIMARY KEY, balance INTEGER, frozen INTEGER);
    CREATE TABLE credit_ledger(id TEXT PRIMARY KEY, user_id TEXT, created_at INTEGER, kind TEXT,
      balance_delta INTEGER, frozen_delta INTEGER, freeze_id TEXT);
    ${migration.match(/CREATE VIEW active_songs AS[^;]+;/)[0]}
    INSERT INTO projects VALUES ('p','a','Orbit',NULL),('q','a','Harbor',NULL),('x','b','Foreign',NULL);
    INSERT INTO songs VALUES ('s','p','a','Stars'),('r','q','a','Ships'),('y','x','b','Unknown');
    INSERT INTO generation_jobs VALUES ('first','a','s','h1'),('second','a','s','h2'),('third','a','r','h3'),
      ('foreign','b','y','h4');
    INSERT INTO credit_accounts VALUES ('a',33,5), ('b',0,5);
    INSERT INTO credit_ledger VALUES
      ('t','a',1,'top_up',50,0,NULL), ('h1','a',2,'freeze',-20,20,NULL),
      ('paid','a',3,'settle',8,-20,'h1'), ('h2','a',4,'freeze',-5,5,NULL),
      ('refund','a',5,'refund',5,-5,'h2'), ('h3','a',5,'freeze',-5,5,NULL),
      ('start','b',1,'top_up',5,0,NULL), ('h4','b',7,'freeze',-5,5,NULL);
  `)
  const balances = db.prepare(sql.BALANCES)
  const projects = db.prepare(sql.PROJECTS)
  const totals = db.prepare(sql.SCOPE + ' ' + sql.TOTALS)
  const entries = db.prepare(sql.SCOPE + ' ' + sql.ENTRIES)
  return { db, read({ owner = 'a', project = null, job = null, limit = 20, offset = 0 } = {}) {
    const scope = { $1: owner, $2: project, $3: job }
    return {
      account: { ...balances.get({ $1: owner }) },
      projects: projects.all({ $1: owner }).map(row => row.id),
      totals: { ...totals.get(scope) },
      entries: entries.all({ ...scope, $4: limit, $5: offset }),
    }
  } }
}

test('audit SQL links the held and released amounts, counts partial charges and keeps the account independent', t => {
  const { read } = ledger(t)
  const all = read()
  assert.deepEqual(all.account, { balance: '33', frozen: '5', ledger_balance: '33', ledger_frozen: '5' })
  assert.deepEqual(all.totals, { entries: 6, added: '50', reserved: '30', charged: '12', returned: '13' })
  assert.deepEqual(all.projects, ['q', 'p'])
  assert.deepEqual(all.entries.map(row => row.id), ['refund', 'h3', 'h2', 'paid', 'h1', 't'])
  const scoped = read({ project: 'p' })
  assert.deepEqual(scoped.totals, { entries: 4, added: '0', reserved: '25', charged: '12', returned: '13' })
  assert.deepEqual(scoped.account, all.account)
  const paid = read({ job: 'first', project: 'p' })
  assert.deepEqual(paid.entries.map(row => [row.kind, row.hold_id, row.project_id, row.song_title, row.balance_delta, row.frozen_delta]),
    [['settle', 'h1', 'p', 'Stars', '8', '-20'], ['freeze', 'h1', 'p', 'Stars', '-20', '20']])
  const refund = read({ job: 'second' })
  assert.deepEqual(refund.totals, { entries: 2, added: '0', reserved: '5', charged: '0', returned: '5' })
  assert.deepEqual(refund.entries.map(row => row.hold_id), ['h2', 'h2'])
  assert.equal(read({ project: 'q', job: 'second' }).totals.entries, 0)
  for (const offset of [0, 2, 4, 6]) {
    const page = read({ limit: 2, offset })
    assert.deepEqual(page.totals, all.totals)
    assert.deepEqual(page.entries, all.entries.slice(offset, offset + 2))
  }
})

test('audit SQL hides foreign, trashed and purged jobs without deleting their account postings', t => {
  const { db, read } = ledger(t)
  const before = read()
  assert.equal(read({ job: 'foreign' }).entries.length, 0)
  assert.equal(read({ project: 'x' }).entries.length, 0)
  assert.equal(read({ owner: 'b', project: 'p', job: 'first' }).entries.length, 0)
  // A mismatched owner must not become a valid job association through the hold ID.
  db.exec("UPDATE generation_jobs SET user_id='b' WHERE id='third'")
  assert.equal(read().entries.find(row => row.id === 'h3').job_id, null)
  db.exec("UPDATE projects SET deleted_at=123 WHERE id='p'")
  for (const query of [{ project: 'p' }, { job: 'first' }]) assert.equal(read(query).totals.entries, 0)
  assert.deepEqual(read().projects, ['q'])
  assert.ok(read().entries.every(row => row.song_title === null && row.job_id === null))
  db.exec("DELETE FROM generation_jobs WHERE song_id='s'")
  assert.deepEqual(read().totals, before.totals)
  assert.deepEqual(read().account, before.account)
})

test('audit SQL reads empty accounts without creating them and retains unmatched legacy movements', t => {
  const { db, read } = ledger(t)
  assert.deepEqual(read({ owner: 'empty' }).account, { balance: '0', frozen: '0', ledger_balance: '0', ledger_frozen: '0' })
  assert.equal(db.prepare('SELECT count(*) AS n FROM credit_accounts').get().n, 2)
  db.exec("INSERT INTO credit_ledger VALUES ('old','a',9,'legacy',4,-1,NULL)")
  const audit = read()
  assert.equal(audit.entries[0].kind, 'other')
  assert.equal(audit.entries[0].job_id, null)
  assert.deepEqual(audit.account, { balance: '33', frozen: '5', ledger_balance: '37', ledger_frozen: '4' })
  assert.equal(audit.totals.charged, '12')
  assert.match(source, /ISOLATION LEVEL REPEATABLE READ, READ ONLY/)
})
