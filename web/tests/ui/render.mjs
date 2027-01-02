// Run the real React tree against a small in-memory document. No browser, HTTP or storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
export const { act, createElement: h, StrictMode } = require('react')
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// This suite runs in its own Node process. Only compile the local components it imports.
for (const extension of ['.ts', '.tsx']) {
  require.extensions[extension] = (module, fileName) => {
    const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
    module._compile(ts.transpileModule(readFileSync(fileName, 'utf8'), { fileName, compilerOptions }).outputText, fileName)
  }
}
require.extensions['.css'] = () => {}

class Element {
  childNodes = []
  attributes = {}
  listeners = {}
  style = { setProperty(key, value) { this[key] = value } }
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  text = ''
  constructor(name, ownerDocument, nodeType = 1) {
    this.tagName = this.nodeName = name.toUpperCase()
    this.ownerDocument = ownerDocument
    this.nodeType = nodeType
  }
  get options() { return this.childNodes }
  get firstChild() { return this.childNodes[0] ?? null }
  get lastChild() { return this.childNodes.at(-1) ?? null }
  get textContent() { return this.nodeValue ?? this.text + this.childNodes.map(child => child.textContent).join('') }
  set textContent(value) { this.text = value; this.childNodes = [] }
  appendChild(child) { this.insertBefore(child, null) }
  insertBefore(child, before) {
    child.parentNode?.removeChild(child)
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child)
    child.parentNode = this
  }
  removeChild(child) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
  }
  setAttribute(key, value) { this.attributes[key] = String(value) }
  getAttribute(key) { return this.attributes[key] ?? null }
  removeAttribute(key) {
    delete this.attributes[key]
    if (key === 'src') this.src = ''
  }
  showModal() { this.setAttribute('open', '') }
  close() { this.removeAttribute('open') }
  get currentSrc() { return this.src }
  pause() { this.paused = true }
  async play() { this.paused = false }
  load() {}
  focus() { this.ownerDocument.activeElement = this }
  closest(tag) { return this.tagName === tag.toUpperCase() ? this : this.parentNode?.closest(tag) }
  querySelectorAll(tag) { return this.findAll(tag.toUpperCase()) }
  addEventListener(type, listener, capture) { if (!capture) this.listeners[type] = listener }
  removeEventListener(type) { delete this.listeners[type] }
  emit(type, details = {}) {
    const event = { type, target: this, ...details, preventDefault() { this.defaultPrevented = true } }
    this.listeners[type]?.(event)
    for (let parent = this.parentNode; parent; parent = parent.parentNode) parent.listeners[type]?.(event)
    return event
  }
  findAll(tag) {
    return [...(!tag || this.tagName === tag ? [this] : []), ...this.childNodes.flatMap(child => child.findAll(tag))]
  }
}

const document = globalThis.document = new Element('#document', null, 9)
// Advertise standard input events so React handles keydown without the legacy IE polyfill.
document.oninput = null
document.createElement = name => new Element(name, document)
document.createTextNode = text => Object.assign(new Element('#text', document, 3), { nodeValue: text })
document.documentElement = document.createElement('html')
document.activeElement = document.body = document.createElement('body')
globalThis.window = document.defaultView = {
  document, HTMLIFrameElement: class {}, HTMLElement: Element, addEventListener() {}, removeEventListener() {},
}
const { createRoot } = require('react-dom/client')
export const { renderToStaticMarkup } = require('react-dom/server')
export const { Locale } = require('../../src/locale')
export const { LyricLines } = require('../../src/LyricComparison')
export const { useWorkspaceApi, RequestError } = require('../../src/WorkspaceApi')
export const { GenerationPanel } = require('../../src/GenerationPanel')
export const { ProfileAccount } = require('../../src/ProviderProfiles')
export const { DraftEditor, DraftSpace } = require('../../src/DraftSpace')
export const { ProjectLibrary } = require('../../src/ProjectLibrary')
export const { VersionTree } = require('../../src/VersionTree')

export function mount(t) {
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(() => act(async () => root.unmount()))
  const render = view => act(async () => root.render(h(StrictMode, null, view)))
  const button = name => {
    // showModal makes the rest of the document inert.
    const scope = container.findAll('DIALOG').find(el => el.getAttribute('open') !== null) ?? container
    const found = scope.findAll('BUTTON').find(el => el.getAttribute('aria-label') === name || el.textContent === name)
    assert.ok(found, 'Missing button ' + name)
    return found
  }
  const click = name => act(async () => {
    const target = button(name)
    assert.equal(target.getAttribute('disabled'), null, 'Disabled button ' + name)
    target.emit('click')
  })
  return { container, render, button, click }
}
