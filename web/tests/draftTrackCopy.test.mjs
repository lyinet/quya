import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { alignmentCopy } from '../src/alignmentCopy.ts'
import { chordFitCopy } from '../src/chordFitCopy.ts'
import { draftHistoryCopy } from '../src/draftHistoryCopy.ts'
import { generationHistoryLanguages, generationLanguage } from '../src/generations.ts'
import { language } from '../src/language.ts'
import { pianoRollCopy } from '../src/pianoRollCopy.ts'
import { rhymeCopy } from '../src/rhymeCopy.ts'

const locales = ['en', 'zh', 'zh-Hant']
const placeholders = text => (text.match(/\{\w+\}/g) ?? []).sort()

test('draft track controls default to English and all three locales keep their keys and placeholders', () => {
  assert.deepEqual(generationHistoryLanguages.map(generationLanguage), locales)
  for (const preference of [null, 'unknown', 'en']) {
    const lang = generationLanguage(language(preference))
    assert.equal(pianoRollCopy[lang].title, 'Melody · Piano roll')
    assert.equal(alignmentCopy[lang].add, 'Add bar & syllable alignment')
    assert.equal(chordFitCopy[lang].title, 'Chord & melody fit')
    assert.equal(draftHistoryCopy[lang].title, 'Draft branches')
  }
  for (const copy of [pianoRollCopy, alignmentCopy, chordFitCopy, draftHistoryCopy]) {
    assert.deepEqual(Object.keys(copy).sort(), locales)
    for (const lang of locales) {
      assert.deepEqual(Object.keys(copy[lang]).sort(), Object.keys(copy.en).sort())
      for (const [key, text] of Object.entries(copy[lang])) {
        assert.ok(text.trim(), lang + '.' + key)
        assert.deepEqual(placeholders(text), placeholders(copy.en[key]), lang + '.' + key)
        if (lang !== 'en') assert.match(text, /\p{Script=Han}/u, lang + '.' + key)
      }
    }
  }
  for (const lang of locales) {
    for (const key of ['insert', 'trim']) assert.deepEqual(placeholders(alignmentCopy[lang][key]), ['{n}'])
    assert.match(rhymeCopy[lang].pending, /melody and alignment|旋律和对齐|旋律和對齊/)
  }
})

// Stop before the next README section. Keep each language and guide separate
// so a matching label in another guide cannot hide an omission.
async function draftDocs(path) {
  const lines = createInterface({ input: createReadStream(new URL('../../' + path, import.meta.url)) })
  const found = new Map()
  for await (const line of lines) {
    if (line.startsWith('### 4.')) break
    const id = line.match(/\(docs\/development\.md#(s11[56]|s12[01])\)/)?.[1]
    if (!id) continue
    const lang = path === 'README.en.md' ? 'en' : line.startsWith('**繁體中文**') ? 'zh-Hant' : 'zh'
    const key = lang + '.' + id
    found.set(key, (found.get(key) ?? '') + line + '\n')
  }
  return found
}

test('the README links reach all four draft guides and use the actual labels in each language', async () => {
  const english = await draftDocs('README.en.md')
  const chinese = await draftDocs('README.md')
  for (const lang of locales) {
    const guide = lang === 'en' ? english : chinese
    const fit = chordFitCopy[lang]
    const history = draftHistoryCopy[lang]
    const entries = {
      s115: [pianoRollCopy[lang].title, pianoRollCopy[lang].snap],
      s116: [alignmentCopy[lang].add, alignmentCopy[lang].meter, alignmentCopy[lang].length, alignmentCopy[lang].flagged],
      s120: [fit.title, fit.outside, fit.offGrid, fit.held, fit.replace, fit.shift, fit.undo],
      s121: [history.title, history.fork, history.switch, history.pickA, history.pickB, history.compare,
        history.lyrics, history.chords, history.melody, history.alignment, history.language],
    }
    for (const [id, labels] of Object.entries(entries)) {
      const section = guide.get(lang + '.' + id)
      assert.ok(section, lang + '.' + id)
      for (const name of labels) assert.ok(section.includes(name), lang + '.' + id + ' ' + name)
    }
  }
  const anchors = []
  const lines = createInterface({ input: createReadStream(new URL('../../docs/development.md', import.meta.url)) })
  for await (const line of lines) {
    if (/^<a id="(?:s11[56]|s12[01])"><\/a>$/.test(line)) anchors.push(line)
    if (anchors.length === 4) break
  }
  assert.deepEqual(anchors, ['s115', 's116', 's120', 's121'].map(id => '<a id="' + id + '"></a>'))
})
