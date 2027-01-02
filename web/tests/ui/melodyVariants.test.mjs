import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act } from './render.mjs'
import { editor } from './draftFixture.mjs'
import { alignSections } from '../../src/alignment.ts'
import { melodyVariantCopy } from '../../src/melodyVariantCopy.ts'
import { validMelody, sameMelody } from '../../src/melody.ts'

const require = createRequire(import.meta.url)
const { melodyVariant, variationKinds, parseSeed, maxSeed } = require('../../src/melodyVariants.ts')
const { playMelody } = require('../../src/melodyPlayback.ts')
const { chordFit } = require('../../src/chordFit.ts')
const track = rows => rows.map(([pitch, start, end]) => ({ pitch, start, end }))
const sample = Object.freeze(track([[61, 2, 6], [70, 6, 9], [64, 11, 16], [69, 17, 21]]).map(Object.freeze))

test('melody variants reproduce a seed, preserve rests and invert intervals without clipping', () => {
  assert.equal(parseSeed('0000042'), 42)
  assert.equal(parseSeed('0'), 0)
  assert.equal(parseSeed('4294967295'), maxSeed)
  for (const seed of ['', ' ', '4.5', '-1', '1e2', '4294967296', '0x1']) assert.equal(parseSeed(seed), null)
  const rhythm = melodyVariant(sample, 'rhythm', 42)
  assert.deepEqual(rhythm, track([[61, 2, 4], [70, 4, 7], [64, 9, 14], [69, 15, 21]]))
  assert.deepEqual(melodyVariant(sample, 'mirror', 42), track([[67, 2, 6], [58, 6, 9], [64, 11, 16], [59, 17, 21]]))
  for (const kind of ['rhythm', 'mirror', 'ornament']) {
    const first = melodyVariant(sample, kind, 1)
    assert.notDeepEqual(first, melodyVariant(sample, kind, 2))
    assert.deepEqual(melodyVariant(structuredClone(sample), kind, 1), first)
  }
  const limits = track([[0, 0, 1], [127, 1, 4096]])
  assert.deepEqual(melodyVariant(limits, 'mirror', 19), track([[127, 0, 1], [0, 1, 4096]]))
  for (const seed of [0, 1, 2, 7, 42, 1234567, maxSeed]) {
    const shifted = melodyVariant(sample, 'rhythm', seed)
    const reflected = melodyVariant(sample, 'mirror', seed)
    for (let i = 1; i < sample.length; i++) {
      assert.equal(shifted[i].start - shifted[i - 1].end, sample[i].start - sample[i - 1].end)
      assert.equal(reflected[i].pitch - reflected[i - 1].pitch, sample[i - 1].pitch - sample[i].pitch)
    }
  }
})

test('melody variants split long notes and simplify only adjacent one-tick approaches', () => {
  const added = melodyVariant(sample, 'ornament', 42)
  assert.deepEqual(added, track([[59, 2, 3], [61, 3, 6], [71, 6, 7], [70, 7, 9], [64, 11, 16], [69, 17, 21]]))
  const reduced = melodyVariant(added, 'simplify', 1)
  assert.equal(reduced.length, added.length - 1)
  assert.deepEqual(melodyVariant(reduced, 'simplify', 1), sample)
  for (const n of [track([[59, 0, 1], [60, 2, 4]]), track([[60, 0, 1], [64, 1, 5]]),
    track([[60, 0, 1], [60, 1, 5]]), track([[60, 0, 1], [61, 1, 2]])]) {
    assert.equal(melodyVariant(n, 'simplify', 1), null)
  }
})

test('melody variants reject invalid input and enforce note, pitch and grid limits', () => {
  const dense = Array.from({ length: 512 }, (_, i) => ({ pitch: i % 2 ? 0 : 127, start: i * 8, end: i * 8 + 8 }))
  const short = track([[127, 4094, 4095], [0, 4095, 4096]])
  assert.equal(melodyVariant(dense, 'ornament', 9), null)
  assert.equal(melodyVariant(dense.slice(1), 'ornament', 9).length, 512)
  assert.equal(melodyVariant(short, 'ornament', 9), null)
  assert.equal(melodyVariant(track([[60, 0, 4096]]), 'rhythm', 0), null)
  assert.ok(validMelody(melodyVariant(short, 'rhythm', 0)))
  assert.equal(melodyVariant(sample, 'missing', 42), null)
  for (const kind of variationKinds) {
    for (const input of [null, [], [...sample, ...sample], [null], [...dense, dense[0]]]) {
      assert.equal(melodyVariant(input, kind, 1), null)
    }
    for (const seed of [-1, 0.1, NaN, Infinity, maxSeed + 1]) assert.equal(melodyVariant(sample, kind, seed), null)
    for (const input of [sample, dense, short, track([[0, 0, 4]]), track([[127, 4093, 4096]])]) {
      for (const seed of [0, 1, 2, 42, maxSeed]) {
        const result = melodyVariant(input, kind, seed)
        if (!result) continue
        assert.ok(validMelody(result))
        assert.equal(sameMelody(input, result), false)
      }
    }
  }
})

