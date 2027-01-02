import assert from 'node:assert/strict'
import { act, DraftEditor, h, Locale, mount } from './render.mjs'
import { alignSections } from '../../src/alignment.ts'

// Scope the chart's SVG support to tests that open the energy panel.
export function enableDraftSvg(t) {
  const { document } = globalThis
  const create = document.createElementNS
  document.createElementNS = (namespaceURI, name) => Object.assign(document.createElement(name), { namespaceURI })
  t.after(() => { document.createElementNS = create })
}

export function editor(t, sections, lang = 'en', tracks = {}) {
  const view = mount(t)
  const calls = []
  const routes = []
  const source = { session_id: 'session', direction: { title: 'Fixture', genre: 'folk' } }
  let draft = {
    ...source, id: 'draft', project_id: 'project', song_id: 'song', version_id: 'version', version_number: 1,
    revision: 7, song_title: 'Synthetic', project_name: 'Test', generation_id: null, reuse: null, sections, ...tracks,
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
    const settings = Object.hasOwn(data, 'alignment') ? data.alignment : target.alignment?.settings
    draft = {
      ...target, sections: data.sections, melody: data.melody ?? target.melody ?? [], revision: data.revision + 1,
      alignment: settings ? alignSections(data.sections, settings) : null,
    }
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
