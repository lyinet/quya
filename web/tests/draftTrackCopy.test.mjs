import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { alignmentCopy } from '../src/alignmentCopy.ts'
import { alignmentClinicCopy } from '../src/alignmentClinicCopy.ts'
import { chordFitCopy } from '../src/chordFitCopy.ts'
import { chordVariantCopy } from '../src/chordVariantCopy.ts'
import { sectionEnergyCopy } from '../src/sectionEnergyCopy.ts'
import { draftHistoryCopy } from '../src/draftHistoryCopy.ts'
import { generationHistoryCopy, generationHistoryLanguages, generationLanguage } from '../src/generations.ts'
import { generationTaskCopy } from '../src/generationTaskCopy.ts'
import { language } from '../src/language.ts'
import { melodyVariantCopy } from '../src/melodyVariantCopy.ts'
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
    assert.equal(draftHistoryCopy[lang].merge, 'Merge sections')
    assert.equal(melodyVariantCopy[lang].title, 'Melody variations')
  }
  for (const copy of [pianoRollCopy, alignmentCopy, chordFitCopy, draftHistoryCopy, melodyVariantCopy]) {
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
    const id = line.match(/\(docs\/development\.md#(s11[56]|s12[0156]|s13[0156])\)/)?.[1]
    if (!id) continue
    const lang = path === 'README.en.md' ? 'en' : line.startsWith('**繁體中文**') ? 'zh-Hant' : 'zh'
    const key = lang + '.' + id
    found.set(key, (found.get(key) ?? '') + line + '\n')
  }
  return found
}

async function developerGuides(anchors) {
  const lines = createInterface({ input: createReadStream(new URL('../../docs/development.md', import.meta.url)) })
  const guides = new Map()
  let id
  for await (const line of lines) {
    if (line.startsWith('<a id=')) id = line.match(/^<a id="(s\d+)"><\/a>$/)?.[1]
    if (!anchors.includes(id)) continue
    if (line.startsWith('**Targeted checks')) break
    const label = line.match(/^\*\*(English|简体中文|繁體中文)\*\*/)?.[1]
    if (!label) continue
    const key = label + '.' + id
    guides.set(key, (guides.get(key) ?? '') + line)
  }
  return guides
}

test('generation task center and alignment clinic use English by default and match all three guide translations', async () => {
  const lang = generationLanguage(language(null))
  assert.equal(lang, 'en')
  assert.equal(generationTaskCopy[lang].title, 'Generation task center')
  assert.equal(alignmentClinicCopy[lang].title, 'Lyric–melody alignment clinic')
  const en = await draftDocs('README.en.md')
  const zh = await draftDocs('README.md')
  const guides = await developerGuides(['s135', 's136'])
  for (const [i, locale] of locales.entries()) {
    const readme = locale === 'en' ? en : zh
    const name = ['English', '简体中文', '繁體中文'][i]
    const tasks = generationTaskCopy[locale]
    const queue = generationHistoryCopy[locale]
    const clinic = alignmentClinicCopy[locale]
    for (const copy of [generationTaskCopy, alignmentClinicCopy]) {
      assert.deepEqual(Object.keys(copy[locale]).sort(), Object.keys(copy.en).sort())
      for (const [key, text] of Object.entries(copy[locale])) {
        assert.ok(text.trim(), locale + ' ' + key)
        assert.deepEqual(placeholders(text), placeholders(copy.en[key]))
      }
    }
    for (const [anchor, shared, controls, terms] of [
      ['s135', [tasks.title, queue.generate, tasks.saveGenerate, queue.retryGeneration, tasks.attach, tasks.undo],
        [queue.cancel, queue.cancelPreview], ['progress_percent', 'snapshot_revision', '/api/generations/{id}/attachment']],
      ['s136', [clinic.title, clinic.split, clinic.merge, clinic.move, clinic.shorten, clinic.preview, clinic.apply, clinic.undo],
        [clinic.syllables, clinic.attacks, clinic.sounding], ['lyricTokens', 'alignmentClinic', '6/8', 'applyClinicFix']],
    ]) {
      const entry = readme.get(locale + '.' + anchor)
      const guide = guides.get(name + '.' + anchor)
      for (const label of [...shared, ...controls]) assert.ok(entry?.includes(label), 'README ' + locale + ' ' + label)
      for (const label of [...shared, ...terms]) assert.ok(guide?.includes(label), 'Guide ' + locale + ' ' + label)
    }
  }
})

test('section energy and chord variations match both READMEs and all three developer guide translations', async () => {
  const lang = generationLanguage(language(null))
  assert.equal(lang, 'en')
  assert.equal(sectionEnergyCopy[lang].title, 'Section energy')
  assert.equal(chordVariantCopy[lang].title, 'Chord variations')
  const en = await draftDocs('README.en.md')
  const zh = await draftDocs('README.md')
  const guides = await developerGuides(['s130', 's131'])
  for (const [i, locale] of locales.entries()) {
    const readme = locale === 'en' ? en : zh
    const languageName = ['English', '简体中文', '繁體中文'][i]
    const a = sectionEnergyCopy[locale]
    const b = chordVariantCopy[locale]
    for (const [anchor, shared, extra, terms] of [
      ['s130', [a.title, a.level, a.density, a.apply, a.undo], [a.curve, a.sparse, a.medium, a.dense],
        ['energy_plan', 'arrangement', 'params.arrangement', '1–5']],
      ['s131', [b.title, b.substitute, b.borrow, b.fit, b.apply, b.undo], [b.seed, b.key, b.generate, b.playCurrent, b.playCandidate],
        ['chordVariant', 'chordFit', '4294967295', 'Web Audio', '120']],
    ]) {
      const entry = readme.get(locale + '.' + anchor)
      const guide = guides.get(languageName + '.' + anchor)
      for (const text of [...shared, ...extra]) assert.ok(entry?.includes(text), 'README ' + locale + ' ' + text)
      for (const text of [...shared, ...terms]) assert.ok(guide?.includes(text), 'Guide ' + locale + ' ' + text)
    }
  }
})

test('the README links reach all six draft guides and use the actual labels in each language', async () => {
  const english = await draftDocs('README.en.md')
  const chinese = await draftDocs('README.md')
  for (const lang of locales) {
    const guide = lang === 'en' ? english : chinese
    const fit = chordFitCopy[lang]
    const history = draftHistoryCopy[lang]
    const variation = melodyVariantCopy[lang]
    const entries = {
      s115: [pianoRollCopy[lang].title, pianoRollCopy[lang].snap],
      s116: [alignmentCopy[lang].add, alignmentCopy[lang].meter, alignmentCopy[lang].length, alignmentCopy[lang].flagged],
      s120: [fit.title, fit.outside, fit.offGrid, fit.held, fit.replace, fit.shift, fit.undo],
      s121: [history.title, history.fork, history.switch, history.pickA, history.pickB, history.compare,
        history.lyrics, history.chords, history.melody, history.alignment, history.language],
      s125: [history.title, history.merge, history.conflict, history.left, history.right, history.tracks,
        history.review, history.revise, history.cancel, history.confirm],
      s126: [variation.title, variation.kind, variation.seed, variation.rhythm, variation.mirror, variation.ornament,
        variation.simplify, variation.generate, variation.next, variation.playCurrent, variation.playCandidate,
        variation.stop, variation.apply, variation.undo],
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
    if (/^<a id="(?:s11[56]|s12[0156])"><\/a>$/.test(line)) anchors.push(line)
    if (anchors.length === 6) break
  }
  assert.deepEqual(anchors, ['s115', 's116', 's120', 's121', 's125', 's126'].map(id => '<a id="' + id + '"></a>'))
})

test('draft merge and melody variations developer notes cover the API and all three locales', async () => {
  const lines = createInterface({ input: createReadStream(new URL('../../docs/development.md', import.meta.url)) })
  const prose = new Map()
  const modes = new Map()
  let section, example = '', json = false
  for await (const line of lines) {
    if (line.startsWith('<a id=')) section = line.match(/id="(s12[56])"/)?.[1]
    if (!section) continue
    if (line.startsWith('**Targeted checks')) break
    const language = line.match(/^\*\*(English|简体中文|繁體中文)\*\*/)?.[1]
    if (language) {
      const key = section + '.' + language
      prose.set(key, (prose.get(key) ?? '') + line)
    }
    if (section === 's125') {
      if (line.startsWith('~~~')) json = line === '~~~json'
      else if (json) example += line
    } else if (line.startsWith('| `')) {
      const [, mode, ...translations] = line.split('|')
      modes.set(mode.trim().replaceAll('`', ''), translations)
    }
  }
  assert.deepEqual(JSON.parse(example), {
    action: 'merge', revision: 3, source: 2,
    merge: { right: 3, choices: ['left', 'right', 'left', 'right'], tracks: 'left', confirmed: true },
  })
  for (const [i, lang] of locales.entries()) {
    const name = ['English', '简体中文', '繁體中文'][i]
    const a = draftHistoryCopy[lang]
    const b = melodyVariantCopy[lang]
    for (const term of [a.merge, a.review, a.confirm, '0037_draft_merge.sql', 'parent_revision', 'merge_revision', 'tracks']) {
      assert.ok(prose.get('s125.' + name)?.includes(term), name + ' ' + term)
    }
    for (const term of [b.title, b.next, b.playCandidate, b.apply, b.undo, '4294967295', '120', 'Web Audio']) {
      assert.ok(prose.get('s126.' + name)?.includes(term), name + ' ' + term)
    }
    for (const kind of ['rhythm', 'mirror', 'ornament', 'simplify']) {
      assert.ok(modes.get(kind)?.[i].includes(b[kind]), name + ' ' + kind)
    }
  }
})
