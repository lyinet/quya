import assert from 'node:assert/strict'
import test from 'node:test'
import { act } from './render.mjs'
import { editor } from './draftFixture.mjs'
import { alignmentClinicCopy } from '../../src/alignmentClinicCopy.ts'

const title = 'Lyric–melody alignment clinic'
const note = (start, end, pitch = 60) => ({ start, end, pitch })
const verse = { kind: 'verse', text: '风吹来', chords: ['C'] }
const chorus = { kind: 'chorus', text: 'the Light', chords: ['F'] }
const original = [note(0, 8), note(10, 14), note(16, 18), note(18, 22), note(23, 25)]
const split = [note(0, 4), note(4, 8), ...original.slice(1)]
const merged = [...split.slice(0, 3), note(16, 22), note(23, 25)]
const moved = [...merged.slice(0, 4), note(24, 26)]
const disabled = button => button.getAttribute('disabled') !== null

function setup(t, sections = [verse, chorus], melody = original) {
  const view = editor(t, structuredClone(sections), 'en', { melody: structuredClone(melody) })
  const panel = () => view.container.findAll('SECTION').find(el => el.getAttribute('class') === 'alignment-clinic')
  const text = () => panel().textContent
  const select = i => act(async () => {
    const group = panel().findAll('DIV').find(el => el.getAttribute('class') === 'clinic-sections')
    group.findAll('BUTTON')[i].emit('click')
  })
  return { ...view, text, panel, select }
}

test('alignment clinic previews split, merge and stress fixes, saves, undoes three steps without losing lyrics or chords and reopens', async t => {
  const { render, text, click, select, edit, choose, save, button, calls, close, fields } = setup(t)
  await render()
  assert.equal(button(title).getAttribute('aria-expanded'), 'false')
  await click(title)
  assert.match(text(), /1 · VerseSyllables 3 · Note onsets 2Sounding time 12\/16 ticks/)
  assert.match(text(), /2 · ChorusSyllables 2 · Note onsets 3/)
  assert.match(text(), /Missing note onsets \(1\).*long note may stretch/)
  assert.doesNotMatch(text(), /Apply fix/)
  await click('Split note')
  assert.match(text(), /Fix preview · Split note.*BeforeC4 0–8 ticks.*AfterC4 0–4 · C4 4–8 ticks/)
  assert.ok(disabled(button('Save draft')))
  await click('Dismiss preview')
  assert.doesNotMatch(text(), /Apply fix/)
  await click('Split note')
  await click('Apply fix')
  assert.match(text(), /Fixes applied · 1.*No issues found/)
  await select(1)
  assert.match(text(), /Extra note onsets \(1\)/)
  await click('Merge notes')
  assert.match(text(), /BeforeC4 16–18 · C4 18–22 ticks.*AfterC4 16–22 ticks/)
  await click('Apply fix')
  assert.match(text(), /“Light” · Note 5 · Tick 23 · 2 ticks.*Estimated stress/)
  await click('Move stress')
  assert.match(text(), /BeforeC4 23–25 ticks.*AfterC4 24–26 ticks/)
  assert.deepEqual(calls, [])
  await click('Apply fix')
  assert.match(text(), /Fixes applied · 3.*Issues · 0.*No issues found/)
  await save()
  assert.deepEqual(calls[0].data, { revision: 7, sections: [verse, chorus], melody: moved })
  await edit(1, 'Changed after applying')
  await choose('Add a common chord 1', 'Am')
  const later = [{ ...verse, chords: ['C', 'Am'] }, { ...chorus, text: 'Changed after applying' }]
  for (const [i, melody] of [merged, split, original].entries()) {
    await click('Undo fix')
    assert.equal(fields()[1].value, later[1].text)
    assert.ok(button('Remove chord 1.2 · Am'))
    await save()
    assert.deepEqual(calls.at(-1).data, { revision: 8 + i, sections: later, melody })
  }
  assert.doesNotMatch(text(), /Undo fix/)
  await select(0)
  await click('Split note')
  await click('Apply fix')
  await save()
  await close()
  await render()
  await click(title)
  assert.match(text(), /1 · VerseSyllables 3 · Note onsets 3.*No issues found/)
  assert.doesNotMatch(text(), /Undo fix/)
  assert.ok(button('Remove chord 1.2 · Am'))
  await click('Melody · Piano roll')
  assert.ok(button('Note 2 · C4 · Beats 2–3'))
  assert.deepEqual(calls.at(-1).data, { revision: 11, sections: later, melody: split })
})

test('alignment clinic previews a balanced split without a residual hold and restores the full duration on undo', async t => {
  const { render, click, text, save, calls } = setup(t, [{ ...verse, text: 'Paper' }], [note(0, 12)])
  await render()
  await click(title)
  await click('Split note')
  assert.match(text(), /AfterC4 0–6 · C4 6–12 ticks.*Sounding time 12 ticks · Issues 0/)
  assert.deepEqual(calls, [])
  await click('Apply fix')
  assert.match(text(), /No issues found/)
  await save()
  assert.deepEqual(calls[0].data.melody, [note(0, 6), note(6, 12)])
  await click('Undo fix')
  await save()
  assert.deepEqual(calls[1].data.melody, [note(0, 12)])
})

