import { useContext, useState } from 'react'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { Locale } from './locale'
import { ProjectDetails, ProjectStatsPanel } from './ProjectStatsPanel'
import { ShareLinks } from './ShareLinks'
import { ProjectBackupPanel } from './ProjectBackupPanel'
import { projectBackupCopy } from './projectBackupCopy'
import { ProjectExportPanel } from './ProjectExportPanel'
import { ProjectBudgetPanel } from './ProjectBudgetPanel'
import { ProjectTakeComparisonPanel } from './ProjectTakeComparisonPanel'
import { discussionCopy } from './versionDiscussion'
import { exportCopy } from './projectExport'
import { releasePackageCopy } from './releasePackageCopy'
import { statsCopy } from './projectStats'
import { changeTrash, trashCopy, validTrash } from './projectTrash'
import type { TrashAction, TrashItem } from './projectTrash'
import {
  copyProjectPayload, projectClonePath, projectCopy, projectLanguage, projectLanguages, projectTemplatePath,
  projectTemplatesPath, projectsPath, templatePath, templateProjectsPath,
} from './projects'
import type { Project, ProjectLanguage, ProjectTemplate, TemplateDetail } from './projects'

type Operation = { kind: 'template' | 'clone' | 'fromTemplate' | 'rename' | 'remove' | 'preview' | 'stats' | 'details' | 'export' | 'backup' | 'release' | 'budget' | 'takeComparison', id: string }
type Notice = 'templateSaved' | 'projectCloned' | 'projectCreated' | 'renamed' | 'removed'
type Copy = typeof projectCopy[ProjectLanguage]

function counts(template: ProjectTemplate, copy: Copy) {
  const songs = template.song_count === 1 ? copy.oneSong : copy.songs.replace('{count}', String(template.song_count))
  const versions = template.version_count === 1 ? copy.oneVersion : copy.versions.replace('{count}', String(template.version_count))
  return songs + ' · ' + versions
}

function TemplatePreview({ api, id, copy, close }: { api: RequestApi, id: string, copy: Copy, close: () => void }) {
  return <section className="template-preview" aria-label={copy.preview}>
    <button type="button" className="text-button" onClick={close}>{copy.close}</button>
    <Load<TemplateDetail> key={id} api={api} url={templatePath(id)} loading={copy.loadingDetail}
      errorCopy={{ failed: copy.detailFailed, retry: copy.retry }}>
      {({ template, songs }) => <>
        <h4>{template.name} · {counts(template, copy)}</h4>
        {template.description && <p>{template.description}</p>}
        <h4>{copy.structure}</h4>
        {!songs.length && <p role="status">{copy.emptySongs}</p>}
        {songs.map((song, index) => <div key={index}>
          <strong>{song.title}</strong>
          {!song.versions.length && <p>{copy.emptyVersions}</p>}
          {song.versions.map(version => <p key={version.version_number}>
            V{version.version_number} · {version.sections.length
              ? version.sections.map(kind => copy.sectionNames[kind]).join(' → ') : copy.noLyrics}
          </p>)}
        </div>)}
      </>}
    </Load>
  </section>
}

