import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { act } from './render.mjs'
import { editor, enableDraftSvg } from './draftFixture.mjs'
import { alignSections } from '../../src/alignment.ts'
import { chordVariantCopy } from '../../src/chordVariantCopy.ts'
import { chordParts, chordTones, sameHarmony, validChords } from '../../src/drafts.ts'
import { parseSeed, maxSeed } from '../../src/variationSeed.ts'

const require = createRequire(import.meta.url)
const { chordVariant, majorKeys, melodyFit } = require('../../src/chordVariants.ts')
const { playProgression } = require('../../src/chordPlayback.ts')
const sections = [
  { kind: 'verse', text: 'Synthetic', chords: ['C', 'Dm/F', 'Em', 'G7'],
    energy_plan: { level: 2, density: 'sparse' }, arrangement: { level: 3, density: 'medium', cue: 'pulse' } },
  { kind: 'chorus', text: 'Test', chords: ['F', 'G'] },
]
const melody = [67, 65, 64, 67, 63, 69].map((pitch, i) => ({ pitch, start: 16 * i, end: 16 * (i + 1) }))
const original = sections.map(s => s.chords)
const substitute = [['Am', 'Dm/F', 'Em', 'G7'], ['Fsus4', 'G']]
const borrowed = [['Cm', 'Dm/F', 'Em', 'G7'], ['Cm', 'G']]
const withChords = chords => sections.map((s, i) => ({ ...s, chords: chords[i] }))
const single = (...chords) => [{ kind: 'verse', text: 'Sample', chords }]

test('chord variants reproduce two seeded modes, keep section data and change one slot per group', () => {
  const frozen = Object.freeze(sections.map(s => Object.freeze({ ...s, chords: Object.freeze(s.chords.slice()) })))
  assert.deepEqual(chordVariant(frozen, 'substitute', 42), withChords(substitute))
  assert.deepEqual(chordVariant(frozen, 'borrow', 42), withChords([borrowed[0], ['Ab', 'G']]))
  assert.deepEqual(chordVariant(withChords(substitute), 'borrow', 42), withChords(borrowed))
  const empty = { kind: 'intro', text: '' }
  for (const kind of ['borrow', 'substitute']) {
    const first = chordVariant(frozen, kind, 42)
    assert.notDeepEqual(first, chordVariant(frozen, kind, 43))
    assert.deepEqual(first, chordVariant(structuredClone(frozen), kind, parseSeed('00042')))
    const long = [empty, ...single(...Array(64).fill('C')), ...single(...Array(5).fill('F'))]
    for (const seed of [0, 1, maxSeed]) {
      const next = chordVariant(long, kind, seed)
      assert.equal(next[0], empty)
      for (const i of [1, 2]) {
        const chords = next[i].chords
        assert.equal(chords.length, long[i].chords.length)
        assert.ok(validChords(chords))
        for (let j = 0; j < chords.length; j += 4) {
          assert.equal(chords.slice(j, j + 4).filter(c => !sameHarmony(c, long[i].chords[j])).length, 1)
        }
      }
    }
  }
})

test('chord variants share core tones, preserve bass and borrow only from the selected parallel minor', () => {
  const keys = { C: ['Cm', 'Eb', 'Fm', 'Gm', 'Ab', 'Bb'], D: ['Dm', 'F', 'Gm', 'Am', 'Bb', 'C'] }
  for (const pitch of ['C', 'C#', 'F♯', 'G♭', 'B#', 'Cb']) {
    for (const quality of ['', 'maj', '5', 'm', 'dim', 'aug', 'm7b5', '7#5', 'aug7', 'M7', 'mMaj7',
      'm13', 'maj13', 'sus2', '7sus4', '7b9', '7#9', '11', 'add9', 'madd9']) {
      const symbol = pitch + quality + '/E♭'
      const source = single(symbol)
      const result = chordVariant(source, 'substitute', 17)[0].chords[0]
      const tones = chordTones(pitch + quality)
      assert.ok([...chordTones(result.split('/')[0])].filter(n => tones.has(n)).length >= 2)
      assert.notDeepEqual(chordTones(result), chordTones(symbol))
      assert.equal(chordParts(result).bass, 'E♭')
      for (const [key, expected] of Object.entries(keys)) {
        const borrowed = chordVariant(source, 'borrow', 7, key)[0].chords[0]
        assert.ok(expected.includes(borrowed.split('/')[0]))
        assert.equal(chordParts(borrowed).bass, 'E♭')
        assert.ok(!sameHarmony(symbol, borrowed))
      }
    }
  }
  for (const key of majorKeys) assert.ok(validChords(chordVariant(single('G'), 'borrow', 0, key)[0].chords))
})

