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
export const projectArchivePath = (id: string) => `${projectsPath}/${encodeURIComponent(id)}/export`
export const projectTemplatesPath = '/api/project-templates'

export interface TemplateDetail {
  template: ProjectTemplate
  songs: {
    title: string
    versions: { version_number: number, sections: (keyof typeof projectCopy.en.sectionNames)[] }[]
  }[]
}

export function statsPath(id: string) {
  return `${projectsPath}/${id}/stats`
}

export function templatePath(templateId: string) {
  return `${projectTemplatesPath}/${templateId}`
}

export function projectTemplatePath(projectId: string) {
  return `${projectsPath}/${projectId}/template`
}

export function projectClonePath(projectId: string) {
  return `${projectsPath}/${projectId}/clone`
}

export function templateProjectsPath(templateId: string) {
  return `${templatePath(templateId)}/projects`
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
    saving: 'Saving…', creating: 'Creating…', nameRequired: 'Enter a project name of 1–120 characters.',
    templateSaved: 'Template saved.', projectCloned: 'Project cloned.', projectCreated: 'Project created from template.',
    operationFailed: 'Could not confirm the project change. Refresh before trying again.',
    songs: '{count} songs', versions: '{count} versions', oneSong: '1 song', oneVersion: '1 version',
    preview: 'Preview template', close: 'Close preview', loadingDetail: 'Loading template…',
    structure: 'Lyric structure', emptySongs: 'No songs in this template.', emptyVersions: 'No versions yet.', noLyrics: 'No lyric sections',
    sectionNames: { intro: 'Intro', verse: 'Verse', pre_chorus: 'Pre-chorus', chorus: 'Chorus', bridge: 'Bridge', outro: 'Outro' },
    rename: 'Rename template', applyRename: 'Save name', renamed: 'Template renamed.',
    invalidName: 'Enter a template name of 1–120 characters on one line.', taken: 'You already have a template with this name. Choose another name.',
    remove: 'Delete template', confirm: 'Confirm deletion', removing: 'Deleting…', removed: 'Template deleted.',
    warning: 'Permanently delete “{name}”? Existing projects will be kept.',
    unavailable: 'This template is no longer available. Refresh the list.', failed: 'Could not load the list.',
    detailFailed: 'Could not open this template. It may have been deleted.', retry: 'Retry', refresh: 'Refresh templates',
    previous: 'Previous templates', next: 'Next templates', copySuffix: ' copy',
  },
  'zh-CN': {
    language: '项目语言', languageEnglish: 'English', languageSimplified: '简体中文', languageTraditional: '繁體中文',
    projects: '项目', templates: '项目模板', loadingProjects: '正在读取项目…', loadingTemplates: '正在读取模板…',
    noProjects: '还没有项目。保存草稿后会创建第一个项目。', noTemplates: '还没有模板。将项目保存为模板即可复用版本树。',
    saveTemplate: '存为模板', clone: '克隆项目', createFromTemplate: '从模板新建项目',
    templateName: '模板名称', projectName: '新项目名称', description: '描述',
    namePlaceholder: '输入副本名称', descriptionPlaceholder: '可选描述', save: '保存', create: '新建项目', cancel: '取消',
    saving: '正在保存…', creating: '正在创建…', nameRequired: '请输入 1 至 120 个字符的项目名称。',
    templateSaved: '模板已保存。', projectCloned: '项目已克隆。', projectCreated: '已从模板新建项目。',
    operationFailed: '无法确认项目变更，请刷新后再试。',
    songs: '{count} 首歌曲', versions: '{count} 个版本', oneSong: '1 首歌曲', oneVersion: '1 个版本',
    preview: '预览模板', close: '关闭预览', loadingDetail: '正在读取模板…',
    structure: '歌词结构', emptySongs: '此模板中没有歌曲。', emptyVersions: '还没有版本。', noLyrics: '没有歌词段落',
    sectionNames: { intro: '前奏', verse: '主歌', pre_chorus: '预副歌', chorus: '副歌', bridge: '桥段', outro: '尾奏' },
    rename: '重命名模板', applyRename: '保存名称', renamed: '模板已重命名。',
    invalidName: '请输入 1 至 120 个字符的单行模板名称。', taken: '已有同名模板，请换一个名称。',
    remove: '删除模板', confirm: '确认删除', removing: '正在删除…', removed: '模板已删除。',
    warning: '永久删除“{name}”吗？已有项目会保留。',
    unavailable: '此模板已不可用，请刷新列表。', failed: '无法加载列表。',
    detailFailed: '无法打开此模板，可能已被删除。', retry: '重试', refresh: '刷新模板',
    previous: '上一页模板', next: '下一页模板', copySuffix: ' 副本',
  },
  'zh-TW': {
    language: '專案語言', languageEnglish: 'English', languageSimplified: '简体中文', languageTraditional: '繁體中文',
    projects: '專案', templates: '專案範本', loadingProjects: '正在載入專案…', loadingTemplates: '正在載入範本…',
    noProjects: '還沒有專案。儲存草稿後會建立第一個專案。', noTemplates: '還沒有範本。將專案儲存為範本即可重用版本樹。',
    saveTemplate: '儲存為範本', clone: '複製專案', createFromTemplate: '從範本建立專案',
    templateName: '範本名稱', projectName: '新專案名稱', description: '描述',
    namePlaceholder: '輸入副本名稱', descriptionPlaceholder: '可選描述', save: '儲存', create: '建立專案', cancel: '取消',
    saving: '正在儲存…', creating: '正在建立…', nameRequired: '請輸入 1 至 120 個字元的專案名稱。',
    templateSaved: '範本已儲存。', projectCloned: '專案已複製。', projectCreated: '已從範本建立專案。',
    operationFailed: '無法確認專案變更，請重新整理後再試。',
    songs: '{count} 首歌曲', versions: '{count} 個版本', oneSong: '1 首歌曲', oneVersion: '1 個版本',
    preview: '預覽範本', close: '關閉預覽', loadingDetail: '正在載入範本…',
    structure: '歌詞結構', emptySongs: '此範本中沒有歌曲。', emptyVersions: '還沒有版本。', noLyrics: '沒有歌詞段落',
    sectionNames: { intro: '前奏', verse: '主歌', pre_chorus: '預副歌', chorus: '副歌', bridge: '橋段', outro: '尾奏' },
    rename: '重新命名範本', applyRename: '儲存名稱', renamed: '範本已重新命名。',
    invalidName: '請輸入 1 至 120 個字元的單行範本名稱。', taken: '已有同名範本，請換一個名稱。',
    remove: '刪除範本', confirm: '確認刪除', removing: '正在刪除…', removed: '範本已刪除。',
    warning: '永久刪除「{name}」嗎？現有專案會保留。',
    unavailable: '此範本已無法使用，請重新整理清單。', failed: '無法載入清單。',
    detailFailed: '無法開啟此範本，可能已被刪除。', retry: '重試', refresh: '重新整理範本',
    previous: '上一頁範本', next: '下一頁範本', copySuffix: ' 副本',
  },
} as const

export function projectLanguage(value: string): ProjectLanguage {
  return projectLanguages.includes(value as ProjectLanguage) ? value as ProjectLanguage : 'en'
}
