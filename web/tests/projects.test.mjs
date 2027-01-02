import assert from 'node:assert/strict'
import test from 'node:test'
import {
  copyProjectPayload, projectClonePath, projectCopy, projectLanguage, projectLanguages,
  projectTemplatePath, templatePath, templateProjectsPath,
} from '../src/projects.ts'

test('project copy routes and payloads stay scoped to the selected resource', () => {
  assert.equal(projectTemplatePath('project-1'), '/api/projects/project-1/template')
  assert.equal(projectClonePath('project-1'), '/api/projects/project-1/clone')
  assert.equal(templateProjectsPath('template-1'), '/api/project-templates/template-1/projects')
  assert.equal(templatePath('template-1'), '/api/project-templates/template-1')
  assert.deepEqual(copyProjectPayload('  New copy  ', '  Synthetic description  '), {
    name: 'New copy', description: 'Synthetic description',
  })
})

test('project copy has complete English, Simplified Chinese and Traditional Chinese keys', () => {
  assert.deepEqual(projectLanguages, ['en', 'zh-CN', 'zh-TW'])
  const keys = Object.keys(projectCopy.en).sort()
  for (const lang of projectLanguages) {
    assert.deepEqual(Object.keys(projectCopy[lang]).sort(), keys)
    assert.deepEqual(Object.keys(projectCopy[lang].sectionNames), Object.keys(projectCopy.en.sectionNames))
  }
  assert.equal(projectCopy.en.clone, 'Clone project')
  assert.equal(projectCopy['zh-CN'].clone, '克隆项目')
  assert.equal(projectCopy['zh-TW'].clone, '複製專案')
  assert.equal(projectLanguage('zh-Hant'), 'en')
  assert.equal(projectLanguage('zh-TW'), 'zh-TW')
})
