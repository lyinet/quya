import assert from 'node:assert/strict'
import test from 'node:test'
import { act, DraftEditor, h, Locale, mount } from './render.mjs'

// The in-memory DOM does not reflect defaultValue into value on first mount.
const fieldText = field => field.value ?? field.defaultValue

function editor(t, sections, lang = 'en') {
  const view = mount(t)
  const calls = []
  const routes = []
  const source = { session_id: 'session', direction: { title: 'Fixture', genre: 'folk' } }
  let draft = {
    ...source, id: 'draft', project_id: 'project', song_id: 'song', version_id: 'version', version_number: 1,
    revision: 7, song_title: 'Synthetic', project_name: 'Test', generation_id: null, reuse: null, sections,
  }
  const state = { analyze: assert.fail, failSave: false }
  async function api(path, { signal, method, body } = {}) {
    if (!method) {
      if (path === '/api/generations/queue') return { queued_count: 0, queue_version: 0 }
      if (path === '/api/providers/status') return { revision: 1, providers: [] }
      return []
    }
    const data = JSON.parse(body)
    calls.push({ path, method, signal, data })
    if (path === '/api/drafts/analyze') return state.analyze()
    if (state.failSave) throw new TypeError('offline')
    // The server echoes the stable draft ID from the PUT path, including on creation.
    const target = { ...draft, id: path.slice('/api/drafts/'.length) }
    if (state.saveResponse) return state.saveResponse(target, data)
    draft = { ...target, sections: data.sections, revision: data.revision + 1 }
    return draft
  }
  const render = () => view.render(h(Locale.Provider, { value: lang }, h(DraftEditor, {
    api, navigate: path => routes.push(path), ...sections ? { draft } : { source, back: assert.fail },
  })))
  const fields = () => view.container.findAll('TEXTAREA')
  const select = label => {
    const input = view.container.findAll('SELECT').find(el => el.getAttribute('aria-label') === label)
    assert.ok(input, label)
    return input
  }
  const choose = (label, value) => act(async () => {
    const input = select(label)
    assert.ok(input.options.some(option => option.getAttribute('value') === value), value)
    input.value = value
    input.emit('change')
  })
  const edit = (index, value) => act(async () => {
    fields()[index].value = value
    fields()[index].emit('input')
  })
  const save = (name = 'Save draft') => act(async () => {
    const button = view.button(name)
    assert.equal(button.getAttribute('disabled'), null)
    assert.ok(button.closest('FORM').emit('submit').defaultPrevented)
  })
  return { ...view, calls, state, routes, render, fields, select, choose, edit, save, close: () => view.render(null) }
}

test('lyric structure previews, duplicates, reorders, analyzes the new positions and saves successive revisions', async t => {
  const chorus = { kind: 'chorus', text: 'Echo' }
  const verse = { kind: 'verse', text: '🌙 Dawn\n\nHere' }
  const { render, calls, state, container, button, click, edit, fields, choose, save } = editor(t, [chorus, verse])
  await render()
  assert.match(container.textContent, /Saved · Revision 7/)
  await choose('Structure template', 'alternating')
  assert.match(container.textContent, /Preview · Verse → Chorus → Verse → Chorus/)
  assert.match(container.textContent, /Missing choruses copy the last nonempty chorus/)
  assert.match(container.textContent, /New chorus copies 1 · Blank sections 1/)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  assert.equal(button('Duplicate section 2').getAttribute('type'), 'button')
  await click('Duplicate section 2')
  assert.deepEqual(fields().map(fieldText), ['Echo', verse.text, verse.text])
  await edit(2, 'River')
  const movedField = fields()[2]
  const moveControl = button('Move up 3')
  await click('Move up 3')
  assert.deepEqual(fields().map(fieldText), ['Echo', 'River', verse.text])
  assert.ok(movedField === fields()[1] && moveControl === button('Move up 2'),
    'The textarea and keyboard move control must follow their own section')
  assert.match(container.textContent, /New chorus copies 1 · Blank sections 0/)
  assert.equal(calls.length, 0)
  const pending = Promise.withResolvers()
  state.analyze = () => pending.promise
  await click('Analyze lyrics')
  await click('Apply template')
  assert.equal(calls[0].signal.aborted, true)
  await act(async () => pending.resolve(null))
  const expected = [{ kind: 'verse', text: 'River' }, chorus, verse, chorus]
  const texts = expected.map(s => s.text)
  assert.deepEqual(fields().map(fieldText), texts)
  assert.ok(movedField === fields()[0], 'The template must keep the original verse editor')
  await click('Go to section 2 · Chorus')
  assert.equal(container.ownerDocument.activeElement, fields()[1])
  state.analyze = () => ({
    lines: [[1, 1, 'River'], [2, 1, 'Echo'], [3, 1, 'Dawn'], [3, 3, 'Here'], [4, 1, 'Echo']]
      .map(([section, line, ending]) => ({
        section, line, ending, characters: ending.length, syllables: 1, group: null, rhyme: null,
      })),
    regularity: 100, typical_syllables: 1, suggestions: [{ kind: 'repeat', line_index: 4, reference_index: 1 }],
  })
  await click('Analyze lyrics')
  assert.deepEqual(calls[1].data, { sections: texts })
  assert.match(container.textContent, /4\.1 Repeats 2\.1/)
  let selection
  fields()[2].setSelectionRange = (start, end) => { selection = [start, end] }
  await click('Go to lyric line 3.3')
  assert.equal(container.ownerDocument.activeElement, fields()[2])
  assert.deepEqual(selection, [verse.text.indexOf('Here'), verse.text.length])
  await choose('Structure template', 'alternating')
  assert.notEqual(button('Apply template').getAttribute('disabled'), null)
  assert.match(container.textContent, /already follows the template/)
  await save()
  assert.equal(calls[2].method, 'PUT')
  assert.equal(calls[2].path, '/api/drafts/draft')
  assert.deepEqual(calls[2].data, { revision: 7, sections: expected })
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  await click('Duplicate section 4')
  assert.doesNotMatch(container.textContent, /Rhythm regularity/)
  await edit(4, 'After')
  await choose('Section type 5', 'outro')
  await save()
  assert.deepEqual(calls[3].data, { revision: 8, sections: [...expected, { kind: 'outro', text: 'After' }] })
  assert.match(container.textContent, /Saved · Revision 9/)
  assert.equal(chorus.text, 'Echo')
})

