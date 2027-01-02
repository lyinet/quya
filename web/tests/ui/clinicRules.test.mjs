import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import './render.mjs'
import { alignSections, defaultAlignment } from '../../src/alignment.ts'
import { validMelody } from '../../src/melody.ts'

const require = createRequire(import.meta.url)
const { alignmentClinic, clinicWords } = require('../../src/alignmentClinic.ts')
const { applyClinicFix } = require('../../src/clinicRepairs.ts')
const note = (start, end, pitch = 60) => ({ start, end, pitch })
const verse = text => ({ kind: 'verse', text })
const inspect = (text, notes, meter = '4/4', bars_per_line = 1) =>
  alignmentClinic([verse(text)], notes, { meter, bars_per_line }).groups[0].lines[0]
const issue = (line, kind) => line.issues.find(item => item.kind === kind)

test('clinic rules share Chinese, mixed-script and English syllable estimates with bar alignment', () => {
  for (const [text, count] of [
    ['', 0], ['  …！？🎶', 0], ['𠮷，聲。春', 3], ['呀！第 23 拍', 5], ['唱 Paper, 月', 4],
    ["I'm here", 2], ['don’t stop', 2], ['walked played', 2], ['wanted painted', 4],
    ['make table blue', 4], ['YELLOW sky', 3], ['co-operate', 4], ['x Y', 2],
  ]) {
    const tokens = clinicWords(text)
    assert.equal(tokens.at(-1)?.end ?? 0, count, text)
    assert.equal(inspect(text, [])?.syllables ?? 0, count, text)
    assert.equal(alignSections([verse(text)], defaultAlignment).lines[0]?.syllables ?? 0, count)
    for (const token of tokens) assert.equal(text.slice(token.left, token.right), token.word)
  }
  assert.deepEqual(clinicWords('the Paper sky, 和月亮 GO').filter(w => w.stress).map(w => [w.word, w.start]),
    [['Paper', 1], ['月', 5], ['GO', 7]])
})

test('clinic rules preserve physical line numbers, clip sustained time and count each onset once across sections', () => {
  const sections = [verse('云 雨\r\n\r\n🎵\r\nOne two'), verse('！！'), { kind: 'chorus', text: '風' }]
  const notes = [note(0, 3), note(6, 12), note(12, 14), note(20, 26), note(27, 32), note(36, 37)]
  const report = alignmentClinic(sections, notes, { meter: '3/4', bars_per_line: 1 })
  assert.deepEqual(report.groups.map(g => [g.syllables, g.attacks, g.ticks, g.sounding]),
    [[4, 4, 24, 15], [0, 0, 0, 0], [1, 1, 12, 7]])
  assert.deepEqual(report.groups.flatMap(g => g.lines.map(l => [l.section, l.line, l.start, l.end])),
    [[1, 1, 0, 12], [1, 4, 12, 24], [3, 1, 24, 36]])
  const spill = issue(report.groups[0].lines[1], 'spill')
  assert.equal(spill.note, 4)
  assert.equal(spill.fix, undefined)
  assert.equal(report.trailing, 1)
  const long = alignmentClinic([verse('春\n夏\n秋\n冬')], [note(4, 40)]).groups[0]
  assert.deepEqual(long.lines.map(row => [row.attacks, row.sounding]), [[1, 12], [0, 16], [0, 8], [0, 0]])
  assert.equal(long.sounding, 36)
})

test('clinic rules avoid leaving a long hold when a balanced split fits both syllables', () => {
  for (const [text, meter, duration] of [['Paper', '4/4', 12], ['春风', '6/8', 10], ['星光', '3/4', 11]]) {
    const notes = [note(0, duration)]
    const line = inspect(text, notes, meter)
    assert.deepEqual(line.issues.map(i => i.kind), ['missing', 'hold'])
    const fix = issue(line, 'missing').fix
    assert.deepEqual(fix, issue(line, 'hold').fix)
    const after = applyClinicFix(notes, fix)
    const checked = inspect(text, after, meter)
    assert.deepEqual(checked.issues.map(i => i.kind), [], meter)
    assert.equal(checked.sounding, duration)
    assert.deepEqual(applyClinicFix(after, fix, true), notes)
  }
  // The second syllable here needs the strong beat at tick 8.
  const accent = inspect('the Light', [note(0, 12)])
  assert.equal(issue(accent, 'missing').fix.after[1].start, 8)
})

