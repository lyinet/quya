import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { alignmentCopy } from '../src/alignmentCopy.ts'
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
  }
  for (const copy of [pianoRollCopy, alignmentCopy]) {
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

// Restrict the documentation check to the draft section and the two development anchors.
async function draftDocs(path) {
  const lines = createInterface({ input: createReadStream(new URL('../../' + path, import.meta.url)) })
  const found = []
  for await (const line of lines) {
    if (line.startsWith('### 4.')) break
    if (line.includes('#s115)') || line.includes('#s116)')) found.push(line)
  }
  return found.join('\n')
}

test('the README links reach both draft guides and use the actual labels in all three languages', async () => {
  const english = await draftDocs('README.en.md')
  const chinese = await draftDocs('README.md')
  for (const lang of locales) {
    const guide = lang === 'en' ? english : chinese
    for (const name of [pianoRollCopy[lang].title, pianoRollCopy[lang].snap, alignmentCopy[lang].add,
      alignmentCopy[lang].meter, alignmentCopy[lang].length, alignmentCopy[lang].flagged]) {
      assert.ok(guide.includes(name), name)
    }
    for (const id of ['s115', 's116']) assert.ok(guide.includes('docs/development.md#' + id + ')'))
  }
  const anchors = []
  const lines = createInterface({ input: createReadStream(new URL('../../docs/development.md', import.meta.url)) })
  for await (const line of lines) {
    if (/^<a id="s11[56]"><\/a>$/.test(line)) anchors.push(line)
    if (anchors.length === 2) break
  }
  assert.deepEqual(anchors, ['<a id="s115"></a>', '<a id="s116"></a>'])
})
