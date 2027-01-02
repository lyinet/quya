import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import type { AuthSession } from './auth'
import { Load, useAction, useWorkspaceApi } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { destination, draftPayload, kinds, moveSection, nextSection, validSections } from './drafts'
import type { Draft, DraftRoute, DraftSummary, Section, Source } from './drafts'
import type { ProducerRoute } from './producers'
import { DirectionDetails } from './DirectionDetails'
import { Locale, useText } from './locale'
import { GenerationPanel } from './GenerationPanel'
import { LyricAnalysisPanel } from './LyricAnalysisPanel'
import type { GenerationHistoryLanguage } from './generations'
import './drafts.css'
import { VersionTree } from './VersionTree'
import { DraftSources } from './VersionReuse'
import { draftNavigationLabels, reuseCopy, seedDraft } from './reuse'
import type { DraftSeed, ReuseChoice } from './reuse'
import { ProjectLibrary } from './ProjectLibrary'
import './projectBudget.css'
import './projectTakeComparison.css'

type Navigate = (route: ProducerRoute | DraftRoute) => void

// The editor also lives inside a conversation, so its URL alone cannot tell
// the app whether leaving would discard lyrics.
export const DraftLeaveGuard = createContext<RefObject<(() => boolean) | null> | null>(null)

type Option = { id: string, name?: string, title?: string }

function Picker({ api, path, label, create, selected, choose }: {
  api: RequestApi
  path: string
  label: string
  create: string
  selected: Option | null
  choose: (option: Option | null) => void
}) {
  const t = useText()
  const [page, setPage] = useState(0)
  const url = `${path}?limit=21&offset=${page * 20}`
  return (
    <Load<Option[]> api={api} key={url} url={url} loading={t('Loading options…', '正在读取选项…')}>
      {items => {
        const options = items.slice(0, 20)
        if (selected && !options.some(o => o.id === selected.id)) options.unshift(selected)
        return (
          <div>
            <label>{label}
              <select value={selected?.id ?? ''} onChange={e => choose(options.find(o => o.id === e.target.value) ?? null)}>
                <option value="">＋ {create}</option>
                {options.map(o => <option key={o.id} value={o.id}>{o.name ?? o.title}</option>)}
              </select>
            </label>
            <Pages page={page} more={items.length > 20} change={setPage} />
          </div>
        )
      }}
    </Load>
  )
}

function Pages({ page, more, change }: { page: number, more: boolean, change: (page: number) => void }) {
  const t = useText()
  return (page > 0 || more) && (
    <div className="draft-pages">
      <button type="button" disabled={!page} onClick={() => change(page - 1)}>{t('Previous', '上一页')}</button>
      <span>{page + 1}</span>
      <button type="button" disabled={!more} onClick={() => change(page + 1)}>{t('Next', '下一页')}</button>
    </div>
  )
}

type EditorProps = { api: RequestApi, navigate: Navigate } & (
  | { draft: Draft, source?: never, back?: never }
  | { draft?: never, source: Source, back: () => void }
)

export function DraftEditor(props: EditorProps) {
  const [saved, setSaved] = useState(props.draft)
  const [seed, setSeed] = useState<DraftSeed>()
  const editor: EditorProps = seed
    ? { api: props.api, navigate: props.navigate, source: seed.source, back: () => setSeed(undefined) }
    : saved ? { api: props.api, navigate: props.navigate, draft: saved } : props
  return <DraftForm key={seed ? 'reuse' : 'original'} {...editor} seed={seed} onSave={setSaved}
    onReuse={choice => saved && setSeed(seedDraft(saved, choice))} />
}

