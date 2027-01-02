import assert from 'node:assert/strict'
import test from 'node:test'
import { act } from './render.mjs'
import { editor } from './draftFixture.mjs'

const title = 'Melody · Piano roll'
const verse = { kind: 'verse', text: 'Fixture', chords: ['C'] }

async function drag(note, ticks, pitch, edge, cancel = false) {
  const target = edge ? note.findAll('SPAN').find(el => el.getAttribute('data-edge') === edge) : note
  note.setPointerCapture = id => assert.equal(id, 7)
  const start = { pointerId: 7, button: 0, clientX: 120, clientY: 150 }
  const end = { ...start, clientX: start.clientX + ticks * 36, clientY: start.clientY - pitch * 28 }
  await act(async () => target.emit('pointerdown', start))
  await act(async () => note.emit('pointermove', end))
  await act(async () => note.emit(cancel ? 'pointercancel' : 'pointerup', end))
}

test('piano roll edits, quantizes, transposes, verifies every note on save and reopens the track', async t => {
  const { render, close, calls, container, click, choose, save, button, state } = editor(t, [verse])
  await render()
  await click(title)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  await choose('Lyric editor language', 'zh')
  await click('添加音符')
  await choose('歌词编辑器语言', 'zh-TW')
  assert.ok(button('旋律 · 鋼琴捲簾'))
  assert.ok(button('量化到拍'))
  await choose('歌詞編輯器語言', 'en')
  await drag(button('Note 1 · C4 · Beats 1–2'), 3, 2)
  await drag(button('Note 1 · D4 · Beats 1.75–2.75'), 2, 3, 'end')
  await drag(button('Note 1 · D4 · Beats 1.75–3.25'), 1, -2, 'start')
  await drag(button('Note 1 · D4 · Beats 2–3.25'), 1, 3, undefined, true)
  assert.ok(button('Note 1 · D4 · Beats 2–3.25'))
  const grid = container.findAll('DIV').find(el => el.getAttribute('class') === 'roll-grid')
  grid.getBoundingClientRect = () => ({ left: 11, top: 7 })
  await act(async () => grid.emit('click', { clientX: 13, clientY: 8 + (127 - 65) * 28 }))
  await drag(button('Note 1 · F4 · Beats 1–2'), 1, 0, 'end')
  assert.match(container.textContent, /Notes cannot overlap/)
  await click('Quantize to beats')
  await click('Melody +1 semitone')
  await click('Add note')
  await click('Delete note')
  const melody = [{ pitch: 66, start: 0, end: 4 }, { pitch: 63, start: 4, end: 8 }]
  for (const response of [{ melody: [] }, { melody: [{ ...melody[0], pitch: 64 }, melody[1]] },
    { melody: [melody[0], { ...melody[1], end: 9 }] }, { melody, revision: 7 }]) {
    state.saveResponse = old => ({ ...old, revision: 8, ...response })
    await save()
    assert.match(container.textContent, /Could not confirm/)
  }
  state.saveResponse = undefined
  await save()
  for (const call of calls) assert.deepEqual(call.data, { revision: 7, sections: [verse], melody })
  await close()
  await render()
  await click(title)
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.ok(button('Note 1 · F♯4 · Beats 1–2'))
  assert.ok(button('Note 2 · D♯4 · Beats 2–3'))
  await click('Melody −1 semitone')
  await act(async () => button('Note 2 · D4 · Beats 2–3').emit('keydown', { key: 'Delete' }))
  await click('Delete note')
  await save()
  assert.deepEqual(calls.at(-1).data, { revision: 8, sections: [verse], melody: [] })
  await close()
  await render()
  await click(title)
  assert.notEqual(button('Delete note').getAttribute('disabled'), null)
  assert.match(container.textContent, /Saved · Revision 9/)
})

test('piano roll keyboard edits and a missing first-save track keep the new draft retryable', async t => {
  const { render, edit, save, state, container, routes, calls, button, click } = editor(t, null)
  await render()
  await edit(0, 'Fixture')
  await act(async () => {
    const input = container.findAll('INPUT').find(el => el.getAttribute('placeholder') === 'Name this project')
    input.type = 'text'
    input.value = 'Synthetic'
    input.emit('input')
  })
  await click(title)
  await click('Add note')
  const note = button('Note 1 · C4 · Beats 1–2')
  for (const event of [{ key: 'ArrowDown' }, { key: 'ArrowRight', shiftKey: true }, { key: 'ArrowRight', altKey: true }]) {
    await act(async () => note.emit('keydown', event))
  }
  state.saveResponse = (target, data) => ({ ...target, revision: 1, sections: data.sections })
  await save()
  assert.deepEqual(routes, [])
  state.saveResponse = undefined
  await save()
  assert.equal(routes.length, 1)
  assert.deepEqual(calls[0].data.melody, [{ pitch: 59, start: 1, end: 5 }])
  assert.deepEqual(calls[1].data, calls[0].data)
})

test('piano roll keeps keyboard Delete on the dragged note when it crosses another note', async t => {
  const { render, click, button, container, save, calls, close } = editor(t, [verse])
  await render()
  await click(title)
  await click('Add note')
  await click('Add note')
  const first = button('Note 1 · C4 · Beats 1–2')
  // Focus the note before dragging so the next keystroke follows the actual DOM focus.
  await act(async () => {
    first.focus()
    first.emit('focusin')
  })
  await drag(first, 8, 2)
  const moved = button('Note 2 · D4 · Beats 3–4')
  assert.equal(moved.getAttribute('aria-pressed'), 'true')
  const focused = container.ownerDocument.activeElement
  const label = focused.getAttribute('aria-label')
  await act(async () => focused.emit('keydown', { key: 'Delete' }))
  await save()
  assert.deepEqual(calls.at(-1).data.melody, [{ pitch: 60, start: 4, end: 8 }],
    'Delete should remove the selected D4. Keyboard focus was on ' + label)
  assert.ok(focused === moved)
  await close()
  await render()
  await click(title)
  assert.ok(button('Note 1 · C4 · Beats 2–3'))
})

test('piano roll keeps arrow keys and Backspace on a note dragged to an earlier slot', async t => {
  const { render, click, button, container, save, calls } = editor(t, [verse])
  await render()
  await click(title)
  await click('Add note')
  await drag(button('Note 1 · C4 · Beats 1–2'), 8, 0)
  await click('Add note')
  const last = button('Note 2 · C4 · Beats 4–5')
  const document = container.ownerDocument
  assert.ok(document.activeElement === last)
  await drag(last, -12, 2)
  assert.ok(document.activeElement === button('Note 1 · D4 · Beats 1–2'))
  await act(async () => document.activeElement.emit('keydown', { key: 'ArrowUp' }))
  assert.ok(document.activeElement === button('Note 1 · D♯4 · Beats 1–2'))
  assert.ok(button('Note 2 · C4 · Beats 3–4'))
  await act(async () => document.activeElement.emit('keydown', { key: 'Backspace' }))
  await save()
  assert.deepEqual(calls.at(-1).data.melody, [{ pitch: 60, start: 8, end: 12 }])
})