test('chord variants reject invalid seeds, shapes, modes and overlong progressions', () => {
  for (const seed of [-1, 0.5, NaN, Infinity, maxSeed + 1, '42']) {
    assert.equal(chordVariant(sections, 'borrow', seed), null)
  }
  for (const source of [null, [null], [], single(), single('Z'), single('C/'), single(...Array(65).fill('C')),
    Array(33).fill(sections[0]), [{ chords: 'C' }], [{ chords: null }]]) {
    assert.equal(chordVariant(source, 'substitute', 42), null)
    assert.throws(() => playProgression(source, '4/4', assert.fail), RangeError)
  }
  assert.equal(chordVariant(sections, 'unknown', 1), null)
  assert.equal(chordVariant(sections, 'borrow', 1, 'Am'), null)
  assert.throws(() => playProgression(sections, '7/4', assert.fail), RangeError)
})

test('chord variants compare duration under real chord slots, split sustained notes and exclude unaccompanied tails', () => {
  assert.deepEqual(melodyFit(sections, melody, '4/4'), { ticks: 96, clashes: 32, rhythm: 0, percent: 66.7 })
  assert.equal(melodyFit(withChords(substitute), melody, '4/4').percent, 50)
  assert.equal(melodyFit(withChords(borrowed), melody, '4/4').percent, 83.3)
  const track = [{ pitch: 60, start: 8, end: 36 }]
  assert.deepEqual(melodyFit(single('C', 'D'), track, '4/4'), { ticks: 24, clashes: 16, rhythm: 1, percent: 33.3 })
  assert.deepEqual(melodyFit(single('C', 'D'), track, '6/8'), { ticks: 16, clashes: 12, rhythm: 1, percent: 25 })
  assert.equal(melodyFit(single('C'), track, '2/4').percent, null)
  assert.equal(melodyFit(sections, [], '4/4').percent, null)
  assert.equal(melodyFit(sections, track, '5/4'), null)
  assert.equal(melodyFit(sections, [...track, ...track], '4/4'), null)
})

function audioFixture(t, resume) {
  const contexts = []
  const events = () => ({
    values: [],
    setValueAtTime(value, time) { this.values.push(['set', value, time]) },
    linearRampToValueAtTime(value, time) { this.values.push(['ramp', value, time]) },
  })
  class Context {
    state = resume ? 'suspended' : 'running'
    currentTime = 0.96
    destination = {}
    voices = []
    closes = 0
    constructor() { contexts.push(this) }
    createOscillator() {
      const voice = {
        frequency: events(), connect(target) { this.target = target },
        start(time) { this.begin = time }, stop(time) { this.end = time },
      }
      this.voices.push(voice)
      return voice
    }
    createGain() { return { gain: events(), connect(target) { this.target = target } } }
    resume() { return resume() }
    async close() { this.closes++ }
  }
  globalThis.window.AudioContext = Context
  t.after(() => { delete globalThis.window.AudioContext })
  return contexts
}

const midi = hz => Math.round(69 + 12 * Math.log2(hz / 440))
const played = voice => voice.frequency.values.map(([, hz, time]) => [midi(hz), time])

test('chord playback schedules simultaneous pitches, slash bass and envelope gaps in every meter', t => {
  const contexts = audioFixture(t)
  for (const [meter, duration] of [['2/4', 1], ['3/4', 1.5], ['4/4', 2], ['6/8', 1.5]]) {
    const finished = []
    const stop = playProgression(single('C/E', 'D5', 'C/F♯'), meter, failed => finished.push(failed))
    const ctx = contexts.at(-1)
    assert.equal(ctx.voices.length, 4)
    for (const voice of ctx.voices) {
      assert.equal(voice.begin, 1)
      assert.equal(voice.end, 1 + duration * 3)
      assert.equal(voice.target.target, ctx.destination)
    }
    assert.deepEqual(ctx.voices.map(v => played(v)[0]), [[40, 1], [55, 1], [60, 1], [64, 1]])
    assert.deepEqual(played(ctx.voices[0]), [[40, 1], [38, 1 + duration], [42, 1 + 2 * duration]])
    assert.deepEqual(played(ctx.voices[3]), [[64, 1], [64, 1 + 2 * duration]])
    assert.deepEqual(ctx.voices[3].target.gain.values.slice(4, 6),
      [['ramp', 0, 1 + duration - 0.015], ['set', 0, 1 + 2 * duration]])
    ctx.voices[0].onended()
    stop()
    assert.equal(ctx.closes, 1)
    assert.deepEqual(finished, [false])
  }
})