function DraftForm({ api, navigate, draft: saved, source, back, seed, onSave, onReuse }: EditorProps & {
  seed?: DraftSeed, onSave: (draft: Draft) => void, onReuse: (choice: ReuseChoice) => void
}) {
  const t = useText()
  const lang = useContext(Locale)
  const copy = reuseCopy[lang]
  const reuse = saved?.reuse ?? seed?.source.reuse
  const backLabel = seed ? draftNavigationLabels(seed.source.reuse, lang).back
    : back ? t('Back to directions', '返回创作方向') : t('All drafts', '全部草稿')
  const [latest, setLatest] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [draftRemoved, setDraftRemoved] = useState(false)
  const [deletedVersions, setDeletedVersions] = useState<ReadonlySet<string>>()
  const generationLanguage = useState<GenerationHistoryLanguage>()
  const [id] = useState(() => saved?.id ?? crypto.randomUUID())
  const [project, setProject] = useState<Option | null>(seed?.project ?? null)
  const [song, setSong] = useState<Option | null>(seed?.song ?? null)
  const [name, setName] = useState('')
  const item = (saved ?? source).direction
  const [title, setTitle] = useState(item.title)
  const [sections, setSections] = useState<Section[]>(() => saved?.sections ?? [seed?.section ?? {kind: 'verse', text: ''}])
  const [editNumber, setEditNumber] = useState(0)
  const [dirty, setDirty] = useState(false)
  const { run, busy, error } = useAction()
  const guardRef = useContext(DraftLeaveGuard)
  const mayLeave = useCallback(() => !busy && (!dirty ||
    window.confirm(t('Discard your unsaved changes?', '放弃未保存的修改？'))), [busy, dirty, t])
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  useEffect(() => {
    if (!guardRef) return
    guardRef.current = mayLeave
    return () => { guardRef.current = null }
  }, [guardRef, mayLeave])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function update(next: Section[]) {
    setDirty(true)
    setEditNumber(n => n + 1)
    setSections(next)
  }

  function patch(index: number, change: Partial<Section>) {
    update(sections.map((section, i) => i === index ? { ...section, ...change } : section))
  }

  function leave() {
    if (!mayLeave()) return
    if (back) back()
    else navigate('/drafts')
  }

  const canSave = validSections(sections) && (saved ? dirty :
    (project || name.trim()) && (song || title.trim()))
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSave || busy || deleting || draftRemoved) return
    const start = source && { ...source, ...destination(project?.id ?? '', name, song?.id ?? '', title) }
    const payload = draftPayload(sections, saved?.revision ?? 0, start)
    void run(signal => api<Draft>(`/api/drafts/${id}`, {
      method: 'PUT', signal, body: JSON.stringify(payload),
    }), next => {
      setDirty(false)
      if (!saved) navigate(`/drafts/${next.id}`)
      else onSave(next)
    })
  }

  return (
    <form className="draft-editor" onSubmit={submit}>
      <div className="draft-head">
        <div>
          <p>{saved ? `${saved.project_name} · V${saved.version_number}` : t('New lyric draft', '新歌词草稿')}</p>
          <h1 tabIndex={-1} ref={heading}>{saved?.song_title ?? item.title}</h1>
        </div>
        <button className="secondary-button" type="button" disabled={busy} onClick={leave}>
          {backLabel}
        </button>
      </div>
      {!draftRemoved && <fieldset className="draft-layout" disabled={busy || deleting}>
        <aside>
          {/* Section edits mark themselves dirty. Queue controls never edit the draft. */}
          {!saved && <div className="draft-target" onChange={() => setDirty(true)}>
            <Picker api={api} path="/api/projects" label={t('Project', '项目')} create={t('New project', '新建项目')}
              selected={project} choose={next => { setProject(next); setSong(null) }} />
            {!project && <label>{t('Project name', '项目名称')}
              <input required maxLength={120} value={name} onChange={e => setName(e.target.value)}
                placeholder={t('Name this project', '输入项目名称')} />
            </label>}
            {project && <Picker api={api} key={project.id} path={`/api/projects/${project.id}/songs`}
              label={t('Song', '歌曲')} create={t('New song', '新建歌曲')} selected={song} choose={setSong} />}
            {!song && <label>{t('New song title', '新歌名')}
              <input required maxLength={120} value={title} onChange={e => setTitle(e.target.value)} />
            </label>}
          </div>}
          <details className="draft-direction" open>
            <summary>{t('Direction', '创作方向')} · {item.title}</summary>
            <DirectionDetails item={item} />
          </details>
          {reuse && <DraftSources reuse={reuse} open={saved ? () => {
            if (mayLeave()) navigate(`/drafts/${reuse.base_draft_id}`)
          } : undefined} />}
          {saved && <GenerationPanel key={saved.revision} api={api} draft={saved} dirty={dirty}
            deletedVersions={deletedVersions} language={generationLanguage} onVersion={setLatest} />}
        </aside>
        <section className="draft-paper" aria-label={t('Lyrics', '歌词')}>
          <div className="draft-line">
            <h2>{t('Lyrics', '歌词')}</h2>
            <span>{sections.length} / 32 {t('sections', '段')}</span>
          </div>
          {sections.map((section, i) => {
            const { kind, text } = section
            const locked = section === seed?.section
            return <div className="draft-section" key={i}>
              <div className="draft-line">
                <b>{String(i + 1).padStart(2, '0')}</b>
                <select value={kind} disabled={locked} aria-label={t('Section type', '段落类型') + ' ' + (i + 1)}
                  onChange={e => patch(i, {kind: e.target.value as Section['kind']})}>
                  {Object.entries(kinds).map(([key, names]) => <option key={key} value={key}>{t(names[0], names[1])}</option>)}
                </select>
                <button type="button" aria-label={t('Move up', '上移') + ' ' + (i + 1)} disabled={i === 0}
                  onClick={() => update(moveSection(sections, i, -1))}>↑</button>
                <button type="button" aria-label={t('Move down', '下移') + ' ' + (i + 1)} disabled={i === sections.length - 1}
                  onClick={() => update(moveSection(sections, i, 1))}>↓</button>
                <button type="button" aria-label={t('Remove section', '删除段落') + ' ' + (i + 1)} disabled={sections.length === 1 || locked}
                  onClick={() => update(sections.filter((_, index) => index !== i))}>×</button>
              </div>
              {locked && <p>{copy.locked}</p>}
              <textarea required={!locked} readOnly={locked} rows={4} value={text} onChange={e => patch(i, {text: e.target.value})}
                placeholder={t('Write a line, then press Enter for the next…', '写下一句歌词，回车换行…')}
                aria-label={t('Lyrics', '歌词') + ' ' + (i + 1)} />
              <p className={text && !validSections([section]) ? 'form-error' : ''}>{[...text].length} / 4000</p>
            </div>
          })}
          <button type="button" className="secondary-button" disabled={sections.length === 32}
            onClick={() => update([...sections, nextSection(sections)])}>
            ＋ {t('Add section', '添加段落')}
          </button>
          <LyricAnalysisPanel api={api} sections={sections} revision={editNumber} language={generationLanguage[0] ?? lang} />
          <div className="draft-footer">
            <span role="status">{saved
              ? dirty ? t('Unsaved changes', '更改尚未保存') : t('Saved', '已保存')
              : t('First save creates one version.', '首次保存会新建一个版本。')}</span>
            <button className="primary-button" disabled={busy || !canSave}>
              {busy ? t('Saving…', '保存中…') : t('Save draft', '保存草稿')}
            </button>
          </div>
          {error && <p role="alert" className="form-error">{error}</p>}
        </section>
      </fieldset>}
      {saved && <VersionTree key={saved.id} api={api} songId={saved.song_id} revision={saved.revision}
        currentId={saved.version_id} base={saved.direction} latest={latest}
        generationLanguage={generationLanguage[0]} allowReuse={!busy && !dirty && !draftRemoved} onReuse={onReuse}
        draftRemoved={draftRemoved} onDeleting={setDeleting} onDeleted={ids => {
          if (ids.has(saved.version_id)) setDraftRemoved(true)
          setLatest(null)
          setDeletedVersions(previous => new Set([...(previous ?? []), ...ids]))
        }} />}
    </form>
  )
}

