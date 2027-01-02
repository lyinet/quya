import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { auditCopy } from '../src/creditAuditCopy.ts'
import { language } from '../src/language.ts'
import { projectCopy, projectLanguage } from '../src/projects.ts'
import { statsCopy } from '../src/projectStats.ts'
import { batchCopy, sendVersionBatch } from '../src/versionBatch.ts'
import { jobBatchCopy } from '../src/generationBatch.ts'
import { exportCopy } from '../src/projectExport.ts'
import { versionCopy, versionSearchCopy } from '../src/versions.ts'
import { generationHistoryCopy, generationLanguage } from '../src/generations.ts'
import { parameterDiff } from '../src/parameterDiff.ts'
import { trashCopy } from '../src/projectTrash.ts'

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
  assert.equal(versionCopy[lang].milestones, 'Milestones')
  assert.equal(versionSearchCopy[lang].add, 'Add tag')
  assert.equal(jobBatchCopy[generationLanguage(lang)].select, 'Select job')
  assert.equal(exportCopy[projectLanguage(lang)].open, 'Export project')
  assert.equal(versionCopy[lang].compareVersions, 'Compare versions')
  assert.equal(generationHistoryCopy[generationLanguage(lang)].queuePriority, 'Queue priority')
  for (const copy of [generationHistoryCopy, versionSearchCopy, jobBatchCopy]) {
    if (copy === generationHistoryCopy) {
      assert.equal(copy['zh-CN'], copy.zh)
      assert.equal(copy['zh-TW'], copy['zh-Hant'])
    } else assert.deepEqual(Object.keys(copy).sort(), ['en', 'zh', 'zh-Hant'])
    for (const code of ['zh', 'zh-Hant']) keysAndFields(copy.en, copy[code])
  }
  assert.equal(auditCopy[projectLanguage(lang)].title, 'Credit ledger')
  assert.equal(auditCopy[projectLanguage(lang)].link, 'Credits')
  assert.equal(generationHistoryCopy[generationLanguage(lang)].showEvents, 'Show progress events')
  assert.equal(projectCopy[projectLanguage(lang)].rename, 'Rename template')
  assert.equal(batchCopy[lang].preview, 'Preview deletion')
  assert.equal(statsCopy[projectLanguage(lang)].stats, 'Project statistics')
  assert.equal(trashCopy[projectLanguage(lang)].title, 'Project trash')
  for (const copy of [projectCopy, statsCopy, batchCopy, versionCopy, trashCopy, exportCopy, auditCopy]) {
    const languages = copy === batchCopy || copy === versionCopy ? ['en', 'zh', 'zh-Hant'] : ['en', 'zh-CN', 'zh-TW']
    assert.deepEqual(Object.keys(copy).sort(), languages)
    for (const code of languages) keysAndFields(copy.en, copy[code])
  }
})

test('project workflow documentation uses the exact project, history and version controls in each language', async () => {
  const guide = new Map()
  let section
  const lines = path => createInterface({ input: createReadStream(new URL('../../' + path, import.meta.url)), crlfDelay: Infinity })
  for await (const line of lines('docs/development.md')) {
    if (line.startsWith('<a id=')) section = line.match(/id="(s7[567]|s8[01267]|s90|s91)"/)?.[1]
    if (section) guide.set(section, (guide.get(section) ?? '') + '\n' + line)
  }
  for (const [lang, projectLang, readme] of [
    ['en', 'en', 'README.en.md'], ['zh', 'zh-CN', 'README.md'], ['zh-Hant', 'zh-TW'],
  ]) {
    const queue = generationHistoryCopy[lang]
    const versions = versionCopy[lang]
    const projects = projectCopy[projectLang]
    const trash = trashCopy[projectLang]
    const jobs = jobBatchCopy[lang]
    const bundle = exportCopy[projectLang]
    const ledger = auditCopy[projectLang]
    const controls = {
      s75: [queue.queuePriority, queue.language, queue.raisePriority, queue.lowerPriority],
      s76: [versions.title, versions.compareVersions, versions.language, versions.selectVersion + ' A', versions.selectVersion + ' B'],
      s81: [queue.title, jobs.select, jobs.previewRetry, jobs.confirmRetry, jobs.previewCancel, jobs.confirmCancel, jobs.clear],
      s87: [ledger.link, ledger.title, ledger.project, ledger.job, ledger.apply, ledger.clear, ledger.byJob, ledger.account, ledger.refresh, ledger.retry, '/credits'],
      s86: [queue.generate, queue.simulateFailure, queue.cancelPreview, queue.retryGeneration, queue.title, queue.showEvents],
      s82: [projects.projects, bundle.open, bundle.manifest, bundle.download, bundle.refresh],
      s90: [projects.projects, projects.budget, projects.budgetTitle, projects.budgetCredits, projects.budgetLedger],
      s91: [projects.projects, projects.takeComparison, projects.takeComparisonTitle, projects.takeStart, projects.takeHistory],
      s80: [versions.title, versionSearchCopy[lang].add, versionSearchCopy[lang].allTags, versions.mark, versions.unmark, versions.pinned, versions.milestones],
      s77: [projects.projects, projects.language, trash.title, trash.move, trash.confirmMove, trash.restore, trash.purge, trash.confirmPurge],
    }
    const instructions = new Map()
    if (readme) {
      for await (const line of lines(readme)) {
        const id = line.match(/docs\/development\.md#(s7[567]|s8[01267]|s90|s91)\)/)?.[1]
        if (id) instructions.set(id, line)
      }
    }
    for (const [id, names] of Object.entries(controls)) {
      for (const name of names) {
        assert.ok(guide.get(id)?.includes(name), `Development guide ${id} missing ${name}`)
        if (readme) assert.ok(instructions.get(id)?.includes(name), `${readme} ${id} missing ${name}`)
      }
    }
    for (const name of [versions.closeDiff, versions.assign + ' A', versions.assign + ' B']) {
      assert.ok(guide.get('s76').includes(name), name)
    }
    assert.ok(guide.get('s77').includes(trash.refresh))
  }
})

test('version comparison distinguishes missing, null and nested parameters without object order noise', () => {
  const fields = parameterDiff({ x: null, a: { b: 0 }, list: [{ x: 1, y: 2 }], order: [1, 2] },
    { 'a.b': 0, list: [{ y: 2, x: 1 }], order: [2, 1] })
  assert.deepEqual(fields.filter(field => field.changed).map(field => field.name), ['["a.b"]', 'a.b', 'order', 'x'])
  assert.equal(fields.find(field => field.name === 'x').a, 'null')
  assert.equal(fields.at(-1).name, 'list')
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
