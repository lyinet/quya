import assert from 'node:assert/strict'
import test from 'node:test'
import { language } from '../src/language.ts'
import { projectCopy, projectLanguage } from '../src/projects.ts'
import { statsCopy } from '../src/projectStats.ts'
import { batchCopy, sendVersionBatch } from '../src/versionBatch.ts'
import { versionCopy } from '../src/versions.ts'

function keysAndFields(reference, translated) {
  assert.deepEqual(Object.keys(translated).sort(), Object.keys(reference).sort())
  for (const [key, value] of Object.entries(reference)) {
    const entry = translated[key]
    if (typeof value === 'object') keysAndFields(value, entry)
    else {
      assert.ok(entry.trim(), key)
      assert.deepEqual(entry.match(/\{\w+\}/g)?.sort(), value.match(/\{\w+\}/g)?.sort(), key)
    }
  }
}

test('project workflows default to English with complete translated keys and placeholders', () => {
  const lang = language(null)
  assert.equal(lang, 'en')
  assert.equal(projectCopy[projectLanguage(lang)].rename, 'Rename template')
  assert.equal(batchCopy[lang].preview, 'Preview deletion')
  assert.equal(statsCopy[projectLanguage(lang)].stats, 'Project statistics')
  for (const copy of [projectCopy, statsCopy, batchCopy, versionCopy]) {
    const languages = copy === batchCopy || copy === versionCopy ? ['en', 'zh', 'zh-Hant'] : ['en', 'zh-CN', 'zh-TW']
    assert.deepEqual(Object.keys(copy).sort(), languages)
    for (const code of languages) keysAndFields(copy.en, copy[code])
  }
})

test('version batch rejects empty selections and out-of-order or conflicting deletion previews', async () => {
  const signal = new AbortController().signal
  const ids = ['first', 'second']
  for (const selection of [[], ['a', 'a'], Array.from({ length: 101 }, (_, i) => String(i))]) {
    await assert.rejects(sendVersionBatch(assert.fail, 'song', 'delete', selection, signal), /Invalid selection/)
  }
  const ready = version_id => ({ version_id, status: 'ready' })
  for (const reply of [[ready('second'), ready('first')], [ready('first'), ready('first')],
    [ready('first'), { version_id: 'second', status: 'deleted' }]]) {
    await assert.rejects(sendVersionBatch(async () => reply, 'song', 'preview_delete', ids, signal), /Incomplete/)
  }
  const mixed = [ready('first'), { version_id: 'second', status: 'has_children' }]
  assert.deepEqual(await sendVersionBatch(async () => mixed, 'song', 'preview_delete', ids, signal), mixed)
})
