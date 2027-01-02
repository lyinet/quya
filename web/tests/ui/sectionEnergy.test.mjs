import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { editor, enableDraftSvg } from './draftFixture.mjs'
import { alignSections } from '../../src/alignment.ts'
import { validSections } from '../../src/drafts.ts'
import { sectionEnergyCopy } from '../../src/sectionEnergyCopy.ts'

const require = createRequire(import.meta.url)
const { energyCurve, applyEnergy, undoEnergy } = require('../../src/sectionEnergy.ts')
const { mergeRows, mergePreview, validSnapshot } = require('../../src/draftHistory.ts')
const sections = [
  { kind: 'verse', text: 'One', chords: ['C', 'G'] },
  { kind: 'chorus', text: 'Two', chords: ['F'] },
]
const melody = [{ pitch: 60, start: 0, end: 4 }]
const settings = { meter: '3/4', bars_per_line: 2 }
const low = { level: 1, density: 'sparse' }
const high = { level: 5, density: 'dense' }
const off = button => button.getAttribute('disabled') !== null

function fixture(t, original = sections) {
  enableDraftSvg(t)
  return editor(t, structuredClone(original), 'en', { melody, alignment: alignSections(original, settings) })
}

test('section energy suggests transitions from adjacent levels and density without mutating the draft', () => {
  const plans = [low, { ...low, level: 2 }, high, high, { ...high, density: 'medium' }, high,
    { ...low, level: 3 }, { ...low, level: 3 }]
  const original = Object.freeze(plans.map(energy_plan => Object.freeze({ ...sections[0], energy_plan })))
  const curve = energyCurve(original)
  assert.deepEqual(curve.map(p => p.cue), ['space', 'build', 'lift', 'drive', 'thin', 'layer', 'drop', 'pulse'])
  const keys = plans.map((_, i) => i)
  const { next, undo } = applyEnergy(original, keys)
  assert.deepEqual(next.map(s => s.arrangement), curve)
  assert.deepEqual(next.map(s => s.energy_plan), plans)
  assert.equal(applyEnergy(next, keys).undo.size, 0)
  assert.deepEqual(undoEnergy(next, keys, [undo]).next, original)
  const revised = { ...next[0], arrangement: { ...high, cue: 'drive' } }
  assert.equal(undoEnergy([revised], [0], [undo]), undefined)
  assert.equal(undoEnergy([], [], [undo]), undefined)
})

test('section energy validates plans and applied settings and detects energy-only merge conflicts', () => {
  const snapshot = (revision, section) => ({
    draft_id: 'draft', revision, sections: [section], melody: [], alignment: null,
  })
  const a = snapshot(1, sections[0])
  const b = snapshot(2, { ...sections[0], energy_plan: low })
  const c = snapshot(3, { ...b.sections[0], arrangement: { ...high, cue: 'lift' } })
  assert.equal(validSnapshot(c, 'draft', 3), true)
  assert.ok(mergeRows(a, b).sections[0].conflict)
  assert.ok(mergeRows(b, c).sections[0].conflict)
  assert.deepEqual(mergePreview(b, c, ['right'], 'left').expected.sections, c.sections)
  for (const field of ['energy_plan', 'arrangement']) {
    const point = c.sections[0][field]
    for (const value of [null, {}, { ...point, level: 0 }, { ...point, level: 6 }, { ...point, level: 2.5 },
      { ...point, density: 'extra' }, { ...point, cue: 'fake' }, { ...point, unknown: 1 }]) {
      const section = { ...sections[0], [field]: value }
      assert.equal(validSections([section]), false)
      assert.equal(validSnapshot(snapshot(4, section), 'draft', 4), false)
    }
  }
})

test('section energy previews the curve, applies, undoes without losing later edits and reopens', async t => {
  const { render, click, choose, button, container, save, calls, close, edit, select } = fixture(t)
  await render()
  await click('Section energy')
  const points = () => container.findAll('POLYLINE')[0].getAttribute('points')
  assert.equal(points(), '25,70 75,10')
  assert.ok(off(button('Save draft')))
  assert.deepEqual(select('Energy level 1').options.map(o => o.textContent), ['1', '2', '3', '4', '5'])
  assert.deepEqual(select('Instrument density 2').options.map(o => o.textContent), ['Sparse', 'Medium', 'Dense'])
  await choose('Energy level 1', '1')
  await choose('Instrument density 2', 'medium')
  assert.equal(points(), '25,90 75,10')
  assert.match(container.textContent, /Accent the first downbeat.*Pair a rhythm part/)
  assert.deepEqual(calls, [])
  await save()
  const plan = { ...high, density: 'medium' }
  const planned = [{ ...sections[0], energy_plan: low }, { ...sections[1], energy_plan: plan }]
  assert.deepEqual(calls[0].data, { revision: 7, sections: planned, melody, alignment: settings })
  await close()
  await render()
  await click('Section energy')
  assert.equal(points(), '25,90 75,10')
  assert.match(container.textContent, /Generation settings · Unset/)
  await click('Apply arrangement')
  assert.ok(off(button('Apply arrangement')))
  assert.equal(calls.length, 1)
  assert.match(container.textContent, /Generation settings match the curve/)
  await save()
  const applied = [
    { ...planned[0], arrangement: { ...low, cue: 'space' } },
    { ...planned[1], arrangement: { ...plan, cue: 'lift' } },
  ]
  assert.deepEqual(calls[1].data, { revision: 8, sections: applied, melody, alignment: settings })
  await edit(0, 'Later edit')
  await choose('Add a common chord 2', 'Am')
  await click('Melody · Piano roll')
  await click('Melody +1 semitone')
  await choose('Energy level 2', '2')
  await click('Section energy')
  await click('Section energy')
  await click('Undo arrangement')
  assert.equal(points(), '25,90 75,70')
  assert.doesNotMatch(container.textContent, /Undo arrangement/)
  await save()
  const newPlan = { ...plan, level: 2 }
  const edited = [{ ...planned[0], text: 'Later edit' }, { ...planned[1], energy_plan: newPlan, chords: ['F', 'Am'] }]
  const changedMelody = [{ ...melody[0], pitch: 61 }]
  assert.deepEqual(calls[2].data, { revision: 9, sections: edited, melody: changedMelody, alignment: settings })
  await click('Apply arrangement')
  await save()
  assert.deepEqual(calls[3].data.sections[1].arrangement, { ...newPlan, cue: 'build' })
  await close()
  await render()
  await click('Section energy')
  assert.equal(points(), '25,90 75,70')
  assert.match(container.textContent, /Generation settings · 2\/5 · Medium · Shorten/)
  assert.match(container.textContent, /Saved · Revision 11/)
  assert.ok(off(button('Apply arrangement')))
  assert.doesNotMatch(container.textContent, /Undo arrangement/)
  assert.ok(button('Remove chord 2.2 · Am'))
  await click('Melody · Piano roll')
  assert.ok(button('Note 1 · C♯4 · Beats 1–2'))
})

