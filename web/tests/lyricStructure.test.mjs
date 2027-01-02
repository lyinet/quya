import assert from 'node:assert/strict'
import test from 'node:test'
import {
  draftPayload, duplicateSection, moveSection, planStructure, structureTemplates, validSections,
} from '../src/drafts.ts'

test('duplicate inserts an independent editable copy after the source and respects movement bounds', () => {
  const original = { kind: 'chorus', text: '  雲\n\n🙂 Echo  ' }
  const tail = { kind: 'outro', text: 'End' }
  const sections = [original, tail]
  const copied = duplicateSection(sections, 0)
  assert.deepEqual(copied, [original, original, tail])
  assert.equal(copied[0], original)
  assert.notEqual(copied[1], original)
  copied[1].text = 'Changed'
  const moved = moveSection(copied, 1, 1)
  assert.equal(moved[2].text, 'Changed')
  assert.equal(original.text, '  雲\n\n🙂 Echo  ')
  assert.deepEqual(sections, [original, tail])
  for (const i of [-1, 2, 0.5]) assert.equal(duplicateSection(sections, i), sections)
  assert.equal(moveSection(sections, 0, -1), sections)
  assert.equal(moveSection(sections, 1, 1), sections)
})

test('templates match in order, retain locked chorus identity and extras, and never overwrite a blank slot', () => {
  const locked = Object.freeze({ kind: 'chorus', text: '  Echo\n\n雨  ' })
  const intro = { kind: 'intro', text: 'Start' }
  const outro = { kind: 'outro', text: 'End' }
  const first = { kind: 'verse', text: 'One' }
  const second = { kind: 'verse', text: 'Two' }
  const original = Object.freeze([intro, locked, first, outro, second])
  const { sections, extra, repeats } = planStructure(original, 'alternating')
  assert.deepEqual(sections, [first, locked, second, locked, intro, outro])
  assert.equal(extra, 2)
  assert.equal(repeats, 1)
  assert.equal(sections[1], locked)
  assert.notEqual(sections[3], locked)
  assert.ok(validSections(sections))
  assert.equal(planStructure(sections, 'alternating').unchanged, true)
  const blank = { kind: 'chorus', text: '' }
  const pop = planStructure([...original, blank], 'pop')
  assert.equal(pop.sections[5], blank)
  assert.equal(pop.sections[7].text, locked.text)
  assert.equal(pop.repeats, 1)
  assert.deepEqual(pop.sections.map(s => s.kind), [...structureTemplates.pop, 'intro', 'outro'])
  assert.equal(validSections(pop.sections), false)
  const aaba = planStructure([locked], 'aaba')
  assert.equal(aaba.sections[4], locked)
  assert.deepEqual(aaba.sections.slice(0, 4).map(s => s.kind), ['verse', 'verse', 'bridge', 'verse'])
  assert.equal(new Set(aaba.sections).size, 5)
  assert.deepEqual(draftPayload(sections, 3), { revision: 3, sections })
})

test('a template can reorder at 32 sections but cannot discard or truncate lyrics to fit', () => {
  const tail = Array.from({ length: 28 }, (_, i) => ({ kind: 'outro', text: String(i) }))
  const pair = [{ kind: 'chorus', text: 'Echo' }, { kind: 'verse', text: 'Start' }]
  const source = [...tail, ...pair, ...structuredClone(pair)]
  const plan = planStructure(source, 'alternating')
  assert.equal(plan.count, 32)
  assert.ok(validSections(plan.sections))
  assert.deepEqual(plan.sections.slice(4), tail)
  assert.equal(duplicateSection(source, 31), source)
  const over = planStructure(source, 'pop')
  assert.equal(over.sections, null)
  assert.equal(over.count, 36)
  assert.deepEqual(source.slice(0, 28), tail)
})