export function ProjectLibrary({ api, onProjectsChanged }: { api: RequestApi, onProjectsChanged?: () => void }) {
  const locale = useContext(Locale)
  const [lang, setLang] = useState<ProjectLanguage>(() => projectLanguage(locale === 'zh' ? 'zh-CN' : locale))
  const copy = projectCopy[lang]
  const stats = statsCopy[lang]
  const trash = trashCopy[lang]
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashPage, setTrashPage] = useState(0)
  const [decision, setDecision] = useState<TrashAction>()
  const [trashNotice, setTrashNotice] = useState<'moved' | 'restored' | 'purged'>()
  const [refresh, setRefresh] = useState(0)
  const [page, setPage] = useState(0)
  const [projectPage, setProjectPage] = useState(0)
  const [operation, setOperation] = useState<Operation>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [validation, setValidation] = useState<'nameRequired' | 'invalidName'>()
  const [notice, setNotice] = useState<Notice>()
  const { run, busy, error, errorStatus, errorCode, clearError } = useAction()
  const kind = operation?.kind
  const namingTemplate = kind === 'template' || kind === 'rename'
  const listError = { failed: copy.failed, retry: copy.retry }

  function open(kind: Operation['kind'], item: Project | ProjectTemplate) {
    setDecision(undefined)
    setTrashNotice(undefined)
    setOperation({ kind, id: item.id })
    setName(item.name + (kind === 'clone' || kind === 'fromTemplate' ? copy.copySuffix : ''))
    setDescription(item.description)
    setValidation(undefined)
    setNotice(undefined)
    clearError()
  }

  function close() {
    if (busy) return
    setOperation(undefined)
    setDecision(undefined)
    clearError()
  }

  function reload(success?: Notice) {
    setOperation(undefined)
    setDecision(undefined)
    setTrashNotice(undefined)
    setNotice(success)
    if (success === 'templateSaved' || success === 'removed') setPage(0)
    if (success === 'projectCloned' || success === 'projectCreated') setProjectPage(0)
    setRefresh(value => value + 1)
  }

  function refreshProjects() {
    reload()
    setTrashPage(0)
    setProjectPage(0)
    onProjectsChanged?.()
  }

  function choose(action: TrashAction) {
    close()
    setNotice(undefined)
    setTrashNotice(undefined)
    setDecision(action)
    if (action.kind === 'restore') apply(action)
  }

  function apply(action: TrashAction) {
    void run(signal => changeTrash(api, action, signal), () => {
      refreshProjects()
      setTrashNotice(action.kind === 'move' ? 'moved' : action.kind === 'restore' ? 'restored' : 'purged')
    })
  }

  function confirmation(id: string) {
    if (!decision || decision.item.id !== id || decision.kind === 'restore' || error) return null
    const purge = decision.kind === 'purge'
    return <div className="project-confirm" role="group" aria-label={purge ? trash.purge : trash.move}>
      <p role={purge ? 'alert' : 'status'}>{(purge ? trash.warning : trash.moveWarning)
        .replace('{name}', () => decision.item.name)}</p>
      <div className="account-actions">
        <button type="button" disabled={busy} className="text-button" onClick={close}>{copy.cancel}</button>
        <button type="button" disabled={busy} className="primary-button" onClick={() => apply(decision)}>
          {purge ? trash.confirmPurge : trash.confirmMove}
        </button>
      </div>
    </div>
  }

  function submit() {
    if (!operation || busy || kind === 'preview' || kind === 'remove' || kind === 'backup' || kind === 'stats' || kind === 'details' || kind === 'budget' || kind === 'takeComparison') return
    const payload = copyProjectPayload(name, description)
    if (!payload.name || [...payload.name].length > 120) {
      setValidation(namingTemplate ? 'invalidName' : 'nameRequired')
      return
    }
    setValidation(undefined)
    const path = kind === 'template' ? projectTemplatePath(operation.id)
      : kind === 'rename' ? templatePath(operation.id)
      : kind === 'clone' ? projectClonePath(operation.id) : templateProjectsPath(operation.id)
    const success = kind === 'template' ? 'templateSaved' : kind === 'rename' ? 'renamed'
      : kind === 'clone' ? 'projectCloned' : 'projectCreated'
    void run(signal => api(path, {
      method: kind === 'rename' ? 'PATCH' : 'POST', signal,
      body: JSON.stringify(namingTemplate ? { name: payload.name } : payload),
    }), () => reload(success))
  }

  const failure = error && <p role="alert" className="form-error">
    {namingTemplate && errorStatus === 409 ? copy.taken : namingTemplate && errorStatus === 400 ? copy.invalidName
      : errorStatus === 404 && kind !== 'template' && kind !== 'clone' ? copy.unavailable : copy.operationFailed}
  </p>
  const cancel = <button type="button" className="text-button" disabled={busy} onClick={close}>{copy.cancel}</button>
  const form = operation && (
    <form className="placeholder-panel" onSubmit={event => { event.preventDefault(); submit() }}
      aria-label={kind === 'template' ? copy.saveTemplate : kind === 'rename' ? copy.rename : kind === 'clone' ? copy.clone : copy.createFromTemplate}>
      <label>{namingTemplate ? copy.templateName : copy.projectName}
        <input type="text" required value={name} disabled={busy} placeholder={copy.namePlaceholder}
          onChange={event => { setName(event.target.value); setValidation(undefined); clearError() }} />
      </label>
      {!namingTemplate && <label>{copy.description}
        <textarea maxLength={2000} value={description} disabled={busy} placeholder={copy.descriptionPlaceholder}
          onChange={event => setDescription(event.target.value)} />
      </label>}
      {validation && <p role="alert" className="form-error">{copy[validation]}</p>}
      {failure}
      <div className="account-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={submit}>
          {busy ? namingTemplate ? copy.saving : copy.creating : kind === 'rename' ? copy.applyRename : namingTemplate ? copy.save : copy.create}
        </button>
        {cancel}
      </div>
    </form>
  )

  function changePage(next: number, change = setPage) {
    close()
    setNotice(undefined)
    change(next)
  }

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
    {notice && <p role="status">{copy[notice]}</p>}
    <div className="account-actions">
      <button type="button" className="secondary-button" disabled={busy} aria-expanded={trashOpen}
        onClick={() => { close(); setTrashOpen(!trashOpen); setTrashPage(0) }}>
        {trashOpen ? trash.close : trash.title}
      </button>
      <button type="button" className="text-button" disabled={busy} onClick={refreshProjects}>{trash.refresh}</button>
    </div>
    {trashNotice && <p role="status">{trash[trashNotice]}</p>}
    {decision && error && <p role="alert" className="form-error">
      {errorCode === 'project_running' ? trash.running
        : errorStatus === 409 || errorStatus === 404 ? trash.changed : trash.failed}
    </p>}
    {trashOpen && <section className="project-trash" aria-label={trash.title}>
      <h3>{trash.title}</h3>
      <Load<TrashItem[]> key={`trash-${refresh}-${trashPage}`} api={api} loading={trash.loading}
        url={`${projectsPath}/trash?limit=21&offset=${trashPage * 20}`} validate={validTrash} errorCopy={listError}>
        {items => <>
          {!items.length && <p role="status">{trash.empty}</p>}
          {items.slice(0, 20).map(item => <article key={item.id} className="placeholder-panel">
            <strong>{item.name}</strong>
            {item.description && <p>{item.description}</p>}
            <p>{trash.deleted} · <time dateTime={item.deleted_at}>{new Date(item.deleted_at).toLocaleString(lang)}</time></p>
            <div className="account-actions">
              <button type="button" className="secondary-button" disabled={busy}
                onClick={() => choose({ kind: 'restore', item })}>{trash.restore}</button>
              <button type="button" className="text-button" disabled={busy}
                onClick={() => choose({ kind: 'purge', item })}>{trash.purge}</button>
            </div>
            {confirmation(item.id)}
          </article>)}
          {trashPage > 0 && <button type="button" className="text-button" disabled={busy}
            onClick={() => changePage(trashPage - 1, setTrashPage)}>{trash.previous}</button>}
          {items.length > 20 && <button type="button" className="text-button" disabled={busy}
            onClick={() => changePage(trashPage + 1, setTrashPage)}>{trash.next}</button>}
        </>}
      </Load>
    </section>}
    <Load<Project[]> key={`projects-${refresh}-${projectPage}`} api={api} url={`${projectsPath}?limit=21&offset=${projectPage * 20}`} loading={copy.loadingProjects} errorCopy={listError}>
      {items => <div>
        {!items.length && <p role="status">{copy.noProjects}</p>}
        {items.slice(0, 20).map(project => <article className="placeholder-panel" key={project.id}>
        <strong>{project.name}</strong>
        <p>{discussionCopy[lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-Hant' : 'en'].unresolved} · {project.unresolved_count ?? 0}</p>
        {project.description && <p>{project.description}</p>}
        <div className="account-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => open('template', project)}>{copy.saveTemplate}</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => open('clone', project)}>{copy.clone}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => open('details', project)}>{stats.details}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => open('stats', project)}>{stats.stats}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => open('budget', project)}>{copy.budget}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => open('takeComparison', project)}>{copy.takeComparison}</button>
          <button type="button" className="text-button" disabled={busy}
            aria-expanded={operation?.id === project.id && kind === 'export'}
            onClick={() => open('export', project)}>{exportCopy[lang].open}</button>
          <button type="button" className="text-button" disabled={busy}
            aria-expanded={operation?.id === project.id && kind === 'backup'}
            onClick={() => open('backup', project)}>{projectBackupCopy[lang].open}</button>
          <button type="button" className="text-button" disabled={busy}
            aria-expanded={operation?.id === project.id && kind === 'release'}
            onClick={() => open('release', project)}>{releasePackageCopy[lang].open}</button>
          <button type="button" className="text-button" disabled={busy}
            onClick={() => choose({ kind: 'move', item: project })}>{trash.move}</button>
        </div>
        <ShareLinks api={api} scope="project" id={project.id} name={project.name}
          lang={lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-Hant' : 'en'} />
        {confirmation(project.id)}
        {operation?.id === project.id && (kind === 'template' || kind === 'clone') && form}
        {operation?.id === project.id && kind === 'stats' && <ProjectStatsPanel api={api} project={project} lang={lang} close={close} />}
        {operation?.id === project.id && kind === 'budget' && <ProjectBudgetPanel api={api} project={project} lang={lang} copy={copy} close={close} />}
        {operation?.id === project.id && kind === 'takeComparison' && <ProjectTakeComparisonPanel api={api} project={project} lang={lang} copy={copy} close={close} />}
        {operation?.id === project.id && kind === 'details' && <ProjectDetails api={api} project={project} lang={lang} close={close} />}
        {operation?.id === project.id && kind === 'backup' &&
          <ProjectBackupPanel key={project.user_id + ':' + project.id} api={api} project={project} lang={lang} close={close} />}
        {operation?.id === project.id && (kind === 'export' || kind === 'release') &&
          <ProjectExportPanel key={kind + ':' + project.user_id} api={api} project={project} lang={lang}
            release={kind === 'release'} close={close} />}
      </article>)}
        {projectPage > 0 && <button type="button" className="text-button" disabled={busy} onClick={() => changePage(projectPage - 1, setProjectPage)}>{stats.previous}</button>}
        {items.length > 20 && <button type="button" className="text-button" disabled={busy} onClick={() => changePage(projectPage + 1, setProjectPage)}>{stats.next}</button>}
      </div>}
    </Load>
    <div className="draft-head">
      <h3>{copy.templates}</h3>
      <button type="button" className="text-button" disabled={busy} onClick={() => reload()}>{copy.refresh}</button>
    </div>
    <Load<ProjectTemplate[]> key={`templates-${refresh}-${page}`} api={api} url={`${projectTemplatesPath}?limit=21&offset=${page * 20}`}
      loading={copy.loadingTemplates} errorCopy={listError}>
      {items => <>
        {!items.length && <p role="status">{copy.noTemplates}</p>}
        {items.slice(0, 20).map(template => <article className="placeholder-panel" key={template.id}>
          <strong>{template.name}</strong>
          <p>{counts(template, copy)}</p>
          <div className="account-actions">
            <button type="button" className="secondary-button" disabled={busy} onClick={() => open('fromTemplate', template)}>{copy.createFromTemplate}</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => open('preview', template)}>{copy.preview}</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => open('rename', template)}>{copy.rename}</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => open('remove', template)}>{copy.remove}</button>
          </div>
          {operation?.id === template.id && <>
            {(kind === 'fromTemplate' || kind === 'rename') && form}
            {kind === 'preview' && <TemplatePreview api={api} id={template.id} copy={copy} close={close} />}
            {kind === 'remove' && <div className="placeholder-panel" role="group" aria-label={copy.remove}>
              <p>{copy.warning.replace('{name}', () => template.name)}</p>
              {failure}
              <div className="account-actions">
                <button type="button" className="primary-button" disabled={busy} onClick={() => {
                  void run(signal => api(templatePath(template.id), { method: 'DELETE', signal }), () => reload('removed'))
                }}>{busy ? copy.removing : copy.confirm}</button>
                {cancel}
              </div>
            </div>}
          </>}
        </article>)}
        <div className="account-actions">
          {page > 0 && <button type="button" className="text-button" disabled={busy} onClick={() => changePage(page - 1)}>{copy.previous}</button>}
          {items.length > 20 && <button type="button" className="text-button" disabled={busy} onClick={() => changePage(page + 1)}>{copy.next}</button>}
        </div>
      </>}
    </Load>
  </section>
}

function copyFor(value: ProjectLanguage) {
  const item = projectCopy[value]
  return { languageLabel: value === 'en' ? item.languageEnglish : value === 'zh-CN' ? item.languageSimplified : item.languageTraditional }
}