test('section energy restores earlier parameters by section after repeated apply, moves and deletion', async t => {
  const { render, click, choose, save, calls, container } = fixture(t, [sections[0], { ...sections[0], text: 'Copy' }])
  await render()
  await click('Section energy')
  await click('Apply arrangement')
  await choose('Energy level 2', '4')
  await click('Apply arrangement')
  await click('Move up 2')
  await click('Undo arrangement')
  await save()
  const initial = { level: 2, density: 'sparse', cue: 'space' }
  const moved = { ...sections[0], text: 'Copy', energy_plan: { ...low, level: 4 }, arrangement: initial }
  assert.deepEqual(calls[0].data.sections, [moved, { ...sections[0], arrangement: initial }])
  await click('Move down 1')
  await click('Remove section 2')
  await click('Duplicate section 1')
  await click('Undo arrangement')
  await save()
  assert.deepEqual(calls[1].data.sections, [sections[0], { ...sections[0], arrangement: initial }])
  assert.doesNotMatch(container.textContent, /Undo arrangement/)
})

test('section energy refuses missing, stale or altered save receipts and keeps edits retryable', async t => {
  const { render, click, choose, button, state, save, container } = fixture(t)
  await render()
  await click('Section energy')
  await choose('Energy level 1', '4')
  await click('Apply arrangement')
  for (const problem of ['plan', 'applied', 'level', 'revision']) {
    state.saveResponse = (draft, data) => {
      if (problem === 'plan') delete data.sections[0].energy_plan
      if (problem === 'applied') delete data.sections[1].arrangement
      if (problem === 'level') data.sections[1].arrangement.level = 2
      return { ...draft, sections: data.sections, revision: problem === 'revision' ? 7 : 8 }
    }
    await save()
    assert.match(container.textContent, /Could not confirm the saved draft and its arrangement/)
    assert.ok(!off(button('Save draft')))
  }
  state.saveResponse = undefined
  await save()
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.ok(button('Undo arrangement'))
})

test('section energy covers one point and all 32 positions in the curve', async t => {
  const { render, click, container } = fixture(t, [sections[0]])
  await render()
  await click('Section energy')
  assert.equal(container.findAll('POLYLINE')[0].getAttribute('points'), '50,70')
  for (let i = 1; i < 32; i++) await click('Duplicate section 1')
  const points = container.findAll('POLYLINE')[0].getAttribute('points').split(' ')
  assert.equal(points.length, 32)
  assert.equal(new Set(points).size, 32)
  assert.match(container.textContent, /32 · Verse/)
})

test('section energy defaults to English with matching Simplified and Traditional Chinese controls and advice', async t => {
  assert.deepEqual(Object.keys(sectionEnergyCopy), ['en', 'zh', 'zh-Hant'])
  for (const [locale, entries] of Object.entries(sectionEnergyCopy)) {
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(sectionEnergyCopy.en).sort())
    for (const text of Object.values(entries)) {
      assert.ok(text.trim())
      if (locale !== 'en') assert.match(text, /\p{Script=Han}/u)
    }
  }
  const { render, click, choose, container, button } = fixture(t)
  await render()
  await click('Section energy')
  await choose('Lyric editor language', 'zh')
  await choose('能量等级 1', '3')
  await click('应用编排建议')
  assert.match(container.textContent, /生成参数与曲线一致/)
  await choose('歌词编辑器语言', 'zh-TW')
  await choose('樂器密度 2', 'sparse')
  assert.match(container.textContent, /能量曲線.*為一件主奏樂器留出空間/)
  await click('復原編排')
  assert.ok(button('套用編排建議'))
  await choose('歌詞編輯器語言', 'en')
  assert.match(container.textContent, /Sections to update · 2/)
})
