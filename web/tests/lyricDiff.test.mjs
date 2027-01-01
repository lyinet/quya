import assert from 'node:assert/strict'
import test from 'node:test'
import { isLyricPair, lyricDiff } from '../src/lyricDiff.ts'

test('S22 only accepts lyric pairs with two arrays of section strings', () => {
  assert.ok(isLyricPair({ a: [], b: [] }))
  assert.ok(isLyricPair({ a: ['', '  '], b: ['詞\r\nverse'] }))
  for (const value of [undefined, null, false, 'lyrics', [], {}, { a: [] }, { b: [] }]) {
    assert.equal(isLyricPair(value), false)
  }
  for (const invalid of [null, '', {}, [null], ['ok', 0], [false], [[]], [{ text: 'verse' }]]) {
    assert.equal(isLyricPair({ a: invalid, b: [] }), false)
    assert.equal(isLyricPair({ a: ['ok'], b: invalid }), false)
  }
})

test('S22 additions, deletions and edits retain ordered A/B line numbers', () => {
  assert.deepEqual(lyricDiff({ a: ['drop\nkeep', 'old\nend'], b: ['keep\nnew', 'end\nextra'] }), [
    { kind: 'removed', a: 1, text: 'drop' },
    { kind: 'unchanged', a: 2, b: 1, text: 'keep' },
    { kind: 'removed', a: 3, text: 'old' },
    { kind: 'added', b: 2, text: 'new' },
    { kind: 'unchanged', a: 4, b: 3, text: 'end' },
    { kind: 'added', b: 4, text: 'extra' },
  ])
})

test('S22 empty lyrics, equivalent line endings, blank lines and exact whitespace', () => {
  assert.deepEqual(lyricDiff({ a: [], b: [''] }), [])
  assert.deepEqual(lyricDiff({ a: [], b: ['solo'] }), [{ kind: 'added', text: 'solo', b: 1 }])
  assert.deepEqual(lyricDiff({ a: ['solo'], b: [] }), [{ kind: 'removed', text: 'solo', a: 1 }])
  const same = lyricDiff({ a: ['  hello\r\n\r世界\n'], b: ['  hello\n\n世界\n'] })
  assert.deepEqual(same.map(row => row.text), ['  hello', '', '世界', ''])
  assert.ok(same.every(row => row.kind === 'unchanged'))
  const spaced = lyricDiff({ a: ['a '], b: ['a'] })
  assert.deepEqual(spaced.map(row => row.kind), ['removed', 'added'])
})

test('S22 aligns repeated choruses and keeps both inputs intact', () => {
  const a = Object.freeze(['chorus', 'first', 'chorus', 'last', 'chorus'])
  const b = Object.freeze(['first', 'chorus', 'new', 'last', 'chorus'])
  const rows = lyricDiff({ a, b })
  assert.deepEqual(rows.filter(row => row.kind === 'unchanged').map(row => row.text),
    ['first', 'chorus', 'last', 'chorus'])
  assert.deepEqual(rows.filter(row => row.a).map(row => row.text), a)
  assert.deepEqual(rows.filter(row => row.b).map(row => row.text), b)
})