test('lyric structure supports both Chinese scripts, blank slots and the first save from a new draft', async t => {
  const { render, button, click, choose, select, fields, edit, container, calls, routes, save } = editor(t, null, 'zh')
  await render()
  await edit(0, '雲')
  await choose('结构模板', 'pop')
  assert.match(container.textContent, /预览 · 主歌 → 预副歌 → 副歌.*桥段 → 副歌/)
  assert.match(container.textContent, /若前面有非空副歌，就复制最近的一段/)
  await choose('歌词编辑器语言', 'zh-TW')
  assert.match(container.textContent, /預覽 · 主歌 → 預副歌 → 副歌.*橋段 → 副歌/)
  assert.match(container.textContent, /若前面有非空副歌，就複製最近的一段/)
  assert.ok(button('分析歌詞'))
  await choose('結構範本', 'aaba')
  await click('套用範本')
  assert.equal(select('段落類型 3').options.find(option => option.getAttribute('value') === 'bridge').textContent, '橋段')
  assert.deepEqual(fields().map(fieldText), ['雲', '', '', ''])
  await act(async () => {
    const name = container.findAll('INPUT').find(el => el.getAttribute('placeholder') === '输入项目名称')
    name.type = 'text'
    name.value = 'Synthetic'
    name.emit('input')
  })
  assert.notEqual(button('儲存草稿').getAttribute('disabled'), null)
  await click('跳到段落 3 · 橋段 · 待編輯')
  assert.equal(container.ownerDocument.activeElement, fields()[2])
  await edit(1, '霧')
  await edit(2, '光')
  await edit(3, '雪')
  await click('複製段落 3')
  await click('下移 4')
  await click('刪除段落 5')
  await click('＋ 新增段落')
  await choose('段落類型 5', 'outro')
  await edit(4, '山')
  await save('儲存草稿')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'PUT')
  assert.deepEqual(calls[0].data, {
    revision: 0, start: {
      project_name: 'Synthetic', song_title: 'Fixture', session_id: 'session', direction: { title: 'Fixture', genre: 'folk' },
    },
    sections: [
      { kind: 'verse', text: '雲' }, { kind: 'verse', text: '霧' }, { kind: 'bridge', text: '光' },
      { kind: 'verse', text: '雪' }, { kind: 'outro', text: '山' },
    ],
  })
  assert.deepEqual(routes, [calls[0].path.slice('/api'.length)])
})

