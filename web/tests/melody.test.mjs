import assert from 'node:assert/strict'
import test from 'node:test'
import {
  dragNote, insertNote, pitchName, quantizeMelody, sameMelody, transposeMelody, validMelody,
} from '../src/melody.ts'

const a = { pitch: 0, start: 0, end: 1 }
const b = { pitch: 127, start: 1, end: 4096 }

test('melody has integer MIDI pitches, ordered disjoint half-open times and a size limit', () => {
  assert.ok(validMelody([a, b]))
  assert.deepEqual(insertNote([b], a), [a, b])
  assert.equal(insertNote([a], b, 0)[0], b)
  for (const bad of [null, {}, [null], [b, a], [a, a], [{ ...a, end: 2 }, b],
    ...[{ pitch: -1 }, { pitch: 128 }, { pitch: 0.5 }, { start: -1 }, { start: 1 }, { start: 0.2 },
      { end: 0 }, { end: 4097 }, { end: 1.1 }].map(patch => [{ ...a, ...patch }])]) {
    assert.equal(validMelody(bad), false)
  }
  const notes = Array.from({ length: 512 }, (_, start) => ({ ...a, start, end: start + 1 }))
  assert.ok(validMelody(notes))
  assert.equal(insertNote(notes, { ...b, start: 512 }), null)
  assert.ok(!sameMelody(notes, notes.slice(1)))
  assert.ok(!sameMelody([a], [{ ...a, pitch: 1 }]))
})

test('dragging a body or either edge, quantization and transposition are atomic', () => {
  const n = Object.freeze({ pitch: 60, start: 3, end: 9 })
  assert.deepEqual(dragNote(n, 'move', 2, -2), { pitch: 58, start: 5, end: 11 })
  assert.deepEqual(dragNote(n, 'start', -2, 3), { ...n, start: 1 })
  assert.deepEqual(dragNote(n, 'end', 1, 3), { ...n, end: 10 })
  assert.deepEqual(quantizeMelody([n]), [{ ...n, start: 4, end: 8 }])
  assert.deepEqual(quantizeMelody([{ ...b, start: 4095 }]), [{ ...b, start: 4092 }])
  assert.equal(quantizeMelody([a, b]), null)
  assert.equal(transposeMelody([a, b], 1), null)
  assert.equal(transposeMelody([a, b], -1), null)
  assert.deepEqual(transposeMelody(transposeMelody([n], 1), -1), [n])
  assert.deepEqual([0, 60, 127].map(pitchName), ['C-1', 'C4', 'G9'])
})
