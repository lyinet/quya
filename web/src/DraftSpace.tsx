import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import type { AuthSession } from './auth'
import { Load, RequestError, useAction, useWorkspaceApi } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { destination, draftPayload, sameEnergy, validChords, validEnergy, validSections } from './drafts'
import type { Draft, DraftRoute, DraftSummary, Section, Source } from './drafts'
import { sameMelody } from './melody'
import type { MelodyNote } from './melody'
import { alignSections, sameAlignment } from './alignment'
import type { AlignmentSettings, LyricAlignment } from './alignment'
import type { ProducerRoute } from './producers'
import { DirectionDetails } from './DirectionDetails'
import { Locale, useText } from './locale'
import { GenerationPanel } from './GenerationPanel'
import { ProviderComparisonPanel } from './ProviderComparisonPanel'
import { structureCopy } from './lyricStructureCopy'
import { LyricStructureEditor } from './LyricStructureEditor'
import { generationPayload, isGenerationSnapshot } from './generations'
import type { GenerationHistoryLanguage, ProfileSelection } from './generations'
import './drafts.css'
import { VersionTree } from './VersionTree'
import { DraftHistory } from './DraftHistory'
import { historyUrl, validSnapshot, type HeadChange } from './draftHistory'
import { DraftSources } from './VersionReuse'
import { draftNavigationLabels, seedDraft } from './reuse'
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

type Snapshot = { sections: Section[], melody: MelodyNote[], alignment: LyricAlignment | null }

function confirmsSave(draftId: string, saved: Draft | undefined, snapshot: Snapshot, result: Draft) {
  const { sections: submitted, melody, alignment } = snapshot
  const matches = (sections: Section[]) => Array.isArray(sections) && sections.length === submitted.length &&
    submitted.every(({ kind, text, chords = [] }, i) => {
      const actual = sections[i]
      const received = actual?.chords === undefined ? [] : actual.chords
      return actual?.kind === kind && actual.text === text && validChords(received) &&
        validEnergy(actual) && sameEnergy(submitted[i], actual) &&
        received.length === chords.length && chords.every((chord, j) => chord === received[j])
    })
  if (result?.id !== draftId || !matches(result.sections) || !Number.isSafeInteger(result.revision)) return false
  if (!sameMelody(melody, result.melody === undefined && !saved?.melody?.length ? [] : result.melody)) return false
  if ((saved?.alignment && result.alignment === undefined) || !sameAlignment(alignment, result.alignment)) return false
  if (!saved) return result.revision > 0
  // save_draft returns the existing revision for an identical snapshot.
  return result.id === saved.id && result.project_id === saved.project_id && result.song_id === saved.song_id &&
    result.version_id === saved.version_id &&
    (result.revision > saved.revision || (result.revision === saved.revision &&
      matches(saved.sections) && sameMelody(melody, saved.melody ?? []) && sameAlignment(alignment, saved.alignment)))
}

