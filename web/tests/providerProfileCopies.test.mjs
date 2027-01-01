// Exercise the migration and repository SQL on synthetic rows. The PostgreSQL
// integration test covers the authenticated routes and SQLx row decoding.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { URL } from 'node:url'
import { profileName } from '../src/generations.ts'

function server(path) {
  const source = ['../../server/', '../../../server/'].map(root => new URL(root + path, import.meta.url)).find(existsSync)
  assert.ok(source, 'Missing server source ' + path)
  return readFileSync(source, 'utf8')
}

const migration = server('migrations/0019_provider_profile_copies.sql')
const repository = server('src/generations/profiles.rs')

function fixture(t, beforeCounters) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (id UUID PRIMARY KEY);
    INSERT INTO users VALUES ('a'), ('b');
  `)
  db.exec(migration)
  // Simulate a pre-S37 account before the upgrade.
  db.exec("INSERT INTO users VALUES ('legacy'); INSERT INTO provider_profile_copies VALUES ('legacy', 'fast', 1)")
  db.exec(server('migrations/0020_provider_profile_names.sql'))
  beforeCounters?.(db)
  db.exec(server('migrations/0021_provider_profile_counters.sql'))
  db.exec(server('migrations/0022_provider_profile_defaults.sql'))
  const statement = prefix => {
    const sql = repository.split('"' + prefix)[1]?.split('"')[0]
    assert.ok(sql, 'Missing query ' + prefix)
    return db.prepare(prefix + sql)
  }
  const allocate = statement('INSERT INTO provider_profile_counters')
  const insert = statement('INSERT INTO provider_profile_copies')
  const remove = statement('DELETE FROM provider_profile_copies')
  const list = statement('SELECT provider_profile, copy_number, custom_name, FALSE AS is_default')
  const saveDefault = statement('INSERT INTO provider_profile_defaults')
  const defaultSnapshot = statement('SELECT d.provider_profile, d.copy_number, c.custom_name')
  const check = statement('SELECT custom_name FROM provider_profile_copies')
  const update = statement('UPDATE provider_profile_copies SET custom_name')
  return {
    db,
    setDefault: (user, tier, number = null) => saveDefault.run({ $1: user, $2: tier, $3: number }),
    defaults: user => list.all({ $1: user }).filter(row => row.is_default)
      .map(row => [row.provider_profile, row.copy_number]),
    defaultSnapshot: user => defaultSnapshot.get({ $1: user }),
    duplicate: (user, tier) => {
      const number = allocate.get({ $1: user, $2: tier }).last_number
      insert.run({ $1: user, $2: tier, $3: number })
      return number
    },
    remove: (user, tier, number) => remove.run({ $1: user, $2: tier, $3: number }).changes,
    rename: (user, tier, number, name) => update.get({ $1: user, $2: tier, $3: number, $4: name })?.custom_name,
    snapshot: (user, tier, number) => check.get({ $1: user, $2: tier, $3: number })?.custom_name,
    exists: (user, tier, number) => !!check.get({ $1: user, $2: tier, $3: number }),
    names: user => list.all({ $1: user }).filter(row => !row.is_default).map(row => profileName({
      provider_profile: row.provider_profile, provider_profile_copy: row.copy_number, provider_profile_name: row.custom_name,
    })),
  }
}

test('default profile upgrades without inferring a default and switches atomically per account', t => {
  const { db, duplicate, setDefault, defaults, defaultSnapshot, names } = fixture(t)
  assert.deepEqual(defaults('legacy'), [])
  assert.equal(defaultSnapshot('legacy'), undefined)
  assert.deepEqual(names('legacy'), ['Fast (copy)'])
  setDefault('a', 'high_quality')
  assert.deepEqual(defaults('a'), [['high_quality', null]])
  assert.deepEqual({ ...defaultSnapshot('a') }, { provider_profile: 'high_quality', copy_number: null, custom_name: null })
  for (const [tier, number] of [['live', null], ['fast', 0], ['fast', -1], ['fast', 1]]) {
    // Even though legacy owns Fast (copy), 'a' cannot reference it.
    assert.throws(() => setDefault('a', tier, number), /constraint failed/i)
    assert.deepEqual(defaults('a'), [['high_quality', null]])
  }
  duplicate('a', 'fast')
  setDefault('a', 'fast', 1)
  setDefault('a', 'fast', 1)
  assert.deepEqual(defaults('a'), [['fast', 1]])
  assert.deepEqual(names('a'), ['Fast (copy)'])
  assert.deepEqual(defaults('b'), [])
  setDefault('a', 'balanced')
  assert.deepEqual(defaults('a'), [['balanced', null]])
  db.exec("DELETE FROM users WHERE id = 'a'")
  assert.deepEqual(defaults('a'), [])
})

test('default copy follows renames, ignores unrelated deletes and clears only for the owning account', t => {
  const { duplicate, setDefault, defaults, defaultSnapshot, remove, rename } = fixture(t)
  for (const user of ['a', 'b']) {
    duplicate(user, 'fast')
    setDefault(user, 'fast', 1)
    rename(user, 'fast', 1, 'Orbit ' + user)
  }
  const frozen = defaultSnapshot('a')
  assert.equal(frozen.custom_name, 'Orbit a')
  assert.equal(defaultSnapshot('b').custom_name, 'Orbit b')
  rename('a', 'fast', 1, 'New name')
  assert.equal(defaultSnapshot('a').custom_name, 'New name')
  duplicate('a', 'balanced')
  remove('a', 'balanced', 1)
  assert.deepEqual(defaults('a'), [['fast', 1]])
  assert.equal(remove('a', 'fast', 1), 1)
  assert.deepEqual(defaults('a'), [])
  assert.equal(defaultSnapshot('a'), undefined)
  assert.equal(duplicate('a', 'fast'), 2)
  assert.deepEqual(defaults('a'), [])
  assert.deepEqual(defaults('b'), [['fast', 1]])
  assert.equal(frozen.custom_name, 'Orbit a')
})

test('profile copies allocate unique suffixes per owner and tier and check the full source identity', t => {
  const { duplicate, exists, names } = fixture(t)
  assert.equal(duplicate('a', 'fast'), 1)
  assert.equal(exists('a', 'fast', 1), true)
  assert.equal(exists('b', 'fast', 1), false)
  assert.equal(exists('a', 'balanced', 1), false)
  assert.equal(exists('a', 'fast', 2), false)
  assert.equal(duplicate('a', 'fast'), 2)
  assert.equal(duplicate('a', 'high_quality'), 1)
  assert.equal(duplicate('a', 'balanced'), 1)
  assert.equal(duplicate('b', 'fast'), 1)
  assert.deepEqual(names('a'), ['Balanced (copy)', 'Fast (copy)', 'Fast (copy 2)', 'High quality (copy)'])
  assert.deepEqual(names('b'), ['Fast (copy)'])
})

test('copy storage accepts only owner, simulation tier, positive ordinal and optional name, and follows account deletion', t => {
  const { db, duplicate, names } = fixture(t)
  assert.deepEqual(db.prepare('PRAGMA table_info(provider_profile_copies)').all().map(column => column.name),
    ['user_id', 'provider_profile', 'copy_number', 'custom_name'])
  duplicate('a', 'balanced')
  duplicate('b', 'balanced')
  const add = db.prepare('INSERT INTO provider_profile_copies (user_id, provider_profile, copy_number) VALUES (?, ?, ?)')
  for (const values of [['a', 'balanced', 1], ['a', 'fast', 0], ['a', 'live', 1], ['missing', 'fast', 1]]) {
    assert.throws(() => add.run(...values), /constraint failed/i)
  }
  db.exec("DELETE FROM users WHERE id = 'a'")
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM provider_profile_counters WHERE user_id = 'a'").get().n, 0)
  assert.deepEqual(names('a'), [])
  assert.deepEqual(names('b'), ['Balanced (copy)'])
})

test('delete matches owner, tier and number, frees the label and never reuses a stale reference', t => {
  const { duplicate, exists, names, rename, remove, snapshot } = fixture(t)
  duplicate('a', 'fast')
  duplicate('a', 'balanced')
  duplicate('b', 'fast')
  assert.equal(duplicate('a', 'fast'), 2)
  rename('a', 'fast', 2, 'Dawn')
  const frozen = snapshot('a', 'fast', 2)
  assert.equal(remove('b', 'fast', 2), 0)
  assert.equal(remove('a', 'balanced', 2), 0)
  assert.equal(remove('a', 'fast', 3), 0)
  assert.equal(remove('a', 'fast', 2), 1)
  assert.deepEqual(names('a'), ['Balanced (copy)', 'Fast (copy)'])
  assert.equal(exists('a', 'fast', 2), false)
  assert.equal(rename('a', 'fast', 2, 'Late'), undefined)
  assert.equal(rename('a', 'balanced', 1, 'Dawn'), 'Dawn')
  assert.equal(duplicate('a', 'fast'), 3)
  assert.equal(remove('a', 'fast', 2), 0)
  assert.equal(remove('a', 'fast', 1), 1)
  assert.deepEqual(names('a'), ['Dawn', 'Fast (copy 3)'])
  assert.deepEqual(names('b'), ['Fast (copy)'])
  assert.equal(frozen, 'Dawn')
})

test('delete the last pre-migration copy and keep its number reserved for the same account and tier', t => {
  const { duplicate, names, remove } = fixture(t)
  assert.equal(remove('legacy', 'fast', 1), 1)
  assert.deepEqual(names('legacy'), [])
  assert.equal(duplicate('legacy', 'fast'), 2)
  assert.equal(duplicate('legacy', 'balanced'), 1)
  assert.equal(duplicate('a', 'fast'), 1)
  assert.equal(remove('legacy', 'fast', 1), 0)
  assert.deepEqual(names('legacy'), ['Balanced (copy)', 'Fast (copy 2)'])
})

test('counter migration keeps the highest number per account and tier even with gaps and renamed copies', t => {
  const { duplicate, names, remove } = fixture(t, db => db.exec(`
    INSERT INTO provider_profile_copies (user_id, provider_profile, copy_number, custom_name) VALUES
      ('a', 'fast', 2, NULL), ('a', 'fast', 7, 'Orbit'),
      ('a', 'balanced', 3, NULL), ('b', 'fast', 4, 'Orbit');
  `))
  assert.deepEqual(names('a'), ['Balanced (copy 3)', 'Fast (copy 2)', 'Orbit'])
  assert.deepEqual(names('b'), ['Orbit'])
  assert.equal(remove('a', 'fast', 7), 1)
  assert.equal(duplicate('a', 'fast'), 8)
  assert.equal(duplicate('a', 'balanced'), 4)
  assert.equal(duplicate('b', 'fast'), 5)
  assert.equal(duplicate('b', 'balanced'), 1)
  assert.equal(remove('a', 'fast', 7), 0)
  assert.deepEqual(names('a'), ['Balanced (copy 3)', 'Balanced (copy 4)', 'Fast (copy 2)', 'Fast (copy 8)'])
  assert.deepEqual(names('b'), ['Balanced (copy)', 'Orbit', 'Fast (copy 5)'])
})

test('upgrade preserves numbered names and updates only the exact account, tier and copy', t => {
  const { duplicate, names, rename, snapshot } = fixture(t)
  assert.deepEqual(names('legacy'), ['Fast (copy)'])
  const original = snapshot('legacy', 'fast', 1)
  assert.equal(original, null)
  assert.equal(rename('b', 'fast', 1, 'Private'), undefined)
  assert.equal(rename('legacy', 'balanced', 1, 'Private'), undefined)
  assert.equal(rename('legacy', 'fast', 2, 'Private'), undefined)
  assert.equal(rename('legacy', 'fast', 1, 'Private'), 'Private')
  assert.equal(duplicate('legacy', 'fast'), 2)
  assert.deepEqual(names('legacy'), ['Private', 'Fast (copy 2)'])
  assert.equal(snapshot('legacy', 'fast', 2), null)
  assert.equal(snapshot('b', 'fast', 1), undefined)
  const submitted = snapshot('legacy', 'fast', 1)
  rename('legacy', 'fast', 1, 'Later')
  assert.equal(submitted, 'Private')
  assert.equal(snapshot('legacy', 'fast', 1), 'Later')
})

test('the unique index spans tiers within one account and permits the same name in another', t => {
  const { duplicate, names, rename } = fixture(t)
  duplicate('a', 'fast')
  duplicate('b', 'fast')
  duplicate('a', 'balanced')
  for (const account of ['a', 'b']) assert.equal(rename(account, 'fast', 1, '夜曲'), '夜曲')
  assert.equal(rename('a', 'fast', 1, '夜曲'), '夜曲')
  assert.throws(() => rename('a', 'balanced', 1, '夜曲'), /unique constraint/i)
  assert.deepEqual(names('a'), ['Balanced (copy)', '夜曲'])
  assert.deepEqual(names('b'), ['夜曲'])
  rename('a', 'balanced', 1, 'Orbit')
  rename('a', 'fast', 1, 'orbit')
  assert.deepEqual(names('a'), ['Orbit', 'orbit'])
  for (const invalid of ['', '🎧'.repeat(41)]) {
    assert.throws(() => rename('a', 'fast', 1, invalid), /check constraint/i)
  }
  assert.equal(rename('a', 'fast', 1, '🎧'.repeat(40)), '🎧'.repeat(40))
})
