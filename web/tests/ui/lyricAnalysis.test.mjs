import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { act, DraftEditor, h, Locale, mount } from './render.mjs'
import { analysisCopy } from '../../src/lyricAnalysisCopy.ts'

const { sections, report } = JSON.parse(readFileSync(
  new URL('../../../server/src/lyric_analysis/example.json', import.meta.url), 'utf8',
))
const solo = {
  lines: [{ section: 1, line: 1, characters: 4, syllables: 1, ending: 'Blue', rhyme: 'oo', group: null }],
  regularity: null, typical_syllables: 1, suggestions: [],
}

function editor(t, saved = false) {
  const view = mount(t)
  const calls = []
  const state = { respond: () => structuredClone(report) }
  async function api(path, { signal, method, body } = {}) {
    if (!method) {
      if (path === '/api/generations/queue') return { queued_count: 0, queue_version: 0 }
      if (path === '/api/providers/status') return { revision: 1, providers: [] }
      return []
    }
    calls.push({ path, method, signal, data: JSON.parse(body) })
    return state.respond()
  }
  const source = { session_id: 'session', direction: { title: 'Quartz', genre: 'folk' } }
  const draft = {
    ...source, id: 'draft', song_id: 'song', version_id: 'version', version_number: 1,
    revision: 2, song_title: 'Orbit', project_name: 'Synthetic', generation_id: null,
    sections: [{ kind: 'verse', text: 'Saved text' }], reuse: null,
  }
  const render = (lang = 'en') => view.render(h(Locale.Provider, { value: lang },
    h(DraftEditor, { api, navigate: assert.fail, ...saved ? { draft } : { source, back: assert.fail } })))
  const edit = (index, value) => act(async () => {
    const textarea = view.container.findAll('TEXTAREA')[index]
    textarea.value = value
    textarea.emit('input')
  })
  const language = value => act(async () => {
    const select = view.container.findAll('SELECT').find(el =>
      el.closest('SECTION')?.getAttribute('class') === 'lyric-analysis')
    select.value = value
    select.emit('change')
  })
  return { ...view, render, edit, state, calls, language }
}

test('lyric analysis runs on unsaved sections with source positions, numbered highlights and localized tips', async t => {
  const { render, container, button, click, edit, calls, language } = editor(t)
  await render()
  assert.notEqual(button('Analyze lyrics').getAttribute('disabled'), null)
  await edit(0, sections[0])
  await click('＋ Add section')
  await click('＋ Add section')
  await edit(2, sections[2])
  assert.equal(button('Analyze lyrics').getAttribute('type'), 'button')
  await click('Analyze lyrics')
  assert.deepEqual(calls.map(({ path, method, data }) => ({ path, method, data })),
    [{ path: '/api/drafts/analyze', method: 'POST', data: { sections } }])
  assert.deepEqual(container.findAll('MARK').map(mark =>
    [mark.textContent, mark.closest('LI').getAttribute('data-rhyme-group')]), [
    ['光', '1'], ['江', '1'], ['光', '1'], ['LIGHT', '2'], ['night', '2'], ['light', '2'],
  ])
  assert.match(container.textContent, /Rhythm regularity 80%.*Rhyme groups 2/)
  assert.match(container.textContent, /1\.3紙船過江。chars 4 · syllables ≈ 4Group 1 · ang/)
  assert.match(container.textContent, /1\.4 Similar to 1\.1.*3\.3 Repeats 3\.1.*closer to 3 syllables/)
  for (const copy of Object.values(analysisCopy)) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(analysisCopy.en).sort())
  }
  await language('zh')
  assert.match(container.textContent, /韵脚与节奏.*节奏整齐度 80%.*修改建议.*与 1\.1 相似/)
  await language('zh-TW')
  assert.match(container.textContent, /韻腳與節奏.*節奏整齊度 80%.*修改建議.*與 3\.1 重複/)
  assert.equal(calls.length, 1)
  await click('Move up 3')
  assert.equal(container.findAll('MARK').length, 0)
  assert.ok(button('分析歌詞'))
  assert.deepEqual(container.findAll('TEXTAREA').map(el => el.value), [sections[0], sections[2], ''])
})

test('lyric analysis drops late results after an edit and preserves the dirty saved draft', async t => {
  const { render, edit, state, calls, click, container, button } = editor(t, true)
  const late = Promise.withResolvers()
  state.respond = () => late.promise
  await render()
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  await click('Analyze lyrics')
  assert.notEqual(button('Analyzing…').getAttribute('disabled'), null)
  await edit(0, 'Blue!')
  assert.equal(calls[0].signal.aborted, true)
  state.respond = () => solo
  await click('Analyze lyrics')
  await act(async () => late.resolve(report))
  assert.match(container.textContent, /Blue!.*Add another line to compare rhythm.*Unsaved changes/)
  assert.equal(button('Save draft').getAttribute('disabled'), null)
  assert.equal(container.findAll('MARK').length, 0)
  assert.deepEqual(calls.map(call => call.data), [{ sections: ['Saved text'] }, { sections: ['Blue!'] }])
  await click('Hide analysis')
  assert.doesNotMatch(container.textContent, /Rhythm regularity/)
})

test('lyric analysis handles limits, malformed results and retry without writing or losing edits', async t => {
  const { render, edit, state, click, container, button, calls } = editor(t)
  await render('zh')
  for (const text of ['♫ …!', '光'.repeat(4001), 'x\n'.repeat(513)]) {
    await edit(0, text)
    assert.notEqual(button('分析歌词').getAttribute('disabled'), null)
  }
  assert.equal(calls.length, 0)
  await edit(0, 'Blue')
  state.respond = () => { throw new TypeError('offline') }
  await click('分析歌词')
  assert.match(container.textContent, /分析失败/)
  for (const result of [
    null, { ...solo, lines: [] }, { ...solo, lines: [{ ...solo.lines[0], ending: 'Red' }] },
    { ...solo, suggestions: [{ kind: 'repeat', line_index: 0, reference_index: 42 }] },
  ]) {
    state.respond = () => result
    await click('重试分析')
    assert.match(container.textContent, /分析失败/)
  }
  state.respond = () => solo
  await click('重试分析')
  assert.match(container.textContent, /再写一行即可对比节奏/)
  assert.equal(container.findAll('TEXTAREA')[0].value, 'Blue')
  assert.ok(calls.every(call => call.method === 'POST' && call.path === '/api/drafts/analyze'))
})
