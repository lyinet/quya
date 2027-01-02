import { useEffect, useRef, useState } from 'react'
import type { RequestApi } from './WorkspaceApi'
import { downloadBlob } from './download'
import { projectBackupPath, type Project, type ProjectLanguage } from './projects'
import { BackupError, readBackup, type BackupReceipt } from './projectBackup'
import { projectBackupCopy } from './projectBackupCopy'
import { restoreBackup, type RestoreDrill } from './projectRestore'
import { exportCopy } from './projectExport'
import { statsCopy } from './projectStats'
import './projectStats.css'

type Props = { api: RequestApi, project: Project, lang: ProjectLanguage, close: () => void }
type Snapshot = { file: Blob, receipt: BackupReceipt }
type Phase = 'creating' | 'checking' | 'restoring'
type Problem = BackupError['reason'] | 'failed' | 'unsupported'

function RestoredVersions({ drill, lang }: { drill: RestoreDrill, lang: ProjectLanguage }) {
  const copy = projectBackupCopy[lang]
  const versions = drill.versions
  const [selected, setSelected] = useState(versions[0]?.id)
  const row = drill.inspect(selected)
  if (!row) return null
  const lyric = row.lyric
  return <div className="backup-preview">
    <label>{copy.inspect}
      <select aria-label={copy.inspect} value={selected} onChange={event => setSelected(event.target.value)}>
        {versions.map(v => <option key={v.id} value={v.id}>{v.title} · V{v.number}</option>)}
      </select>
    </label>
    {row.job && <p>{copy.output}
      {row.job.source_snapshot_revision !== null && ' · R' + row.job.source_snapshot_revision}
      <code>{String(row.job.id)}</code></p>}
    {lyric ? <>
      <p>{lyric.editable === true && <>{copy.head} · R{String(lyric.head_revision)} · </>}
        {copy.notes} · {(lyric.melody as unknown[]).length}</p>
      <blockquote>{(lyric.sections as { text: string }[]).map(s => s.text).join('\n')}</blockquote>
      {!!row.history.length && <details>
        <summary>{copy.history} · {row.history.length}</summary>
        <ul>{row.history.map(node => <li key={String(node.revision)}>
          R{String(node.revision)}
          {node.parent_revision !== null && ' ← R' + node.parent_revision}
          {node.merge_revision !== null && ' + R' + node.merge_revision}
          {node.attached_version_id !== null && <code>{copy.attachments} · {String(node.attached_version_id)}</code>}
        </li>)}</ul>
      </details>}
    </> : <p>{copy.noLyrics}</p>}
  </div>
}