function DraftForm({ api, navigate, draft: saved, source, back, seed, onSave, onReuse }: EditorProps & {
  seed?: DraftSeed, onSave: (draft: Draft) => void, onReuse: (choice: ReuseChoice) => void
}) {
  const t = useText()
  const lang = useContext(Locale)
  const reuse = saved?.reuse ?? seed?.source.reuse
  const backLabel = seed ? draftNavigationLabels(seed.source.reuse, lang).back
    : back ? t('Back to directions', '返回创作方向') : t('All drafts', '全部草稿')
  const [latest, setLatest] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [draftRemoved, setDraftRemoved] = useState(false)
  const [deletedVersions, setDeletedVersions] = useState<ReadonlySet<string>>()
  const generationLanguage = useState<GenerationHistoryLanguage>()
  const [unconfirmedSubmission, setUnconfirmedSubmission] = useState(false)
  const [id] = useState(() => saved?.id ?? crypto.randomUUID())
  const [project, setProject] = useState<Option | null>(seed?.project ?? null)
  const [song, setSong] = useState<Option | null>(seed?.song ?? null)
  const [name, setName] = useState('')
  const item = (saved ?? source).direction
  const [title, setTitle] = useState(item.title)
  const [sections, setSections] = useState<Section[]>(() => saved?.sections ?? [seed?.section ?? {kind: 'verse', text: ''}])
  const [melody, setMelody] = useState<MelodyNote[]>(() => saved?.melody ?? [])
  const [alignment, setAlignment] = useState<AlignmentSettings | null>(() => saved?.alignment?.settings ?? null)
  const [editNumber, setEditNumber] = useState(0)
  const [origins, setOrigins] = useState<(number | null)[]>()
  const [dirty, setDirty] = useState(false)
  const { run, busy: saving, error, errorCode, clearError } = useAction()
  const history = useAction()
  const busy = saving || history.busy
  const [editorKey, setEditorKey] = useState(0)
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
    if (next === sections) return
    setDirty(true)
    setEditNumber(n => n + 1)
    setSections(next)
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
    if (canSave) persist(sections)
  }

  function persist(nextSections: Section[], generate?: ProfileSelection) {
    if (busy || deleting || draftRemoved || !validSections(nextSections)) return
    history.clearError()
    const start = source && { ...source, ...destination(project?.id ?? '', name, song?.id ?? '', title) }
    const payload = {
      ...draftPayload(nextSections, saved?.revision ?? 0, start),
      ...(saved && origins && { section_origins: origins }),
      ...((melody.length || saved?.melody?.length) && { melody }),
      ...((alignment || saved?.alignment) && { alignment }),
    }
    // Rhyme replacement submits the new text before the editor state has updated.
    const snapshot = { sections: nextSections, melody, alignment: alignment && alignSections(nextSections, alignment) }
    void run(async signal => {
      const result = await api<Draft>(`/api/drafts/${id}`, {
        method: 'PUT', signal, body: JSON.stringify(payload),
      })
      if (!confirmsSave(id, saved, snapshot, result)) {
        throw new RequestError(structureCopy.en.unconfirmed, structureCopy.zh.unconfirmed, undefined, 'draft_unconfirmed')
      }
      // A successful save stands even if the subsequent submission loses its
      // response. Never post an unconfirmed revision or retry automatically.
      if (generate && saved) {
        signal.throwIfAborted()
        try {
          const receipt = await api<unknown>('/api/generations', {
            method: 'POST', signal, body: JSON.stringify(generationPayload(result, undefined, false, generate)),
          })
          if (isGenerationSnapshot(receipt) && receipt.revision === result.revision &&
              receipt.source_draft_id === id && receipt.snapshot_revision === (result.head_revision ?? result.revision)) {
            return { next: { ...result, generation_id: receipt.id }, unconfirmed: false }
          }
        } catch {
          signal.throwIfAborted()
        }
        return { next: result, unconfirmed: true }
      }
      return { next: result, unconfirmed: false }
    }, ({ next, unconfirmed }) => {
      setUnconfirmedSubmission(unconfirmed)
      setOrigins(undefined)
      setDirty(false)
      if (!saved) navigate(`/drafts/${next.id}`)
      else onSave(next)
    })
  }

  function changeHead(change: HeadChange) {
    if (!saved || busy || dirty || deleting || draftRemoved) return
    const { action, source } = change
    const url = historyUrl(saved.id)
    void history.run(async signal => {
      let expected: Snapshot
      if (change.action === 'merge') {
        expected = change.expected
      } else {
        const snapshot = await api<unknown>(url + '/' + source, { signal })
        if (!validSnapshot(snapshot, saved.id, source)) throw new TypeError('Invalid draft snapshot')
        expected = snapshot
      }
      const revision = saved.revision
      const merge = change.action === 'merge' ? { ...change.merge, confirmed: true } : undefined
      const result = await api<Draft>(url, {
        method: 'POST', signal, body: JSON.stringify({ action, source, revision, merge }),
      })
      if (result?.revision !== revision + 1 || result.head_revision !== (action === 'switch' ? source : revision + 1) ||
          result.melody === undefined || result.alignment === undefined ||
          !confirmsSave(saved.id, saved, expected, result)) throw new TypeError('Invalid draft history response')
      return result
    }, next => {
      clearError()
      setSections(next.sections)
      setOrigins(undefined)
      setMelody(next.melody ?? [])
      setAlignment(next.alignment?.settings ?? null)
      setEditNumber(n => n + 1)
      // Invalidate selections, chord undo history and in-progress drags from the previous snapshot.
      setEditorKey(n => n + 1)
      setUnconfirmedSubmission(false)
      onSave(next)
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
      {saved && !draftRemoved && <ProviderComparisonPanel key={saved.id + ':' + saved.revision}
        api={api} draftId={saved.id} revision={saved.revision} dirty={dirty} locked={busy || deleting}
        lang={generationLanguage[0] ?? lang} />}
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
            saveGenerate={canSave ? profile => persist(sections, profile) : undefined}
            unconfirmedSubmission={unconfirmedSubmission}
            deletedVersions={deletedVersions} language={generationLanguage} onVersion={setLatest} />}
        </aside>
        <LyricStructureEditor key={editorKey} api={api} sections={sections} update={update} lockedSection={seed?.section}
          saved={saved} origins={origins} onArrange={setOrigins}
          melody={melody} editMelody={next => { setMelody(next); setDirty(true) }}
          alignment={alignment} editAlignment={next => { setAlignment(next); setDirty(true) }}
          saveReplacement={saved && validSections(sections) ? persist : undefined}
          revision={saved?.revision} analysisLanguage={generationLanguage[0]} editNumber={editNumber}
          dirty={dirty} busy={busy} canSave={Boolean(canSave)} error={error}
          unconfirmed={errorCode === 'draft_unconfirmed'}
          hasArrangement={!!saved?.sections.some(s => s.energy_plan || s.arrangement)} />
      </fieldset>}
      {saved && !draftRemoved && <DraftHistory api={api} draft={saved} dirty={dirty} busy={busy || deleting}
        error={history.error ? history.errorStatus === 409 ? 'stale' : 'unconfirmed' : undefined}
        change={changeHead} />}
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