function audioFixture(t, resume) {
  const contexts = []
  const events = () => ({
    values: [],
    setValueAtTime(value, time) { this.values.push(['set', value, time]) },
    linearRampToValueAtTime(value, time) { this.values.push(['ramp', value, time]) },
  })
  class Context {
    currentTime = 0.96
    state = resume ? 'suspended' : 'running'
    destination = {}
    closes = 0
    voice = {
      frequency: events(), connect(target) { this.target = target },
      start(time) { this.begin = time }, stop(time) { this.end = time },
    }
    envelope = { gain: events(), connect(target) { this.target = target } }
    constructor() { contexts.push(this) }
    createOscillator() { return this.voice }
    createGain() { return this.envelope }
    resume() { return resume() }
    async close() { this.closes++ }
  }
  globalThis.window.AudioContext = Context
  t.after(() => { delete globalThis.window.AudioContext })
  return contexts
}

test('melody preview uses a shared origin, holds silence across rests and closes on completion', t => {
  const contexts = audioFixture(t)
  const finished = []
  const stop = playMelody(track([[69, 4082, 4086], [81, 4090, 4096]]), 4080, failed => finished.push(failed))
  const [context] = contexts
  const { voice, envelope } = context
  assert.equal(voice.target, envelope)
  assert.equal(envelope.target, context.destination)
  assert.equal(voice.begin, 1)
  assert.equal(voice.end, 3)
  assert.deepEqual(voice.frequency.values, [['set', 440, 1.25], ['set', 880, 2.25]])
  assert.deepEqual(envelope.gain.values.filter(([, level]) => !level), [
    ['set', 0, 1], ['set', 0, 1.25], ['ramp', 0, 1.75], ['set', 0, 2.25], ['ramp', 0, 3],
  ])
  voice.onended()
  stop()
  assert.deepEqual(finished, [false])
  assert.equal(context.closes, 1)
  assert.throws(() => playMelody([], 0, assert.fail), RangeError)
  assert.throws(() => playMelody(sample, 3, assert.fail), RangeError)
  assert.equal(contexts.length, 1)
})

