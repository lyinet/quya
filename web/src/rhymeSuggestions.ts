import type { Section } from './drafts'
import { mandarinFinal } from './lyricFinals'
import { englishWords, mandarinWords, parts } from './rhymeWords'
import type { Part } from './rhymeWords'

export interface RhymeTarget {
  section: Section
  line: number
  word: string
  start: number
  end: number
  selectionStart: number
}
export interface RhymeWord { word: string, part: Part }

const english = /^[A-Za-z]+(?:['’][A-Za-z]+)*$/
const chinese = /^\p{Script=Han}+$/u

// Textareas expose UTF-16 offsets after collapsing CRLF. Only translate the
// chosen offsets. Slicing the original string preserves every separator.
export function rhymeTarget(section: Section, start: number, end: number): RhymeTarget | undefined {
  const raw = section.text
  const text = raw.replace(/\r\n?/g, '\n')
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > text.length) return
  const lineStart = text.slice(0, start).lastIndexOf('\n') + 1
  let word: string
  if (start === end) {
    const next = text.indexOf('\n', start)
    const line = text.slice(lineStart, next < 0 ? text.length : next)
    const last = [...line.matchAll(/[A-Za-z]+(?:['’][A-Za-z]+)*|[\p{L}\p{N}]/gu)].at(-1)
    if (!last) return
    start = lineStart + last.index
    word = last[0]
  } else {
    const selected = text.slice(start, end)
    if (selected.includes('\n')) return
    word = selected.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    if (!word) return
    start += selected.indexOf(word)
    // Selecting only the final letter of an English word still targets the
    // complete word. Do not leave an English prefix attached to its replacement.
    if (english.test(word)) {
      const before = text.slice(lineStart, start).match(/[A-Za-z]+(?:['’][A-Za-z]+)*['’]?$/)?.[0] ?? ''
      const after = text.slice(start + word.length).match(/^['’]?[A-Za-z]+(?:['’][A-Za-z]+)*/)?.[0] ?? ''
      start -= before.length
      word = before + word + after
    }
  }
  if (!chinese.test(word) && !english.test(word)) return
  const line = text.slice(0, start).split('\n').length
  let offset = start
  for (let i = 0; i < offset; i++) {
    if (raw[i] === '\r' && raw[i + 1] === '\n') {
      offset++
      i++
    }
  }
  return { section, word, line, start: offset, end: offset + word.length, selectionStart: start }
}

// Same approximate spelling rule as server/src/lyric_analysis/sounds.rs.
// Keep English and Mandarin families in separate dictionaries (e.g. "an").
const exceptions = new Map([
  ['you too do through two who', 'oo'], ['me he we be she', 'ee'], ['my by i eye', 'y'],
  ['move prove', 'oove'], ['one done none son won', 'un'],
].flatMap(([tokens, family]) => tokens.split(' ').map(token => [token, family] as const)))
const spellings = new Map(Object.entries({
  ite: 'ight', ime: 'ime', yme: 'ime', ue: 'oo', ew: 'oo', ea: 'ee', ay: 'ay', ey: 'ay', igh: 'y', ie: 'y',
}))

function englishFinal(word: string) {
  const token = word.toLowerCase().replace(/['’]/g, '')
  const special = exceptions.get(token)
  if (special) return special
  const vowelStart = (s: string) => [...s.replace(/^y/, '-').matchAll(/[aeiouy]+/g)].at(-1)?.index
  let stem = token
  if (token.endsWith('ed') && vowelStart(token.slice(0, -2)) !== undefined) stem = token.slice(0, -2)
  else if (token.length > 2 && /[^aeiouy]e$/.test(token) && !/[^aeiouy]le$/.test(token) &&
    vowelStart(token.slice(0, -1)) !== undefined) stem = token.slice(0, -1)
  const start = vowelStart(stem)
  if (start === undefined) return
  const ending = token.slice(start)
  return spellings.get(ending) ?? ending
}

export function rhymeFamily(word: string) {
  if (english.test(word)) return englishFinal(word)
  if (chinese.test(word)) return mandarinFinal([...word].at(-1)!)
}

function matchCase(word: string, source: string) {
  if (source.length > 1 && source === source.toUpperCase()) return word.toUpperCase()
  return /^[A-Z]/.test(source) ? word[0].toUpperCase() + word.slice(1) : word
}

export function rhymesFor(word: string, traditional = false) {
  const latin = english.test(word)
  const dictionary = latin ? englishWords : mandarinWords
  const family = rhymeFamily(word)
  if (!family || !Object.hasOwn(dictionary, family)) return
  const nearFamily = dictionary[family].near
  function words(key: string) {
    const result: RhymeWord[] = []
    for (const part of parts) {
      for (const entry of dictionary[key][part]?.split(' ') ?? []) {
        const [simple, full] = entry.split('/')
        if (simple.toLowerCase() === word.toLowerCase() || full === word) continue
        const display = latin ? matchCase(simple, word) : traditional && full ? full : simple
        result.push({ word: display, part })
      }
    }
    return latin ? result : result.sort((a, b) =>
      Math.abs(a.word.length - word.length) - Math.abs(b.word.length - word.length))
  }
  return { family, nearFamily, exact: words(family), near: words(nearFamily) }
}

export function replaceRhyme(sections: Section[], index: number, target: RhymeTarget, replacement: string) {
  const section = sections[index]
  if (!section || section !== target.section || section.text.slice(target.start, target.end) !== target.word ||
      !replacement || replacement === target.word || /[\r\n\0]/.test(replacement)) return
  const text = section.text.slice(0, target.start) + replacement + section.text.slice(target.end)
  if ([...text].length > 4000) return
  return sections.map((s, i) => i === index ? { ...s, text } : s)
}
