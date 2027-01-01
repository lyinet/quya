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

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (id UUID PRIMARY KEY);
    INSERT INTO users VALUES ('a'), ('b');
  `)
  db.exec(migration)
  const statement = prefix => {
    const sql = repository.split('"' + prefix)[1]?.split('"')[0]
    assert.ok(sql, 'Missing query ' + prefix)
    return db.prepare(prefix + sql)
  }
  const insert = statement('INSERT INTO provider_profile_copies')
  const list = statement('SELECT provider_profile, copy_number FROM provider_profile_copies')
  const check = statement('SELECT 1 FROM provider_profile_copies')
  return {
    db,
    duplicate: (user, tier) => insert.get({ $1: user, $2: tier }).copy_number,
    exists: (user, tier, number) => !!check.get({ $1: user, $2: tier, $3: number }),
    names: user => list.all({ $1: user }).map(row => profileName({
      provider_profile: row.provider_profile, provider_profile_copy: row.copy_number,
    })),
  }
}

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

test('copy storage accepts only owner, simulation tier and positive ordinal, and follows account deletion', t => {
  const { db, duplicate, names } = fixture(t)
  assert.deepEqual(db.prepare('PRAGMA table_info(provider_profile_copies)').all().map(column => column.name),
    ['user_id', 'provider_profile', 'copy_number'])
  duplicate('a', 'balanced')
  duplicate('b', 'balanced')
  const add = db.prepare('INSERT INTO provider_profile_copies VALUES (?, ?, ?)')
  for (const values of [['a', 'balanced', 1], ['a', 'fast', 0], ['a', 'live', 1], ['missing', 'fast', 1]]) {
    assert.throws(() => add.run(...values), /constraint failed/i)
  }
  db.exec("DELETE FROM users WHERE id = 'a'")
  assert.deepEqual(names('a'), [])
  assert.deepEqual(names('b'), ['Balanced (copy)'])
})