test('melody preview ignores a late resume after stop and closes a blocked context', async t => {
  let resume
  const contexts = audioFixture(t, () => new Promise((resolve, reject) => { resume = { resolve, reject } }))
  const finished = []
  const stop = playMelody(sample, 2, assert.fail)
  stop()
  resume.resolve()
  await Promise.resolve()
  assert.equal(contexts[0].voice.begin, undefined)
  assert.equal(contexts[0].closes, 1)
  playMelody(sample, 2, failed => finished.push(failed))
  resume.reject(new Error('blocked'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(finished, [true])
  assert.equal(contexts[1].closes, 1)
  const stopResumed = playMelody(sample, 2, assert.fail)
  resume.resolve()
  await Promise.resolve()
  assert.equal(contexts[2].voice.begin, 1)
  stopResumed()
  assert.equal(contexts[2].closes, 1)
})

const sections = [
  { kind: 'verse', text: 'Synthetic line', chords: ['C', 'Em'] },
  { kind: 'chorus', text: '合成片段', chords: ['F', 'G'] },
]
const settings = { meter: '3/4', bars_per_line: 2 }
const fixture = t => editor(t, structuredClone(sections), 'en', {
  melody: sample, alignment: alignSections(sections, settings),
})
const changeSeed = (container, value) => act(async () => {
  const input = container.findAll('INPUT').find(el => el.getAttribute('aria-label') === 'Seed')
  input.type = 'text'
  input.value = value
  input.emit('input')
})
const disabled = button => button.getAttribute('disabled') !== null

test('rhythm fallback keeps a full bar inside its accompaniment for all four meters', () => {
  const verse = [{ kind: 'verse', text: 'Fixture', chords: ['C'] }]
  for (const [meter, length] of [['3/4', 12], ['6/8', 12], ['2/4', 8], ['4/4', 16]]) {
    const full = track([[60, 0, length]])
    const candidate = melodyVariant(full, 'rhythm', 42, meter)
    const report = chordFit(verse, candidate ?? full, meter)
    assert.equal(report.bars.length, 1, meter + ' must not add an unaccompanied bar')
    assert.equal(candidate, null)
    assert.equal(melodyVariant(track([[60, length, 2 * length]]), 'rhythm', 0, meter), null)
    for (const seed of [0, 1, 2, 42, maxSeed]) {
      // Exactly one spare tick. A legal one-tick move must remain available.
      const partial = track([[60, length + 1, 2 * length]])
      assert.deepEqual(melodyVariant(partial, 'rhythm', seed, meter), track([[60, length, 2 * length - 1]]))
      const short = track([[60, length - 2, length - 1], [64, length - 1, length]])
      const moved = melodyVariant(short, 'rhythm', seed, meter)
      assert.ok(validMelody(moved) && moved.at(-1).end <= length)
    }
  }
})

test('rhythm fallback discards a playing preview when the new meter leaves no room', async t => {
  const contexts = audioFixture(t)
  const melody = track([[60, 0, 12]])
  const { render, click, button, choose, container, calls } = editor(t,
    [{ kind: 'verse', text: 'Fixture', chords: ['C'] }], 'en', { melody })
  await render()
  await click('Melody variations')
  await click('Generate variation')
  await click('Play variation')
  await click('Add bar & syllable alignment')
  await choose('Time signature', '6/8')
  assert.equal(contexts[0].closes, 1)
  assert.doesNotMatch(container.textContent, /Apply variation/)
  await click('Generate variation')
  assert.match(container.textContent, /No change is possible/)
  await click('Chord & melody fit')
  assert.doesNotMatch(container.textContent, /No chord/)
  await choose('Time signature', '4/4')
  await click('Generate variation')
  await click('Apply variation')
  await click('Undo variation')
  await click('Melody · Piano roll')
  assert.ok(button('Note 1 · C4 · Beats 1–4'))
  assert.deepEqual(calls, [])
})

test('melody variations preview, apply, undo step by step and reopen without losing lyrics or chords', async t => {
  const contexts = audioFixture(t)
  const { render, close, click, button, container, calls, edit, choose, save } = fixture(t)
  await render()
  await click('Melody · Piano roll')
  await click('Melody variations')
  await changeSeed(container, '42')
  await click('Generate variation')
  assert.match(container.textContent, /C♯4 2–4/)
  assert.ok(button('Note 1 · C♯4 · Beats 1.5–2.5'))
  await click('Play current melody')
  assert.match(container.textContent, /Playing · Current melody · 120 BPM/)
  await click('Play variation')
  assert.equal(contexts[0].closes, 1)
  assert.equal(contexts[0].voice.frequency.values[1][2], 1.5)
  assert.equal(contexts[1].voice.frequency.values[1][2], 1.25)
  await act(async () => contexts[0].voice.onended())
  assert.equal(button('Play variation').getAttribute('aria-pressed'), 'true')
  assert.ok(disabled(button('Save draft')))
  assert.deepEqual(calls, [])
  await click('Apply variation')
  assert.equal(contexts[1].closes, 1)
  assert.ok(button('Note 1 · C♯4 · Beats 1.5–2'))
  await choose('Variation type', 'mirror')
  await click('Generate variation')
  await click('Play variation')
  await click('Stop preview')
  assert.equal(contexts[2].closes, 1)
  assert.ok(disabled(button('Stop preview')))
  await click('Apply variation')
  assert.ok(button('Note 1 · G4 · Beats 1.5–2'))
  assert.match(container.textContent, /Variations applied · 2/)
  await save()
  const both = track([[67, 2, 4], [58, 4, 7], [64, 9, 14], [59, 15, 21]])
  assert.deepEqual(calls[0].data, { revision: 7, sections, melody: both, alignment: settings })
  await edit(1, 'Edited text')
  await choose('Add a common chord 1', 'Am')
  await click('Undo variation')
  assert.ok(button('Note 1 · C♯4 · Beats 1.5–2'))
  assert.match(container.textContent, /Variations applied · 1/)
  await click('Undo variation')
  assert.ok(button('Note 1 · C♯4 · Beats 1.5–2.5'))
  assert.doesNotMatch(container.textContent, /Undo variation/)
  const edited = [{ ...sections[0], chords: ['C', 'Em', 'Am'] }, { ...sections[1], text: 'Edited text' }]
  await save()
  assert.deepEqual(calls[1].data, { revision: 8, sections: edited, melody: sample, alignment: settings })
  await click('Generate variation')
  await click('Apply variation')
  await save()
  const mirror = track([[67, 2, 6], [58, 6, 9], [64, 11, 16], [59, 17, 21]])
  assert.deepEqual(calls[2].data, { revision: 9, sections: edited, melody: mirror, alignment: settings })
  await close()
  await render()
  await click('Melody · Piano roll')
  assert.ok(button('Note 1 · G4 · Beats 1.5–2.5'))
  assert.ok(button('Note 4 · B3 · Beats 5.25–6.25'))
  assert.ok(button('Remove chord 1.3 · Am'))
  assert.doesNotMatch(container.textContent, /Undo variation/)
  assert.match(container.textContent, /Saved · Revision 10/)
})

test('melody variations reject bad seeds and stop previews on seed, type, panel and editor changes', async t => {
  const contexts = audioFixture(t)
  const { render, close, click, choose, button, container, calls } = fixture(t)
  await render()
  await click('Melody variations')
  await changeSeed(container, '-7')
  assert.match(container.textContent, /Enter a whole number/)
  assert.ok(disabled(button('Generate variation')))
  assert.ok(disabled(button('Next seed')))
  await changeSeed(container, String(maxSeed))
  await click('Next seed')
  const input = container.findAll('INPUT').find(el => el.getAttribute('aria-label') === 'Seed')
  assert.equal(input.value, '0')
  await click('Play variation')
  await changeSeed(container, '35')
  assert.equal(contexts[0].closes, 1)
  assert.doesNotMatch(container.textContent, /Apply variation/)
  await act(async () => assert.ok(input.emit('keydown', { key: 'Enter' }).defaultPrevented))
  await click('Play variation')
  await choose('Variation type', 'ornament')
  assert.equal(contexts[1].closes, 1)
  await click('Generate variation')
  await click('Play variation')
  await click('Next seed')
  assert.equal(contexts[2].closes, 1)
  await click('Play variation')
  await click('Melody variations')
  assert.equal(contexts[3].closes, 1)
  await click('Melody variations')
  await click('Play current melody')
  await close()
  assert.equal(contexts[4].closes, 1)
  assert.deepEqual(calls, [])
})

test('melody variations clear stale actions after a grid edit and only undo subsequent changes', async t => {
  const contexts = audioFixture(t)
  const { render, click, choose, button, container, calls, save } = fixture(t)
  await render()
  await click('Melody · Piano roll')
  await click('Melody variations')
  await choose('Variation type', 'ornament')
  await click('Generate variation')
  await click('Apply variation')
  assert.match(container.textContent, /6 \/ 512/)
  await choose('Variation type', 'simplify')
  await click('Generate variation')
  await click('Play variation')
  await click('Melody +1 semitone')
  assert.equal(contexts[0].closes, 1)
  assert.doesNotMatch(container.textContent, /Apply variation|Undo variation/)
  await click('Generate variation')
  await click('Apply variation')
  assert.match(container.textContent, /5 \/ 512/)
  assert.ok(button('Delete note'))
  await click('Undo variation')
  assert.doesNotMatch(container.textContent, /Undo variation/)
  await save()
  const manual = melodyVariant(sample, 'ornament', 1).map(n => ({ ...n, pitch: n.pitch + 1 }))
  assert.deepEqual(calls[0].data, { revision: 7, sections, melody: manual, alignment: settings })
})

test('melody variations handle empty tracks, unavailable edits and missing audio without blocking apply', async t => {
  const { render, click, choose, container, calls, save, state } = editor(t, sections)
  await render()
  await click('Melody variations')
  assert.match(container.textContent, /Add notes in the piano roll/)
  await click('Melody · Piano roll')
  await click('Add note')
  await choose('Variation type', 'simplify')
  await click('Generate variation')
  assert.match(container.textContent, /No change is possible/)
  assert.doesNotMatch(container.textContent, /Apply variation/)
  await choose('Variation type', 'mirror')
  await click('Generate variation')
  await click('Play variation')
  assert.match(container.textContent, /Could not start audio/)
  await click('Apply variation')
  state.saveResponse = target => ({ ...target, revision: 8, melody: [] })
  await save()
  assert.match(container.textContent, /Could not confirm/)
  await click('Undo variation')
  state.saveResponse = undefined
  await save()
  assert.deepEqual(calls[1].data, { revision: 7, sections, melody: track([[60, 0, 4]]) })
})

test('melody variations default to English and support both Chinese editor locales', async t => {
  assert.deepEqual(Object.keys(melodyVariantCopy), ['en', 'zh', 'zh-Hant'])
  for (const [locale, entries] of Object.entries(melodyVariantCopy)) {
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(melodyVariantCopy.en).sort())
    for (const text of Object.values(entries)) {
      assert.ok(text.trim())
      if (locale !== 'en') assert.match(text, /\p{Script=Han}/u)
    }
  }
  const { render, click, choose, container, button } = fixture(t)
  await render()
  await click('Melody variations')
  await choose('Lyric editor language', 'zh')
  await choose('变体类型', 'ornament')
  await click('生成变体')
  assert.ok(button('试听变体'))
  await click('应用变体')
  await choose('歌词编辑器语言', 'zh-TW')
  await choose('變體類型', 'simplify')
  await click('產生變體')
  assert.ok(button('試聽變體'))
  await click('套用變體')
  assert.match(container.textContent, /已套用變體數 · 2/)
  await click('復原變體')
  await choose('歌詞編輯器語言', 'en')
  await click('Undo variation')
  assert.match(container.textContent, /4 \/ 512/)
})