export function ProjectBackupPanel({ api, project, lang, close }: Props) {
  const copy = projectBackupCopy[lang]
  const archive = exportCopy[lang]
  const stats = statsCopy[lang]
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [phase, setPhase] = useState<Phase>()
  const [problem, setProblem] = useState<Problem>()
  const [download, setDownload] = useState<'started' | 'blocked'>()
  const [drill, setDrill] = useState<RestoreDrill>()
  const [removed, setRemoved] = useState<number>()
  const pending = useRef<AbortController | null>(null)
  const sandbox = useRef<RestoreDrill | null>(null)

  useEffect(() => () => {
    pending.current?.abort()
    sandbox.current?.undo()
  }, [])

  async function run(action: Phase, source?: Blob) {
    if (pending.current || sandbox.current) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setDownload(undefined)
    setRemoved(undefined)
    setProblem(undefined)
    setPhase(action)
    if (action !== 'restoring') setSnapshot(undefined)
    try {
      if (!globalThis.crypto?.subtle || !globalThis.crypto.randomUUID) {
        setProblem('unsupported')
        return
      }
      if (action === 'restoring' && snapshot) {
        const restored = await restoreBackup(snapshot.file, snapshot.receipt, signal)
        if (signal.aborted) {
          restored.undo()
          return
        }
        sandbox.current = restored
        setDrill(restored)
      } else {
        const file = source ?? await api<Blob>(projectBackupPath(project.id), {
          signal, responseType: 'blob', redirect: 'error',
        })
        if (signal.aborted) return
        setPhase('checking')
        const { receipt } = await readBackup(file, project.id, signal)
        if (!signal.aborted) setSnapshot({ file, receipt })
      }
    } catch (error) {
      if (!signal.aborted) {
        setSnapshot(undefined)
        setProblem(error instanceof BackupError ? error.reason : 'failed')
      }
    } finally {
      pending.current = null
      if (!signal.aborted) setPhase(undefined)
    }
  }

  function save() {
    if (!snapshot) return
    try {
      downloadBlob('quya-backup-' + snapshot.receipt.id + '.tar', snapshot.file)
      setDownload('started')
    } catch {
      setDownload('blocked')
    }
  }

  function undo() {
    if (!sandbox.current) return
    setRemoved(sandbox.current.undo())
    sandbox.current = null
    setDrill(undefined)
  }

  const info = snapshot?.receipt
  const counts = drill?.counts ?? info?.entries.map(item => item.records)
  const labels = [copy.projects, stats.song_count, stats.version_count, archive.lyrics, stats.job_count, copy.history]
  return <section className="project-stats project-export project-backup" aria-label={copy.open} aria-busy={!!phase}>
    <div className="draft-head">
      <h4>{copy.open} · <bdi>{project.name}</bdi></h4>
      <button type="button" className="text-button" onClick={close}>{copy.close}</button>
    </div>
    <p>{copy.scope}</p>
    <p>{copy.isolation}</p>
    <div className="account-actions">
      <button type="button" className="secondary-button" disabled={!!phase || !!drill}
        onClick={() => void run('creating')}>{copy.create}</button>
      <label>{copy.choose}
        <input aria-label={copy.choose} type="file" accept=".tar,application/x-tar" disabled={!!phase || !!drill}
          onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void run('checking', file)
          }} />
      </label>
    </div>
    {phase && <p role="status">{copy[phase]}</p>}
    {problem && <p role="alert">{problem === 'unsupported' ? archive.unsupported : copy[problem]}</p>}
    {info && counts && <>
      <p role="status"><strong>{copy.verified}</strong> · {copy.version} · <bdi>{info.name}</bdi></p>
      <p>{copy.captured} · <time dateTime={info.captured}>{new Date(info.captured).toLocaleString(lang)}</time></p>
      <code>{info.id}</code>
      <details>
        <summary>{archive.manifest} · SHA-256</summary>
        <p>{copy.digest}</p><code>{info.digest}</code>
        <ul>{info.entries.map(entry => <li key={entry.path}>
          {entry.path} · {archive.records} {entry.records} · {archive.bytes} {entry.bytes}
          <code>{entry.sha256}</code>
        </li>)}</ul>
      </details>
      {drill && <div role="status">
        <h5>{copy.success} · {copy.restored.replace('{count}', String(drill.total))}</h5>
        <p>{copy.namespace} · <code>{drill.namespace}</code></p>
        <p>{copy.readback}</p>
      </div>}
      <dl className="project-totals">
        {labels.map((label, i) => <div key={label}><dt>{label}</dt><dd>{counts[i]}</dd></div>)}
        <div><dt>{copy.drafts}</dt><dd>{(drill ?? info).drafts}</dd></div>
        <div><dt>{copy.attachments}</dt><dd>{(drill ?? info).attachments}</dd></div>
      </dl>
      {drill && <RestoredVersions drill={drill} lang={lang} />}
      {removed !== undefined && <p role="status">{copy.removed.replace('{count}', String(removed))}</p>}
      {download && <p role={download === 'blocked' ? 'alert' : 'status'}>{archive[download]}</p>}
      <div className="account-actions">
        <button type="button" disabled={!!phase} className="secondary-button" onClick={save}>{copy.download}</button>
        {drill ? <button type="button" className="secondary-button" onClick={undo}>{copy.undo}</button> : <>
          <button type="button" disabled={!!phase} className="text-button"
            onClick={() => void run('checking', snapshot?.file)}>{copy.verify}</button>
          <button type="button" disabled={!!phase} className="primary-button"
            onClick={() => void run('restoring')}>{copy.run}</button>
        </>}
      </div>
    </>}
  </section>
}