test('lyric structure blocks overflow without dirtying the draft and keeps all edits after a failed save', async t => {
  const sections = Array.from({ length: 32 }, (_, i) => ({ kind: 'verse', text: 'Fixture ' + i }))
  const { render, choose, button, click, fields, state, calls, container, save } = editor(t, sections)
  await render()
  await choose('Structure template', 'alternating')
  assert.match(container.textContent, /needs 34 sections.*limit is 32/)
  for (const name of ['Apply template', '＋ Add section', 'Duplicate section 32', 'Save draft']) {
    assert.notEqual(button(name).getAttribute('disabled'), null)
  }
  await choose('Lyric editor language', 'zh')
  assert.match(container.textContent, /需要 34 段，超过 32 段上限/)
  await choose('歌词编辑器语言', 'zh-TW')
  assert.match(container.textContent, /需要 34 段，超過 32 段上限/)
  await choose('歌詞編輯器語言', 'en')
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  assert.deepEqual(fields().map(fieldText), sections.map(s => s.text))
  await click('Move down 1')
  state.failSave = true
  await save()
  assert.match(container.textContent, /Unsaved changes · Revision 7/)
  assert.equal(fields()[0].value, 'Fixture 1')
  assert.ok(container.findAll('P').some(el => el.getAttribute('role') === 'alert'))
  state.failSave = false
  await save()
  assert.deepEqual(calls[1].data, calls[0].data)
  assert.equal(calls[1].data.revision, 7)
  assert.match(container.textContent, /Saved · Revision 8/)
})

test('rhyme replacement keeps edits retryable when a successful PUT returns a stale or unrelated snapshot', async t => {
  const verse = { kind: 'verse', text: 'Light!\n\nOther' }
  const chorus = { kind: 'chorus', text: 'Echo' }
  const { render, fields, state, edit, click, calls, button, container, save, choose } = editor(t, [verse, chorus])
  await render()
  await edit(1, 'Pending edit')
  fields()[0].selectionStart = fields()[0].selectionEnd = 0
  await click('Find rhymes 1')
  state.saveResponse = old => old
  await click('Replace and save with Night · Noun')
  const sections = [{ ...verse, text: 'Night!\n\nOther' }, { ...chorus, text: 'Pending edit' }]
  assert.deepEqual(calls[0].data, { revision: 7, sections })
  assert.deepEqual(fields().map(fieldText), sections.map(s => s.text))
  assert.equal(button('Save draft').getAttribute('disabled'), null,
    'A stale PUT response must not mark the local rhyme replacement as saved')
  assert.match(container.textContent, /Unsaved changes · Revision 7/)
  assert.match(container.textContent, /Could not confirm the saved lyrics/)
  await choose('Lyric editor language', 'zh')
  assert.match(container.textContent, /无法确认已保存的歌词/)
  await choose('歌词编辑器语言', 'zh-TW')
  assert.match(container.textContent, /無法確認已儲存的歌詞/)
  await choose('歌詞編輯器語言', 'en')
  for (const override of [
    { id: 'other' }, { song_id: 'other' }, { version_id: 'other' }, { project_id: 'other' },
    { sections: [verse, chorus] }, { sections: [sections[1], sections[0]] },
    { sections: [{ ...sections[0], kind: 'bridge' }, sections[1]] },
    { revision: 7 }, { revision: 6 }, { revision: 8.5 },
  ]) {
    state.saveResponse = old => ({ ...old, revision: 8, sections, ...override })
    await save()
    assert.match(container.textContent, /Unsaved changes · Revision 7/)
    assert.deepEqual(calls.at(-1).data, calls[0].data)
  }
  state.saveResponse = undefined
  await save()
  assert.deepEqual(calls.at(-1).data, calls[0].data)
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.doesNotMatch(container.textContent, /Could not confirm the saved lyrics/)
})

test('rhyme replacement back to the saved text accepts an unchanged revision from an idempotent save', async t => {
  const { render, fields, edit, click, calls, state, button, container } = editor(t, [{ kind: 'verse', text: 'Night' }])
  await render()
  await edit(0, 'Light')
  fields()[0].selectionStart = fields()[0].selectionEnd = 0
  state.saveResponse = old => old
  await click('Find rhymes 1')
  await click('Replace and save with Night · Noun')
  assert.deepEqual(calls[0].data, { revision: 7, sections: [{ kind: 'verse', text: 'Night' }] })
  assert.match(container.textContent, /Saved · Revision 7/)
  assert.notEqual(button('Save draft').getAttribute('disabled'), null)
  const paper = container.findAll('SECTION').find(el => el.getAttribute('class') === 'draft-paper')
  assert.equal(paper.findAll('P').some(el => el.getAttribute('role') === 'alert'), false)
})

