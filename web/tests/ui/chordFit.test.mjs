import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { editor } from './draftFixture.mjs'

const require = createRequire(import.meta.url)
const { chordFit, inverseChords } = require('../../src/chordFit.ts')
const { chordTones, transposeSections } = require('../../src/drafts.ts')
const note = (pitch, start, end) => ({ pitch, start, end })
const verse = { kind: 'verse', text: 'Synthetic\n合成', chords: ['C'] }
const chorus = { kind: 'chorus', text: 'Fixture', chords: ['D'] }
const sections = [verse, chorus]
const melody = [note(61, 0, 4), note(65, 4, 8), note(68, 8, 16),
  note(63, 16, 20), note(67, 20, 24), note(70, 24, 32)]

test('fit uses enharmonic roots, altered extensions, suspended tones and slash bass', () => {
  for (const [symbol, tones] of [
    ['C♭/D', [11, 3, 6, 2]], ['F♯m7b5', [6, 9, 0, 4]], ['B#7#9', [0, 4, 7, 10, 3]],
    ['Bb7sus4', [10, 3, 5, 8]], ['Gdim7', [7, 10, 1, 4]], ['Cmaj13', [0, 4, 7, 11, 2, 5, 9]],
  ]) assert.deepEqual(chordTones(symbol), new Set(tones))
  assert.equal(chordFit([{ ...verse, chords: ['Cconstructor'] }], [], '4/4'), null)
  assert.deepEqual(chordFit([], [], '4/4').bars, [])
})

test('fit splits sustained notes, distinguishes rhythm from harmony and covers missing chords and rests', () => {
  const report = chordFit(sections, [
    note(60, 0, 4), note(66, 5, 8), note(67, 12, 20), note(66, 20, 32), note(61, 32, 33),
  ], '4/4')
  assert.deepEqual(report.bars.map(b => b.slot), [
    { section: 0, index: 0, chord: 'C' }, { section: 1, index: 0, chord: 'D' }, undefined,
  ])
  assert.deepEqual(report.bars.map(b => b.hits.map(n =>
    [n.number, n.start, n.end, n.dissonant, n.rhythm])), [
    [[1, 0, 4, false, null], [2, 5, 8, true, 'offGrid'], [3, 12, 16, false, null]],
    [[3, 16, 20, true, 'held'], [4, 20, 32, false, null]], [[5, 32, 33, false, null]],
  ])
  assert.equal(report.clashTicks, 7)
  assert.equal(report.rhythm, 2)
  assert.deepEqual(chordFit(sections, [note(62, 16, 17)], '4/4').bars[0].hits, [])
  const same = chordFit([verse, verse], [note(63, 1, 20)], '4/4')
  assert.equal(same.rhythm, 1)
  assert.equal(same.clashTicks, 19)
})

test('fit does not count respelled chords as rhythm changes under a sustained note', () => {
  const chords = ['C#maj7/F', 'D♭M7/E♯', 'Dbmaj7/F']
  const report = chordFit([{ ...verse, chords }], [note(67, 12, 36)], '4/4')
  assert.deepEqual(report.bars.map(bar => bar.clashTicks), [4, 16, 4])
  assert.deepEqual(report.bars.map(bar => bar.hits[0].rhythm), [null, null, null])
  assert.equal(report.rhythm, 0)
  assert.deepEqual(report.bars.map(bar => bar.slot.chord), chords)
})

test('fit distinguishes root, bass and quality changes even when tones overlap', () => {
  for (const [a, b, pitch, expected] of [
    ['C', 'C/C', 65, null], ['Am', 'Amin', 65, null], ['C7#5', 'Caug7', 65, null],
    ['C6', 'Am7/C', 65, 'held'], ['C', 'C/E', 65, 'held'], ['C', 'Cm', 64, 'held'],
    ['C', 'Cm', 67, null],
  ]) {
    const report = chordFit([{ ...verse, chords: [a, b] }], [note(pitch, 12, 20)], '4/4')
    assert.equal(report.bars[1].hits[0].rhythm, expected, a + ' → ' + b)
  }
})