export function DraftSpace(props: {
  session: AuthSession
  setSession: (session: AuthSession | null) => void
  route: DraftRoute
  navigate: Navigate
}) {
  const { route, navigate } = props
  const t = useText()
  const api = useWorkspaceApi(props)
  const [page, setPage] = useState(0)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const url = `/api/drafts?limit=13&offset=${page * 12}`
  return (
    <main className="producer">
      {route === '/drafts' ? (
        <section className="draft-library">
          <div className="draft-head">
            <h1>{t('Lyric drafts', '歌词草稿')}</h1>
            <button className="primary-button" onClick={() => navigate('/producers')}>{t('Start with Banju', '和半句开始创作')}</button>
          </div>
          <Load<DraftSummary[]> key={url + ':' + libraryRevision} api={api} url={url} loading={t('Loading drafts…', '正在读取草稿…')}>
            {items => <>
              {!items.length && <p>{t('Choose a direction in Banju and save your lyrics to see them here.', '在半句选一个方向，保存的歌词会显示在这里。')}</p>}
              {items.slice(0, 12).map(item => (
                <button className="draft-entry" key={item.id} onClick={() => navigate(`/drafts/${item.id}`)}>
                  <span><small>{item.project_name}</small><strong>{item.song_title}</strong></span>
                  <span>V{item.version_number} ↗</span>
                </button>
              ))}
              <Pages page={page} more={items.length > 12} change={setPage} />
            </>}
          </Load>
          <ProjectLibrary api={api} onProjectsChanged={() => {
            setPage(0)
            setLibraryRevision(value => value + 1)
          }} />
        </section>
      ) : (
        <Load<Draft> key={route} api={api} url={`/api${route}`} loading={t('Opening draft…', '正在恢复草稿…')}>
          {draft => <DraftEditor draft={draft} api={api} navigate={navigate} />}
        </Load>
      )}
    </main>
  )
}
