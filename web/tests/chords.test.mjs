import assert from 'node:assert/strict'
import test from 'node:test'
import {
  duplicateSection, planStructure, transposeChord, transposeSections, validSections,
} from '../src/drafts.ts'

test('chord transposition wraps every pitch both ways and preserves chord quality', () => {
  const notes = 'C C# D D# E F F# G G# A A# B'.split(' ')
  const flat = 'C Db D Eb E F Gb G Ab A Bb B'.split(' ')
  for (const scale of [notes, flat]) {
    for (const [i, root] of scale.entries()) {
      for (const quality of ['', 'm', 'maj7', 'm7b5', '7#9', 'sus4', 'dim7', 'add9']) {
        assert.equal(transposeChord(root + quality, 1), notes[(i + 1) % 12] + quality)
        assert.equal(transposeChord(root + quality, -1), flat[(i + 11) % 12] + quality)
        assert.equal(transposeChord(root + quality, 12), root + quality)
      }
    }
  }
  assert.equal(transposeChord('F♯m7/A♯', 1), 'Gm7/B')
  assert.equal(transposeChord('B♭maj7/D', -1), 'Amaj7/Db')
  assert.equal(transposeChord('Cb/E#', 1), 'C/F#')
  assert.equal(transposeChord('B#m/Fb', -1), 'Bm/Eb')
})

test('invalid chords, malformed lists and overlong progressions cannot enter a draft', () => {
  const valid = chords => validSections([{ kind: 'verse', text: 'Fixture', chords }])
  assert.ok(valid(undefined))
  assert.ok(valid([]))
  assert.ok(valid(Array(64).fill('C#m7b5/G')))
  for (const chords of [null, 'C', {}, [1], Array(65).fill('C')]) assert.equal(valid(chords), false)
  for (const symbol of ['', 'H7', 'A##', 'Dm/', 'E/B/F', 'A/X', 'C4', 'C major', 'C\n', 'Db<script>']) {
    assert.equal(valid([symbol]), false)
    assert.throws(() => transposeChord(symbol, 1), RangeError)
  }
})

test('chords stay with the right section through templates, copying and transposition', () => {
  const chorus = { kind: 'chorus', text: 'Echo', chords: ['Bbm', 'D/F#'] }
  const verse = { kind: 'verse', text: 'Wind' }
  const copied = duplicateSection([chorus], 0)
  copied[1].chords.reverse()
  assert.deepEqual(chorus.chords, ['Bbm', 'D/F#'])
  const { sections } = planStructure([chorus, verse], 'alternating')
  assert.deepEqual(sections[1], sections[3])
  assert.notEqual(sections[1].chords, sections[3].chords)
  const next = transposeSections(sections, -1)
  assert.equal(next[0], verse)
  assert.deepEqual(next[1].chords, ['Am', 'Db/F'])
  assert.deepEqual(next[3], next[1])
  assert.deepEqual(chorus.chords, ['Bbm', 'D/F#'])
})
