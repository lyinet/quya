import { useContext, useState } from 'react'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { Locale } from './locale'
import {
  copyProjectPayload, projectClonePath, projectCopy, projectLanguage, projectLanguages, projectTemplatePath,
  projectTemplatesPath, projectsPath, templateProjectsPath,
} from './projects'
import type { Project, ProjectLanguage, ProjectTemplate } from './projects'

type Operation = { kind: 'template' | 'clone' | 'fromTemplate', id: string, initialName: string, description: string }

function replace(copy: string, key: string, value: number) {
  return copy.replace(`{${key}}`, String(value))
}

export function ProjectLibrary({ api }: { api: RequestApi }) {
  const locale = useContext(Locale)
  const [lang, setLang] = useState<ProjectLanguage>(() => projectLanguage(locale === 'zh' ? 'zh-CN' : locale))
  const copy = projectCopy[lang]
  const [refresh, setRefresh] = useState(0)
  const [operation, setOperation] = useState<Operation>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [validation, setValidation] = useState('')
  const [notice, setNotice] = useState('')
  const { run, busy, error, clearError } = useAction()

  function open(operation: Operation) {
    setOperation(operation)
    setName(operation.initialName)
    setDescription(operation.description)
    setValidation('')
    setNotice('')
    clearError()
  }

  function close() {
    if (!busy) setOperation(undefined)
  }

  function submit() {
    const payload = copyProjectPayload(name, description)
    if (!payload.name) {
      setValidation(copy.nameRequired)
      return
    }
    if (!operation || busy) return
    setValidation('')
    const path = operation.kind === 'template' ? projectTemplatePath(operation.id)
      : operation.kind === 'clone' ? projectClonePath(operation.id) : templateProjectsPath(operation.id)
    const success = operation.kind === 'template' ? copy.templateSaved
      : operation.kind === 'clone' ? copy.projectCloned : copy.projectCreated
    void run(signal => api(path, { method: 'POST', signal, body: JSON.stringify(
      operation.kind === 'template' ? { name: payload.name } : payload,
    )}), () => {
      setOperation(undefined)
      setNotice(success)
      setRefresh(value => value + 1)
    })
  }

  const form = operation && (
    <form className="placeholder-panel" onSubmit={event => { event.preventDefault(); submit() }} aria-label={operation.kind === 'template' ? copy.saveTemplate : operation.kind === 'clone' ? copy.clone : copy.createFromTemplate}>
      <label>{operation.kind === 'template' ? copy.templateName : copy.projectName}
        <input required maxLength={120} value={name} placeholder={copy.namePlaceholder}
          onChange={event => setName(event.target.value)} />
      </label>
      {operation.kind !== 'template' && <label>{copy.description}
        <textarea maxLength={2000} value={description} placeholder={copy.descriptionPlaceholder}
          onChange={event => setDescription(event.target.value)} />
      </label>}
      {validation && <p role="alert" className="form-error">{validation}</p>}
      {error && <p role="alert" className="form-error">{copy.operationFailed}</p>}
      <div className="account-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={submit}>{busy ? operation.kind === 'template' ? copy.saving : copy.creating : operation.kind === 'template' ? copy.save : copy.create}</button>
        <button type="button" className="text-button" disabled={busy} onClick={close}>{copy.cancel}</button>
      </div>
    </form>
  )

  return <section className="project-library" aria-label={copy.projects}>
    <div className="draft-head">
      <div>
        <h2>{copy.projects}</h2>
        <p>{copy.templates}</p>
      </div>
      <label>{copy.language}
        <select value={lang} onChange={event => setLang(projectLanguage(event.target.value))}>
          {projectLanguages.map(value => <option key={value} value={value}>{copyFor(value).languageLabel}</option>)}
        </select>
      </label>
    </div>
    {notice && <p role="status">{notice}</p>}
    <Load<Project[]> key={`projects-${refresh}`} api={api} url={`${projectsPath}?limit=21&offset=0`} loading={copy.loadingProjects}>
      {items => items.length ? <div>{items.slice(0, 20).map(project => <article className="placeholder-panel" key={project.id}>
        <strong>{project.name}</strong>
        {project.description && <p>{project.description}</p>}
        <div className="account-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => open({ kind: 'template', id: project.id, initialName: project.name, description: project.description })}>{copy.saveTemplate}</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => open({ kind: 'clone', id: project.id, initialName: `${project.name} copy`, description: project.description })}>{copy.clone}</button>
        </div>
        {operation?.id === project.id && operation.kind !== 'fromTemplate' && form}
      </article>)}</div> : <p role="status">{copy.noProjects}</p>}
    </Load>
    <div className="draft-head">
      <h3>{copy.templates}</h3>
    </div>
    <Load<ProjectTemplate[]> key={`templates-${refresh}`} api={api} url={`${projectTemplatesPath}?limit=21&offset=0`} loading={copy.loadingTemplates}>
      {items => items.length ? <div>{items.slice(0, 20).map(template => <article className="placeholder-panel" key={template.id}>
        <strong>{template.name}</strong>
        <p>{replace(copy.songs, 'count', template.song_count)} · {replace(copy.versions, 'count', template.version_count)}</p>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => open({ kind: 'fromTemplate', id: template.id, initialName: `${template.name} copy`, description: template.description })}>{copy.createFromTemplate}</button>
        {operation?.id === template.id && operation.kind === 'fromTemplate' && form}
      </article>)}</div> : <p role="status">{copy.noTemplates}</p>}
    </Load>
  </section>
}

function copyFor(value: ProjectLanguage) {
  const item = projectCopy[value]
  return { languageLabel: value === 'en' ? item.languageEnglish : value === 'zh-CN' ? item.languageSimplified : item.languageTraditional }
}
