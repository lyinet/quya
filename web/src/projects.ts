export type ProjectLanguage = 'en' | 'zh-CN' | 'zh-TW'

export interface Project {
  id: string
  user_id: string
  name: string
  description: string
  created_at: string
  updated_at: string
}

export interface ProjectTemplate {
  id: string
  user_id: string
  name: string
  description: string
  song_count: number
  version_count: number
  created_at: string
  updated_at: string
}

export const projectsPath = '/api/projects'
export const projectTemplatesPath = '/api/project-templates'

export function projectTemplatePath(projectId: string) {
  return `${projectsPath}/${projectId}/template`
}

export function projectClonePath(projectId: string) {
  return `${projectsPath}/${projectId}/clone`
}

export function templateProjectsPath(templateId: string) {
  return `${projectTemplatesPath}/${templateId}/projects`
}

export function copyProjectPayload(name: string, description: string) {
  return { name: name.trim(), description: description.trim() }
}

export const projectLanguages: ProjectLanguage[] = ['en', 'zh-CN', 'zh-TW']

export const projectCopy = {
  en: {
    language: 'Project language', languageEnglish: 'English', languageSimplified: '简体中文', languageTraditional: '繁體中文',
    projects: 'Projects', templates: 'Project templates', loadingProjects: 'Loading projects…', loadingTemplates: 'Loading templates…',
    noProjects: 'No projects yet. Save a draft to create your first project.', noTemplates: 'No templates yet. Save a project as a template to reuse its version tree.',
    saveTemplate: 'Save as template', clone: 'Clone project', createFromTemplate: 'Create project from template',
    templateName: 'Template name', projectName: 'New project name', description: 'Description',
    namePlaceholder: 'Name this copy', descriptionPlaceholder: 'Optional description', save: 'Save', create: 'Create project', cancel: 'Cancel',
    saving: 'Saving…', creating: 'Creating…', nameRequired: 'Enter a project name.',
    templateSaved: 'Template saved.', projectCloned: 'Project cloned.', projectCreated: 'Project created from template.',
    operationFailed: 'Could not confirm the project change. Refresh before trying again.',
    songs: '{count} songs', versions: '{count} versions',
  },
  'zh-CN': {
    language: '项目语言', languageEnglish: 'English', languageSimplified: '简体中文', languageTraditional: '繁體中文',
    projects: '项目', templates: '项目模板', loadingProjects: '正在读取项目…', loadingTemplates: '正在读取模板…',
    noProjects: '还没有项目。保存草稿后会创建第一个项目。', noTemplates: '还没有模板。将项目保存为模板即可复用版本树。',
    saveTemplate: '存为模板', clone: '克隆项目', createFromTemplate: '从模板新建项目',
    templateName: '模板名称', projectName: '新项目名称', description: '描述',
    namePlaceholder: '输入副本名称', descriptionPlaceholder: '可选描述', save: '保存', create: '新建项目', cancel: '取消',
    saving: '正在保存…', creating: '正在创建…', nameRequired: '请输入项目名称。',
    templateSaved: '模板已保存。', projectCloned: '项目已克隆。', projectCreated: '已从模板新建项目。',
    operationFailed: '无法确认项目变更，请刷新后再试。',
    songs: '{count} 首歌曲', versions: '{count} 个版本',
  },
  'zh-TW': {
    language: '專案語言', languageEnglish: 'English', languageSimplified: '简体中文', languageTraditional: '繁體中文',
    projects: '專案', templates: '專案範本', loadingProjects: '正在載入專案…', loadingTemplates: '正在載入範本…',
    noProjects: '還沒有專案。儲存草稿後會建立第一個專案。', noTemplates: '還沒有範本。將專案儲存為範本即可重用版本樹。',
    saveTemplate: '儲存為範本', clone: '複製專案', createFromTemplate: '從範本建立專案',
    templateName: '範本名稱', projectName: '新專案名稱', description: '描述',
    namePlaceholder: '輸入副本名稱', descriptionPlaceholder: '可選描述', save: '儲存', create: '建立專案', cancel: '取消',
    saving: '正在儲存…', creating: '正在建立…', nameRequired: '請輸入專案名稱。',
    templateSaved: '範本已儲存。', projectCloned: '專案已複製。', projectCreated: '已從範本建立專案。',
    operationFailed: '無法確認專案變更，請重新整理後再試。',
    songs: '{count} 首歌曲', versions: '{count} 個版本',
  },
} as const

export function projectLanguage(value: string): ProjectLanguage {
  return projectLanguages.includes(value as ProjectLanguage) ? value as ProjectLanguage : 'en'
}