test('chord editor rejects invalid input, reorders, transposes and reopens saved section progressions', async t => {
  const verse = { kind: 'verse', text: 'One' }
  const chorus = { kind: 'chorus', text: 'Two' }
  const { render, close, calls, container, click, choose, save, button, state } = editor(t, [verse, chorus])
  const type = value => act(async () => {
    const field = container.findAll('INPUT').find(el => el.getAttribute('aria-label') === 'Custom chord 1')
    field.type = 'text'
    field.value = value
    field.emit('input')
  })
  await render()
  await type('H#')
  assert.match(container.textContent, /Enter one chord at a time/)
  assert.match(container.textContent, /Enter one chord/)
  for (const action of ['Save draft', 'Add chord 1', '＋ Up one semitone']) {
    assert.notEqual(button(action).getAttribute('disabled'), null)
  }
  await choose('Lyric editor language', 'zh')
  assert.match(container.textContent, /请输入一个和弦/)
  assert.match(container.textContent, /保存草稿以保留修改/)
  await choose('歌词编辑器语言', 'zh-TW')
  assert.match(container.textContent, /請輸入一個和弦/)
  assert.match(container.textContent, /儲存草稿以保留修改/)
  await choose('加入常用和弦 2', 'Am')
  await choose('歌詞編輯器語言', 'en')
  await type('  Bbmaj7/D ')
  await click('Add chord 1')
  await choose('Add a common chord 1', 'F#m')
  await choose('Add a common chord 1', 'G')
  await click('Move chord earlier 1.2 · F#m')
  await click('Remove chord 1.3 · G')
  await click('＋ Up one semitone')
  assert.ok(button('Move chord later 1.1 · Gm'))
  assert.ok(button('Remove chord 1.2 · Bmaj7/D#'))
  assert.ok(button('Remove chord 2.1 · A#m'))
  await click('Move down 1')
  assert.equal(calls.length, 0)
  const sections = [{ ...chorus, chords: ['A#m'] }, { ...verse, chords: ['Gm', 'Bmaj7/D#'] }]
  state.saveResponse = old => ({ ...old, revision: 8, sections: [chorus, verse] })
  await save()
  assert.deepEqual(calls[0].data, { revision: 7, sections })
  assert.match(container.textContent, /Could not confirm the saved lyrics/)
  state.saveResponse = undefined
  await save()
  await close()
  await render()
  assert.match(container.textContent, /Saved · Revision 8/)
  assert.ok(button('Remove chord 2.2 · Bmaj7/D#'))
  await click('− Down one semitone')
  await click('Remove chord 1.1 · Am')
  state.saveResponse = (old, data) => ({ ...old, revision: 9, sections: [chorus, data.sections[1]] })
  await save()
  assert.deepEqual(calls.at(-1).data, {
    revision: 8, sections: [{ ...chorus, chords: [] }, { ...verse, chords: ['Gbm', 'Bbmaj7/D'] }],
  })
  assert.match(container.textContent, /Saved · Revision 9/)
})

test('chord editor confirms the first save before leaving a new draft', async t => {
  const { render, edit, choose, save, state, container, routes, calls } = editor(t, null)
  await render()
  await edit(0, 'Synthetic first line')
  await act(async () => {
    const field = container.findAll('INPUT').find(el => el.getAttribute('placeholder') === 'Name this project')
    field.type = 'text'
    field.value = 'Synthetic'
    field.emit('input')
  })
  await choose('Add a common chord 1', 'Dm')
  state.saveResponse = old => ({ ...old, revision: 1, sections: [{ kind: 'verse', text: 'Synthetic first line' }] })
  await save()
  assert.deepEqual(routes, [])
  assert.match(container.textContent, /Could not confirm/)
  // An unrelated draft can have exactly the same lyrics, chords and revision.
  state.saveResponse = (target, data) => ({
    ...target, id: '00000000-0000-4000-8000-000000000002', revision: 1, sections: data.sections,
  })
  await save()
  assert.deepEqual(routes, [], 'A matching chord snapshot from another draft must not navigate away')
  assert.match(container.textContent, /Could not confirm/)
  assert.ok(container.findAll('BUTTON').some(b => b.getAttribute('aria-label') === 'Remove chord 1.1 · Dm'))
  state.saveResponse = undefined
  await save()
  assert.equal(calls[0].data.revision, 0)
  assert.deepEqual(calls[0].data.sections[0].chords, ['Dm'])
  assert.equal(calls.length, 3)
  for (const retry of calls.slice(1)) {
    assert.equal(retry.path, calls[0].path)
    assert.deepEqual(retry.data, calls[0].data)
  }
  assert.deepEqual(routes, [calls[0].path.slice('/api'.length)])
})
