import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { alignSections, defaultAlignment, lineGuide, sameAlignment } from '../src/alignment.ts'

const sample = JSON.parse(readFileSync(new URL('../../server/src/drafts/alignment_fixture.json', import.meta.url)))
const analyze = (text, meter = '4/4', bars_per_line = 1) =>
  alignSections([{ kind: 'verse', text }], { meter, bars_per_line }).lines

test('alignment matches the shared Rust fixture line by line including CRLF, punctuation and both thresholds', () => {
  const { sections, settings, lines } = sample
  const snapshot = structuredClone(sections)
  const result = alignSections(sections, settings)
  assert.deepEqual(result, { settings, lines })
  assert.deepEqual(sections, snapshot)
  assert.ok(sameAlignment(result, { lines, settings }))
  for (const bad of [null, {}, { lines: [], settings }, { lines, settings: { ...settings, meter: '3/4' } },
    ...[{ section: 2 }, { line: 3 }, { syllables: 2 }, { delta: 0 }, { flagged: true },
      { bars: [2, 1] }, { bars: [4] }].map(change =>
      ({ settings, lines: [{ ...lines[0], ...change }, ...lines.slice(1)] }))]) {
    assert.equal(sameAlignment(result, bad), false)
  }
})

test('meter controls bar boundaries, target padding and overflow without resetting physical positions', () => {
  for (const [meter, occupancy, delta] of [
    ['2/4', [2, 2, 2, 1], 3], ['3/4', [3, 3, 1], 1], ['4/4', [4, 3], -1], ['6/8', [6, 1], -5],
  ]) {
    const [short, long] = analyze('星\n\n山河空明月光照', meter, 2)
    assert.deepEqual(short.bars, [1, 0])
    assert.equal(short.flagged, true)
    assert.equal(long.line, 3)
    assert.deepEqual(long.bars, occupancy)
    assert.equal(long.delta, delta)
    assert.equal(long.flagged, Math.abs(delta) >= 2)
  }
  assert.deepEqual(analyze('🎼\n … \n'), [])
  assert.deepEqual(analyze('你', '6/8', 4)[0].bars, [1, 0, 0, 0])
  assert.deepEqual(analyze("Walked\nPainted\nTable\nBlue\nYOU\nMoon's orbit!\nSky\n唱 23").map(x => x.syllables),
    [1, 2, 2, 1, 1, 3, 1, 3])
  assert.equal(analyze('x\n'.repeat(514)).length, 514)
})

test('guides keep words intact, indicate carryover, and point at exact UTF-16 positions', () => {
  const text = '🎵 雨，落。'
  const guide = lineGuide(text, analyze(text)[0], 4)
  const end = text.indexOf('。')
  assert.deepEqual(guide.suggestion, { start: end, end })
  const long = '青山河 Paper, 星！'
  const next = lineGuide(long, analyze(long)[0], 4)
  assert.deepEqual(next.bars.map(b => b.text), ['青山河 Paper, ', '星！'])
  assert.ok(next.bars[1].continuation)
  assert.equal(long.slice(next.suggestion.start, next.suggestion.end), 'Paper, 星')
  const close = '紙船過'
  assert.equal(lineGuide(close, analyze(close)[0], 4).suggestion, null)
  assert.deepEqual(defaultAlignment, { meter: '4/4', bars_per_line: 1 })
})