test('clinic rules split the longest available note, merge nearby attacks and never erase a rest', () => {
  const before = Object.freeze([Object.freeze(note(0, 8)), Object.freeze(note(10, 14, 64))])
  const line = inspect('风吹来', before)
  assert.equal(line.attacks, 2)
  assert.equal(line.syllables, 3)
  assert.equal(issue(line, 'hold').duration, 8)
  const split = issue(line, 'missing').fix
  assert.equal(split.kind, 'split')
  const result = applyClinicFix(before, split)
  assert.deepEqual(result, [note(0, 4), note(4, 8), note(10, 14, 64)])
  assert.equal(inspect('风吹来', result).issues.length, 0)
  assert.equal(applyClinicFix(result, split), null)
  assert.deepEqual(applyClinicFix(result, split, true), before)
  const merge = issue(inspect('风来', result), 'extra').fix
  assert.equal(merge.kind, 'merge')
  assert.deepEqual(applyClinicFix(result, merge), before)
  const pair = [note(0, 2), note(2, 6, 62)]
  assert.deepEqual(applyClinicFix(pair, issue(inspect('风', pair), 'extra').fix), [note(0, 6, 62)])
  assert.equal(issue(inspect('风', before), 'extra').fix, undefined)
})

test('clinic rules use strong beats in four meters and defer ambiguous stress until counts match', () => {
  for (const [meter, strong] of [['2/4', 8], ['3/4', 12], ['4/4', 8], ['6/8', 6]]) {
    const notes = [note(0, 2), note(strong - 1, strong + 1)]
    const row = inspect('the Light', notes, meter, 2)
    assert.equal(row.pulse, strong)
    const accent = issue(row, 'accent')
    assert.equal(accent.word, 'Light')
    assert.equal(accent.tick, strong - 1)
    const after = applyClinicFix(notes, accent.fix)
    assert.deepEqual(after, [notes[0], note(strong, strong + 2)])
    assert.equal(issue(inspect('the Light', after, meter, 2), 'accent'), undefined)
  }
  assert.equal(issue(inspect('the Light', [note(1, 4)]), 'accent'), undefined)
  assert.equal(issue(inspect('风', [note(6, 8)], '6/8'), 'accent'), undefined)
  assert.equal(issue(inspect('风', [note(4, 6)], '6/8'), 'accent').fix.after[0].start, 6)
  assert.equal(issue(inspect('the Light', [note(0, 4), note(4, 8)], '2/4'), 'accent').fix, undefined)
})

test('clinic rules flag duration at exact thresholds without adding syllables to matching lines', () => {
  for (const [meter, threshold, unit] of [['4/4', 8, 4], ['6/8', 6, 2]]) {
    assert.equal(inspect('云', [note(0, threshold - 1)], meter).issues.length, 0)
    const notes = [note(0, threshold)]
    const hold = issue(inspect('云', notes, meter), 'hold')
    assert.equal(hold.word, '云')
    assert.equal(hold.fix.kind, 'shorten')
    assert.deepEqual(applyClinicFix(notes, hold.fix), [note(0, unit)])
  }
  assert.equal(issue(inspect('云', [note(0, 1)]), 'short').duration, 1)
  assert.equal(inspect('云', [note(0, 2)]).issues.length, 0)
})

test('clinic rules undo local edits step by step without replacing other notes or forcing collisions', () => {
  const notes = [note(1, 9), note(12, 15)]
  const split = issue(inspect('一二三', notes), 'missing').fix
  const one = applyClinicFix(notes, split)
  const move = issue(inspect('一二三', one), 'accent').fix
  const two = applyClinicFix(one, move)
  assert.ok(validMelody(two))
  const later = note(16, 20, 63)
  const firstUndo = applyClinicFix([...two, later], move, true)
  assert.deepEqual(firstUndo, [...one, later])
  assert.deepEqual(applyClinicFix(firstUndo, split, true), [...notes, later])
  assert.equal(applyClinicFix([{ ...two[0], pitch: 71 }, ...two.slice(1)], move, true), null)
  const shorten = issue(inspect('云', [note(0, 8)]), 'hold').fix
  assert.equal(applyClinicFix([note(0, 4), note(5, 6)], shorten, true), null)
})

test('clinic rules handle empty tracks, invalid overlaps, note limits and lyrics beyond the track', () => {
  assert.equal(issue(inspect('天空', []), 'missing').fix, undefined)
  assert.equal(issue(inspect('天空', [note(0, 1)]), 'missing').fix, undefined)
  assert.equal(alignmentClinic([verse('云')], [note(0, 2), note(1, 3)]), null)
  const full = Array.from({ length: 512 }, (_, i) => note(i * 8, i * 8 + 4))
  assert.equal(issue(inspect('天空蓝', full), 'missing').fix, undefined)
  const lines = alignmentClinic([verse('云\n'.repeat(257))], [note(4094, 4096)]).groups[0].lines
  assert.equal(lines[255].attacks, 1)
  assert.equal(lines[256].issues[0].kind, 'outside')
})
