import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import './render.mjs'
import { mandarinFinal } from '../../src/lyricFinals.ts'
import { rhymeCopy } from '../../src/rhymeCopy.ts'
import { englishWords, mandarinWords, parts } from '../../src/rhymeWords.ts'

const require = createRequire(import.meta.url)
const { rhymeFamily, rhymesFor, rhymeTarget, replaceRhyme } = require('../../src/rhymeSuggestions.ts')
const read = name => readFileSync(new URL('../../../server/src/lyric_analysis/' + name, import.meta.url), 'utf8')

test('local Mandarin index matches every reading and gap in the lyric analyzer', () => {
  const table = new Map()
  for (const row of read('finals.txt').trim().split('\n')) {
    const [family, chars] = row.split(' ')
    for (const char of chars) table.set(char, family)
  }
  assert.deepEqual(new Set(Object.keys(mandarinWords)), new Set(table.values()))
  for (let i = 0x3400; i < 0xa000; i++) {
    const char = String.fromCharCode(i)
    assert.equal(mandarinFinal(char), table.get(char), char)
  }
  assert.equal(mandarinFinal('🌙'), undefined)
})

test('all local words have a part of speech, match their family and link to a distinct near family', () => {
  for (const bank of [englishWords, mandarinWords]) {
    const seen = new Set()
    for (const [key, family] of Object.entries(bank)) {
      assert.ok(Object.hasOwn(bank, family.near), key)
      assert.notEqual(key, family.near)
      for (const pos of parts) {
        for (const item of family[pos]?.split(' ') ?? []) {
          for (const variant of item.split('/')) {
            assert.equal(rhymeFamily(variant), key, variant)
            assert.ok(!seen.has(variant), variant)
            seen.add(variant)
            const result = rhymesFor(variant)
            for (const [label, expected] of [['exact', key], ['near', family.near]]) {
              assert.ok(result[label].length > 0, variant + label)
              for (const alt of result[label]) {
                assert.ok(parts.includes(alt.part))
                assert.equal(rhymeFamily(alt.word), expected)
                assert.ok(!item.split('/').includes(alt.word))
              }
            }
          }
        }
      }
    }
  }
  for (const lang of ['zh', 'zh-Hant']) {
    assert.deepEqual(Object.keys(rhymeCopy[lang]).sort(), Object.keys(rhymeCopy.en).sort())
    for (const [key, value] of Object.entries(rhymeCopy[lang])) assert.match(value, /\p{Script=Han}/u, key)
  }
})

test('line endings agree with the shared analysis fixture across punctuation, casing and empty lines', () => {
  const { sections, report } = JSON.parse(read('example.json'))
  for (const { section, line, ending, rhyme } of report.lines) {
    const text = sections[section - 1]
    const start = text.replace(/\r\n?/g, '\n').split('\n').slice(0, line - 1).reduce((n, row) => n + row.length + 1, 0)
    const target = rhymeTarget({ text }, start, start)
    assert.equal(target.word, ending)
    assert.equal(target.line, line)
    assert.equal(rhymesFor(target.word).family, rhyme)
  }
  for (const [word, key] of [['天光', 'ang'], ['雨', 'ü'], ['夢', 'eng'], ['行', 'ing'], ['You', 'oo'],
    ['KITE', 'ight'], ['eye', 'y'], ['high', 'y'], ['sky', 'y'], ['Rhyme', 'ime'], ['painted', 'ainted'],
    ['Walked', 'alked'], ['bloomed', 'oomed'], ['red', 'ed'], ['one', 'un'], ['move', 'oove']]) {
    assert.equal(rhymeFamily(word), key, word)
  }
  assert.ok(rhymesFor('LIGHT').exact.some(w => w.word === 'NIGHT' && w.part === 'noun'))
  assert.ok(rhymesFor('Blue').exact.some(w => w.word === 'True' && w.part === 'adjective'))
  assert.ok(rhymesFor('光', true).exact.some(w => w.word === '遠方'))
  assert.ok(rhymesFor('光').exact.some(w => w.word === '远方'))
  assert.ok(rhymesFor('plan').exact.every(w => /^[a-z]+$/.test(w.word)))
  assert.ok(rhymesFor('山').exact.every(w => /^\p{Script=Han}+$/u.test(w.word)))
})

test('a selection replaces only its own range and preserves mixed separators, blank lines, padding and siblings', () => {
  const text = '🌙\r\n\r\n  月光，月光。  \nEcho\r\n'
  const normalized = text.replaceAll('\r\n', '\n')
  const section = Object.freeze({ kind: 'chorus', text })
  const tail = Object.freeze({ kind: 'outro', text: '月光' })
  const sections = Object.freeze([tail, section, tail])
  const start = normalized.lastIndexOf('月光')
  const selected = rhymeTarget(section, start, start + 4)
  assert.deepEqual([selected.word, selected.line, selected.selectionStart], ['月光', 3, start])
  const replaced = replaceRhyme(sections, 1, selected, '远方')
  assert.equal(replaced[0], tail)
  assert.equal(replaced[2], tail)
  assert.deepEqual(replaced[1], { kind: 'chorus', text: '🌙\r\n\r\n  月光，远方。  \nEcho\r\n' })
  assert.equal(section.text, text)
  const ending = rhymeTarget(section, start, start)
  assert.equal(ending.word, '光')
  assert.equal(ending.start, text.lastIndexOf('光'))
  assert.equal(replaceRhyme(replaced, 1, selected, '星'), undefined)
  assert.equal(replaceRhyme(sections, 0, selected, '星'), undefined)
  for (const bad of ['', '月光', 'x\ny', '\r', '\0']) assert.equal(replaceRhyme(sections, 1, selected, bad), undefined)
})

test('English ranges keep word boundaries, capitalization and punctuation intact', () => {
  const section = { kind: 'verse', text: '🌙 “Blue” Blue…\nLight, night!' }
  const start = section.text.indexOf('Blue')
  for (const [from, to] of [[start, start + 4], [start + 3, start + 4], [start - 1, start + 6]]) {
    const target = rhymeTarget(section, from, to)
    assert.equal(target.word, 'Blue')
    assert.equal(replaceRhyme([section], 0, target, 'True')[0].text, '🌙 “True” Blue…\nLight, night!')
  }
  const last = rhymeTarget(section, section.text.indexOf('Light'), section.text.indexOf('Light'))
  assert.equal(last.word, 'night')
  assert.equal(replaceRhyme([section], 0, last, 'flight')[0].text, '🌙 “Blue” Blue…\nLight, flight!')
})

test('invalid ranges, unknown endings and overflow never alter the source', () => {
  const section = { kind: 'verse', text: '\n\n!\n🌙\nblue sky\n光2' }
  for (const [from, to] of [[0, 0], [1, 1], [2, 2], [4, 4], [7, 15], [7, 16], [17, 17], [-1, 1], [1, 0], [1, 90]]) {
    assert.equal(rhymeTarget(section, from, to), undefined, String(from))
  }
  for (const word of ['123', 'rhythms', '☀', '星 sky', 'constructor']) assert.equal(rhymesFor(word), undefined, word)
  const full = { kind: 'chorus', text: '🙂'.repeat(3999) + '光' }
  const target = rhymeTarget(full, 0, 0)
  assert.equal(replaceRhyme([full], 0, target, '远方'), undefined)
  assert.equal([...replaceRhyme([full], 0, target, '霜')[0].text].length, 4000)
})
