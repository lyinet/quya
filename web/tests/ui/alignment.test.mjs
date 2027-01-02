import assert from 'node:assert/strict'
import test from 'node:test'
import { alignSections } from '../../src/alignment.ts'
import { editor } from './draftFixture.mjs'
import { act } from './render.mjs'

const add = 'Add bar & syllable alignment'
const title = 'Bar & syllable alignment'

test('first save with alignment requires the submitted meter and every returned bar before navigating', async t => {
  const { render, click, edit, save, calls, state, choose, routes, container } = editor(t, null)
  await render()
  await edit(0, '星河照远')
  await act(async () => {
    const input = container.findAll('INPUT').find(el => el.getAttribute('placeholder') === 'Name this project')
    input.type = 'text'
    input.value = 'Synthetic'
    input.emit('input')
  })
  await click(add)
  await choose('Time signature', '2/4')
  await choose('Bars per line', '2')
  state.saveResponse = (target, data) => ({
    ...target, revision: 1, sections: data.sections,
    // Both signatures fit four syllables, but the saved bar boundaries differ.
    alignment: alignSections(data.sections, { meter: '4/4', bars_per_line: 1 }),
  })
  await save()
  assert.deepEqual(routes, [])
  assert.match(container.textContent, /Could not confirm the saved lyrics, melody or alignment/)
  state.saveResponse = undefined
  await save()
  assert.deepEqual(calls[0].data.alignment, { meter: '2/4', bars_per_line: 2 })
  assert.deepEqual(calls[1].data, calls[0].data)
  assert.equal(calls[0].path, calls[1].path)
  assert.equal(routes.length, 1)
})

test('meter-only edits require a new revision, while returning to saved settings can reuse the revision', async t => {
  const { render, click, save, choose, state, container } = editor(t, [{ kind: 'verse', text: '二三四' }])
  await render()
  await click(add)
  await save()
  await choose('Time signature', '3/4')
  state.saveResponse = (old, data) => ({ ...old, alignment: alignSections(data.sections, data.alignment) })
  await save()
  assert.match(container.textContent, /Unsaved changes · Revision 8/)
  assert.match(container.textContent, /Could not confirm/)
  await choose('Time signature', '4/4')
  await save()
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.doesNotMatch(container.textContent, /Could not confirm/)
})