test('chord fit shows only the real chord change after an equivalent spelling', async t => {
  const { render, click, container } = editor(t, [verse, { ...chorus, chords: ['Cmaj', 'D'] }], 'en',
    { melody: [note(65, 13, 36)] })
  await render()
  await click('Chord & melody fit')
  assert.match(container.textContent, /Non-chord ticks 23 · Rhythm flags 2/)
  assert.deepEqual(container.findAll('MARK').map(el => el.textContent),
    ['Non-chord tone', 'Rhythm · off grid', 'Non-chord tone', 'Non-chord tone', 'Rhythm · held over change'])
})

test('fit measures 2/4, 3/4, 4/4 and 6/8 on the piano roll grid without rounding', () => {
  for (const [meter, end] of [['2/4', 8], ['3/4', 12], ['4/4', 16], ['6/8', 12]]) {
    const report = chordFit(sections, [note(60, 2, end), note(62, end, end + 1)], meter)
    assert.deepEqual(report.bars.map(b => b.hits.map(n => n.number)), [[1], [2]])
    assert.equal(report.rhythm, meter === '6/8' ? 0 : 1)
    assert.equal(report.shift, null)
    assert.equal(report.clashTicks, 0)
    assert.ok(report.bars.every(b => !b.replacement))
  }
})

test('fit only proposes strict time-weighted improvements and undo never overwrites manual edits', () => {
  const report = chordFit(sections, melody, '4/4')
  assert.deepEqual(report.bars.map(b => b.replacement), ['C#', 'D#'])
  assert.deepEqual([report.shift, report.clashTicks, report.minimum], [1, 32, 0])
  const next = transposeSections(sections, report.shift)
  assert.equal(chordFit(next, melody, '4/4').clashTicks, 0)
  const undo = inverseChords(sections, next)
  assert.equal(undo([next[0], { ...next[1], chords: ['A'] }]), null)
  assert.deepEqual(undo([next[1], { ...next[0], text: 'edited' }]), [chorus, { ...verse, text: 'edited' }])
  const weighted = chordFit([verse], [note(60, 0, 1), note(64, 1, 2), note(67, 2, 3), note(61, 3, 16)], '4/4')
  assert.ok(chordTones(weighted.bars[0].replacement).has(1))
  assert.ok(weighted.minimum <= 3)
})

test('chord fit applies replacements and transposition, undoes each and reopens without lyric or melody changes', async t => {
  const { render, close, click, choose, container, save, calls, edit, button } = editor(t, sections, 'en', { melody })
  await render()
  await click('Chord & melody fit')
  assert.match(container.textContent, /Non-chord ticks 32 · Rhythm flags 0/)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  await click('Bar 1 · Replace C → C#')
  await click('Bar 2 · Replace D → D#')
  assert.match(container.textContent, /Non-chord ticks 0/)
  await choose('Lyric editor language', 'zh')
  await click('撤销建议')
  assert.match(container.textContent, /和弦外音格数 16/)
  await edit(1, 'Edited lyrics')
  await choose('歌词编辑器语言', 'zh-TW')
  await click('復原建議')
  assert.match(container.textContent, /和弦外音格數 32/)
  await choose('歌詞編輯器語言', 'en')
  await save()
  const edited = [verse, { ...chorus, text: 'Edited lyrics' }]
  assert.deepEqual(calls.at(-1).data, { revision: 7, sections: edited, melody })
  await click('Transpose all chords (semitones) +1 (32 → 0)')
  await click('Undo suggestion')
  await click('Transpose all chords (semitones) +1 (32 → 0)')
  await save()
  assert.deepEqual(calls.at(-1).data, { revision: 8, sections: transposeSections(edited, 1), melody })
  await close()
  await render()
  await click('Chord & melody fit')
  assert.match(container.textContent, /Non-chord ticks 0 · Rhythm flags 0/)
})

test('chord fit marks each conflict, follows meter changes and pages through empty bars', async t => {
  const { render, click, container, choose } = editor(t, sections, 'en',
    { melody: [note(66, 2, 3), note(67, 12, 18), note(69, 268, 270)] })
  await render()
  await click('Chord & melody fit')
  assert.deepEqual(container.findAll('MARK').map(el => el.textContent),
    ['Non-chord tone', 'Rhythm · off grid', 'Non-chord tone', 'Rhythm · held over change'])
  await click('Next bars')
  assert.match(container.textContent, /Bar 17 · No chord/)
  await click('Previous bars')
  await click('Add bar & syllable alignment')
  await choose('Time signature', '6/8')
  assert.match(container.textContent, /6\/8 · Non-chord ticks 7 · Rhythm flags 0/)
})