test('alignment clinic invalidates a preview after lyrics, meter round trips, reordering or piano-roll changes', async t => {
  const { render, click, text, edit, choose, button, calls } = setup(t)
  await render()
  await click(title)
  await click('Split note')
  await edit(0, '云飘来')
  assert.doesNotMatch(text(), /Apply fix/)
  await click('Add bar & syllable alignment')
  await click('Split note')
  await choose('Time signature', '6/8')
  assert.match(text(), /Strong beats · 1, 4/)
  await choose('Time signature', '4/4')
  assert.doesNotMatch(text(), /Fix preview/)
  await click('Split note')
  await click('Melody · Piano roll')
  await click('Melody +1 semitone')
  assert.doesNotMatch(text(), /Apply fix/)
  await click('Split note')
  assert.match(text(), /C♯4 0–8/)
  await click('Move down 1')
  assert.doesNotMatch(text(), /Apply fix/)
  assert.ok(button('Note 1 · C♯4 · Beats 1–3'))
  assert.equal(calls.length, 0)
})

test('alignment clinic handles all three locales and a sustained syllable through preview, apply and undo', async t => {
  assert.deepEqual(Object.keys(alignmentClinicCopy), ['en', 'zh', 'zh-Hant'])
  for (const copy of Object.values(alignmentClinicCopy)) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(alignmentClinicCopy.en).sort())
    for (const [key, value] of Object.entries(copy)) {
      assert.ok(value.trim())
      const slots = value => value.match(/\{\w+\}/g)?.sort() ?? []
      assert.deepEqual(slots(value), slots(alignmentClinicCopy.en[key]))
    }
  }
  const { render, text, click, choose, save, calls } = setup(t, [{ ...verse, text: '月' }], [note(0, 8)])
  await render()
  await click(title)
  await choose('Lyric editor language', 'zh')
  assert.match(text(), /歌词旋律对齐诊所.*“月” · 音符 1 · 起始格 0 · 8 格.*拖字/)
  await click('缩短长音')
  assert.match(text(), /修复预览.*修复前.*修复后.*应用修复/)
  await choose('歌词编辑器语言', 'zh-TW')
  assert.match(text(), /歌詞旋律對齊診所.*修復預覽.*C4 0–4 格/)
  await click('套用修復')
  assert.match(text(), /復原修復.*未發現問題/)
  await save('儲存草稿')
  assert.deepEqual(calls[0].data.melody, [note(0, 4)])
  await choose('歌詞編輯器語言', 'en')
  await click('Undo fix')
  assert.match(text(), /long note may stretch one syllable/)
  await save()
  assert.deepEqual(calls[1].data.melody, [note(0, 8)])
})

test('alignment clinic leaves unrelated piano-roll additions intact and blocks undo over conflicting changes', async t => {
  const { render, click, text, button, calls, save, edit } = setup(t, [verse], original.slice(0, 2))
  await render()
  await click(title)
  await click('Melody · Piano roll')
  await click('Split note')
  await click('Apply fix')
  await click('Add note')
  await click('Undo fix')
  await save()
  assert.deepEqual(calls[0].data.melody, [...original.slice(0, 2), note(14, 18)])
  assert.doesNotMatch(text(), /Merge notes/)
  await edit(0, '风吹过来')
  await click('Split note')
  await click('Apply fix')
  await click('Melody +1 semitone')
  assert.ok(disabled(button('Undo fix')))
  assert.match(text(), /later note edit conflicts/)
  await click('Melody −1 semitone')
  assert.equal(disabled(button('Undo fix')), false)
})

test('alignment clinic paginates physical lines, jumps over blank lines and explains unsafe or missing fixes', async t => {
  const text = '风\r\n \r\n月\n一\n二\n三\n四\n五\n六'
  const { render, click, panel, fields, calls, button } = setup(t, [{ ...verse, text }], [note(0, 1), note(3, 5)])
  await render()
  await click(title)
  assert.match(panel().textContent, /No adjacent pair fits.*too short to sing/)
  assert.match(panel().textContent, /No note can be split/)
  assert.doesNotMatch(panel().textContent, /Apply fix|1\.9 · /)
  const field = fields()[0]
  let selection
  field.setSelectionRange = (a, b) => { selection = [a, b] }
  field.value = text.replaceAll('\r\n', '\n')
  await click('Go to lyric line 1.3')
  assert.equal(field.value.slice(...selection), '月')
  await click('Next lines')
  assert.match(panel().textContent, /1\.9 · 六/)
  await click('Previous lines')
  assert.ok(disabled(button('Save draft')))
  assert.deepEqual(calls, [])
})