test('chord playback ignores a late resume and closes the context on failure or completion', async t => {
  let pending
  const contexts = audioFixture(t, () => new Promise((resolve, reject) => { pending = { resolve, reject } }))
  const finished = []
  const play = () => playProgression(sections, '4/4', failed => finished.push(failed))
  const stop = play()
  stop()
  pending.resolve()
  await Promise.resolve()
  assert.deepEqual(contexts[0].voices, [])
  play()
  pending.reject(new Error('disabled'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(finished, [true])
  play()
  pending.resolve()
  await Promise.resolve()
  contexts[2].voices[0].onended()
  assert.deepEqual(finished, [true, false])
  assert.deepEqual(contexts.map(c => c.closes), [1, 1, 1])
})

const settings = { meter: '4/4', bars_per_line: 2 }
const fixture = t => editor(t, structuredClone(sections), 'en', {
  melody: structuredClone(melody), alignment: alignSections(sections, settings),
})
const off = button => button.getAttribute('disabled') !== null
const setSeed = (container, value) => act(async () => {
  const input = container.findAll('INPUT').find(el => el.getAttribute('aria-label') === 'Chord seed')
  input.type = 'text'
  input.value = value
  input.emit('input')
})
const changes = container => container.findAll('MARK').map(el => el.textContent)
const scores = container => container.findAll('METER').map(el => el.getAttribute('value'))

test('chord variations distinguish one tick of conflict from a perfect fit in the editor', async t => {
  // Seed 42 changes the first C to Am. G overlaps that bar by one tick
  // and remains a chord tone in every subsequent C5 substitution.
  const backing = [...single('C'), ...single(...Array(64).fill('C5')), ...single(...Array(64).fill('C5'))]
  const { render, click, container, calls } = editor(t, backing, 'en', {
    melody: [{ pitch: 67, start: 15, end: 2064 }],
  })
  await render()
  await click('Chord variations')
  await setSeed(container, '42')
  await click('Generate chord variation')
  assert.match(container.textContent, /Non-chord ticks 0 \/ 2049.*Non-chord ticks 1 \/ 2049/)
  assert.deepEqual(scores(container), ['100', '99.95'])
  assert.match(container.textContent, /Chord variation99\.95%/)
  assert.deepEqual(calls, [])
})

test('chord variations distinguish one tick at the midpoint and both limits of the 4096-tick grid', () => {
  const backing = Array.from({ length: 4 }, () => single(...Array(64).fill('C'))[0])
  const score = (ticks, matching) => melodyFit(backing, [
    { pitch: 60, start: 0, end: matching }, { pitch: 61, start: matching, end: ticks },
  ], '4/4').percent
  assert.deepEqual([score(4096, 1), score(4096, 4095)], [0.02, 99.98])
  assert.deepEqual([score(1001, 500), score(1001, 501)], [49.95, 50.05])
  assert.equal(score(1000, 999), 99.9)
  assert.equal(score(3, 2), 66.7)
})

test('chord variations reproduce seed 42, audition both progressions, compare fit and undo without losing later edits', async t => {
  enableDraftSvg(t)
  const contexts = audioFixture(t)
  const { render, close, click, button, container, calls, edit, choose, save } = fixture(t)
  await render()
  await click('Chord variations')
  await setSeed(container, '42')
  await click('Generate chord variation')
  assert.deepEqual(changes(container), ['Am', 'Fsus4'])
  assert.deepEqual(scores(container), ['66.7', '50'])
  assert.match(container.textContent, /Non-chord ticks 32 \/ 96.*Non-chord ticks 48 \/ 96/)
  await click('Play original progression')
  assert.match(container.textContent, /Playing · Original progression · 120 BPM/)
  assert.deepEqual(played(contexts[0].voices[0]), [[36, 1], [41, 3], [40, 5], [43, 7], [41, 9], [43, 11]])
  await click('Play chord variation')
  assert.equal(contexts[0].closes, 1)
  assert.equal(contexts[1].voices[0].end, 13)
  assert.deepEqual(played(contexts[1].voices[0])[0], [45, 1])
  await act(async () => contexts[0].voices[0].onended())
  assert.equal(button('Play chord variation').getAttribute('aria-pressed'), 'true')
  await click('Next chord seed')
  assert.equal(contexts[1].closes, 1)
  assert.deepEqual(changes(container), ['Gadd9', 'Fmadd9'])
  await setSeed(container, '42')
  await click('Generate chord variation')
  assert.deepEqual(changes(container), ['Am', 'Fsus4'])
  assert.ok(off(button('Save draft')))
  assert.deepEqual(calls, [])
  await click('Play chord variation')
  await click('Apply chord variation')
  assert.equal(contexts[2].closes, 1)
  assert.ok(button('Remove chord 1.1 · Am'))
  await choose('Chord variation type', 'borrow')
  await click('Generate chord variation')
  assert.deepEqual(changes(container), ['Cm', 'Cm'])
  assert.deepEqual(scores(container), ['50', '83.3'])
  await click('Play original progression')
  await click('Stop chord preview')
  assert.equal(contexts[3].closes, 1)
  assert.ok(off(button('Stop chord preview')))
  await click('Apply chord variation')
  assert.match(container.textContent, /Chord variations applied · 2/)
  await save()
  assert.deepEqual(calls[0].data, { revision: 7, sections: withChords(borrowed), melody, alignment: settings })
  await edit(1, 'Changed after applying')
  await click('Melody · Piano roll')
  await click('Melody +1 semitone')
  await click('Section energy')
  await choose('Energy level 1', '4')
  const updated = chords => {
    const [verse, chorus] = withChords(chords)
    return [{ ...verse, energy_plan: { level: 4, density: 'sparse' } }, { ...chorus, text: 'Changed after applying' }]
  }
  const raised = melody.map(n => ({ ...n, pitch: n.pitch + 1 }))
  await click('Undo chord variation')
  assert.match(container.textContent, /Chord variations applied · 1/)
  await save()
  assert.deepEqual(calls[1].data, { revision: 8, sections: updated(substitute), melody: raised, alignment: settings })
  await click('Undo chord variation')
  assert.doesNotMatch(container.textContent, /Undo chord variation/)
  await save()
  assert.deepEqual(calls[2].data, { revision: 9, sections: updated(original), melody: raised, alignment: settings })
  await choose('Chord variation type', 'substitute')
  await click('Generate chord variation')
  await click('Apply chord variation')
  await save()
  assert.deepEqual(calls[3].data, { revision: 10, sections: updated(substitute), melody: raised, alignment: settings })
  await close()
  await render()
  assert.ok(button('Remove chord 1.1 · Am'))
  assert.ok(button('Remove chord 2.1 · Fsus4'))
  assert.doesNotMatch(container.textContent, /Undo chord variation/)
  assert.match(container.textContent, /Saved · Revision 11/)
  await click('Melody · Piano roll')
  assert.ok(button('Note 1 · G♯4 · Beats 1–5'))
})

test('chord variations stop and discard stale previews on meter, section and melody changes', async t => {
  const contexts = audioFixture(t)
  const { render, click, container, calls, choose, edit } = fixture(t)
  await render()
  await click('Chord variations')
  const play = async () => {
    await click('Generate chord variation')
    await click('Play chord variation')
    return contexts.at(-1)
  }
  const discarded = ctx => {
    assert.equal(ctx.closes, 1)
    assert.doesNotMatch(container.textContent, /Apply chord variation|Play original progression/)
    assert.deepEqual(scores(container), [])
  }
  const first = await play()
  await choose('Time signature', '6/8')
  discarded(first)
  await choose('Time signature', '4/4')
  discarded(first)
  await choose('Time signature', '3/4')
  const shorter = await play()
  assert.equal(shorter.voices[0].end, 10)
  await click('Move down 1')
  discarded(shorter)
  await click('Move up 2')
  discarded(shorter)
  await click('Melody · Piano roll')
  for (const change of [
    () => click('Duplicate section 1'), () => click('Remove section 2'),
    () => choose('Section type 2', 'outro'), () => edit(1, 'New text'),
    () => choose('Add a common chord 2', 'Dm'), () => click('Melody +1 semitone'),
  ]) {
    const ctx = await play()
    await change()
    discarded(ctx)
  }
  assert.deepEqual(calls, [])
})

test('chord variations default to English and switch both Chinese scripts through preview, apply and undo', async t => {
  assert.deepEqual(Object.keys(chordVariantCopy), ['en', 'zh', 'zh-Hant'])
  for (const [locale, entries] of Object.entries(chordVariantCopy)) {
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(chordVariantCopy.en).sort())
    for (const text of Object.values(entries)) {
      assert.ok(text.trim())
      if (locale !== 'en') assert.match(text, /\p{Script=Han}/u)
    }
  }
  audioFixture(t)
  const { render, click, choose, container, button, calls } = fixture(t)
  await render()
  await click('Chord variations')
  await choose('Lyric editor language', 'zh')
  await choose('和弦变体类型', 'borrow')
  await choose('大调', 'D')
  await click('生成和弦变体')
  assert.match(container.textContent, /旋律贴合度/)
  await click('试听原和弦进行')
  await choose('歌词编辑器语言', 'zh-TW')
  assert.match(container.textContent, /旋律貼合度/)
  await click('試聽和弦變體')
  await click('停止和弦試聽')
  await click('套用和弦變體')
  assert.ok(button('復原和弦變體'))
  await choose('歌詞編輯器語言', 'en')
  await click('Undo chord variation')
  assert.ok(button('Generate chord variation'))
  assert.deepEqual(calls, [])
})
