import assert from 'node:assert/strict'
import test from 'node:test'
import { draftHistoryCorrection, draftPayload, isDraftRoute, validSections, moveSection, destination } from '../src/drafts.ts'
import { language } from '../src/language.ts'

const id = 'abcdefab-1234-4321-8541-000000000000'
const sections = [{ kind: 'verse', text: '  示例\n\nLine 2  ' }, { kind: 'chorus', text: '🎶' }]

test('only saved draft IDs and the library can be reopened', () => {
  assert.ok(isDraftRoute('/drafts'))
  assert.ok(isDraftRoute('/drafts/' + id))
  for (const path of [null, '/drafts/new', '/api/drafts', '/drafts/../login', '/drafts/' + id + '/edit']) {
    assert.equal(isDraftRoute(path), false)
  }
})

test('cancelled history moves return to the editor without a second discard prompt', () => {
  let prompts = 0
  const cancel = () => { prompts += 1; return false }
  assert.equal(draftHistoryCorrection(3, 1, cancel), 2)
  assert.equal(draftHistoryCorrection(3, 3, cancel), 0)
  assert.equal(draftHistoryCorrection(3, 4, cancel), -1)
  assert.equal(prompts, 2)
  assert.equal(draftHistoryCorrection(3, 1, () => true), 0)
  assert.equal(draftHistoryCorrection(3, 1, null), 0)
})

test('first save includes a source and exactly one destination per level, edits only send sections and revision', () => {
  const start = { session_id: id, direction: {title: 'Fixture'}, ...destination('', '  Test ', '', '  Demo  ') }
  assert.deepEqual(start, { session_id: id, direction: {title: 'Fixture'}, project_name: 'Test', song_title: 'Demo' })
  assert.deepEqual(destination(id, 'ignored', '', ' Demo '), {project_id: id, song_title: 'Demo'})
  assert.deepEqual(destination(id, 'ignored', id, 'ignored'), {project_id: id, song_id: id})
  assert.deepEqual(draftPayload(sections, 0, start), {revision: 0, start, sections})
  assert.deepEqual(draftPayload(sections, 2), {revision: 2, sections})
})

test('section bounds count code points and preserve order, whitespace and blank lines', () => {
  assert.deepEqual(moveSection(sections, 1, -1), [sections[1], sections[0]])
  assert.equal(sections[0].kind, 'verse')
  assert.ok(validSections(sections))
  assert.ok(validSections([{kind:'bridge', text:'🎶'.repeat(4000)}]))
  for (const bad of [[], Array(33).fill(sections[0]), [{kind:'verse',text:'　 '}], [{kind:'verse',text:'a\0'}],
    [{kind:'invalid',text:'a'}], [{kind:'outro',text:'🎶'.repeat(4001)}]]) assert.equal(validSections(bad), false)
})

test('English is the default and Chinese is an explicit preference', () => {
  for (const saved of [null, 'fr', 'en']) assert.equal(language(saved), 'en')
  assert.equal(language('zh'), 'zh')
})