test('bar alignment counts and marks lines, suggests exact edits without changing lyrics, and reopens with the melody', async t => {
  const text = '🎶 雨，落。\n\n青山明月照天！\nPaper kite'
  const sections = [{ kind: 'verse', text, chords: ['Am'] }]
  const { render, close, choose, click, fields, container, calls, save, button, state } = editor(t, sections)
  await render()
  await click(add)
  assert.match(container.textContent, /Target slots 4/)
  assert.match(container.textContent, /Flagged lines 2 \/ 3/)
  const rows = () => container.findAll('LI').filter(li => li.getAttribute('data-flagged') != null)
  assert.deepEqual(rows().map(li => li.getAttribute('data-flagged')), ['true', 'true', 'false'])
  assert.match(rows()[0].textContent, /1\.1Syllables 2 \(-2\)/)
  assert.match(rows()[1].textContent, /1\.3Syllables 6 \(\+2\)/)
  assert.match(rows()[1].textContent, /Bar 1 · 4\/4.*青山明月.*Bar 2 · 2\/4 Overflow.*照天！/)
  assert.match(rows()[2].textContent, /1\.4Syllables 3 \(-1\)/)
  const field = fields()[0]
  let selection
  field.setSelectionRange = (a, b) => { selection = [a, b] }
  await click('1.1 · Try adding 2 syllables here')
  assert.deepEqual(selection, [text.indexOf('。'), text.indexOf('。')])
  await click('1.3 · Try cutting 2 syllables in this range')
  assert.equal(text.slice(...selection), '照天')
  assert.equal(field.ownerDocument.activeElement, field)
  assert.equal(field.value ?? field.defaultValue, text)
  assert.equal(calls.length, 0)
  await choose('Lyric editor language', 'zh')
  assert.ok(button('小节与音节对齐'))
  await choose('拍号', '3/4')
  assert.match(container.textContent, /偏差行数 1 \/ 3/)
  await choose('歌词编辑器语言', 'zh-TW')
  assert.ok(button('小節與音節對齊'))
  await choose('每行小節數', '2')
  assert.match(container.textContent, /目標拍位 6/)
  assert.match(container.textContent, /偏差行數 2 \/ 3/)
  await choose('歌詞編輯器語言', 'en')
  await click('Melody · Piano roll')
  await click('Add note')
  const melody = [{ pitch: 60, start: 0, end: 4 }]
  const alignment = { meter: '3/4', bars_per_line: 2 }
  state.saveResponse = (old, data) => ({ ...old, melody: data.melody, revision: 8 })
  await save()
  assert.match(container.textContent, /Could not confirm/)
  const stale = alignSections(sections, alignment)
  stale.lines[0].flagged = false
  state.saveResponse = old => ({ ...old, melody, alignment: stale, revision: 8 })
  await save()
  assert.match(container.textContent, /Could not confirm/)
  state.saveResponse = undefined
  await save()
  for (const call of calls) assert.deepEqual(call.data, { revision: 7, sections, melody, alignment })
  await close()
  await render()
  assert.ok(button(title))
  assert.match(container.textContent, /3\/4 · Target slots 6/)
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.match(rows()[1].textContent, /Bar 1 · 3\/3.*青山明.*Bar 2 · 3\/3.*月照天！/)
  await click('Melody · Piano roll')
  assert.ok(button('Note 1 · C4 · Beats 1–2'))
  await click('Remove alignment')
  await save()
  assert.deepEqual(calls.at(-1).data, { revision: 8, sections, melody, alignment: null })
  await close()
  await render()
  assert.ok(button(add))
  assert.equal(rows().length, 0)
})

test('bar alignment follows line and section edits, remembers collapsed settings and rejects stale counts', async t => {
  const sections = [{ kind: 'verse', text: '星' }, { kind: 'chorus', text: '星河远' }]
  const { render, click, edit, save, container, calls, state, choose, close, button } = editor(t, sections)
  await render()
  await click(add)
  await save()
  await choose('Time signature', '6/8')
  await click('Move down 1')
  await edit(0, '🎼\n山河空明月光照\n\n🌧')
  assert.match(container.textContent, /1\.2Syllables 7 \(\+1\)/)
  assert.match(container.textContent, /2\.1Syllables 1 \(-5\)/)
  await click(title)
  state.saveResponse = (old, data) => ({
    ...old, sections: data.sections, revision: 9, alignment: alignSections(sections, data.alignment),
  })
  await save()
  assert.match(container.textContent, /Could not confirm/)
  state.saveResponse = undefined
  await save()
  assert.deepEqual(calls.at(-1).data.alignment, { meter: '6/8', bars_per_line: 1 })
  await close()
  await render()
  assert.match(container.textContent, /Saved · Revision 9/)
  assert.ok(button('Go to line 1.2'))
  assert.match(container.textContent, /Flagged lines 1 \/ 2/)
})

test('bar alignment paginates long drafts and follows a direct rhyme replacement save', async t => {
  const { render, click, edit, fields, calls, button, container } = editor(t, [{ kind: 'verse', text: 'Light\n'.repeat(25) }])
  await render()
  await click(add)
  await click('Next lines')
  assert.ok(button('Go to line 1.25'))
  await edit(0, 'Light!')
  assert.ok(button('Go to line 1.1'))
  fields()[0].selectionStart = fields()[0].selectionEnd = 0
  await click('Find rhymes 1')
  await click('Replace and save with Night · Noun')
  assert.equal(calls[0].data.sections[0].text, 'Night!')
  assert.deepEqual(calls[0].data.alignment, { meter: '4/4', bars_per_line: 1 })
  assert.match(container.textContent, /Saved · Revision 8/)
})
