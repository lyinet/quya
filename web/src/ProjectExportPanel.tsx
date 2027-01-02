import { useEffect, useEffectEvent, useState } from 'react'
import { downloadBlob } from './download'
import { RequestError } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { projectArchivePath } from './projects'
import type { Project, ProjectLanguage } from './projects'
import { exportCopy, verifyProjectArchive } from './projectExport'
import type { ProjectFile } from './projectExport'
import { statsCopy } from './projectStats'
import './projectStats.css'

type Props = { api: RequestApi, project: Project, lang: ProjectLanguage, close: () => void }
type Archive = { file: Blob, entries: ProjectFile[] }
type Phase = 'loading' | 'checking' | 'unavailable' | 'failed' | 'invalid' | 'unsupported'

export function ProjectExportPanel({ api, project, lang, close }: Props) {
  const copy = exportCopy[lang]
  const stats = statsCopy[lang]
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Phase | Archive>('loading')
  const [notice, setNotice] = useState<'started' | 'blocked'>()
  const archive = typeof result === 'string' ? undefined : result
  const busy = result === 'loading' || result === 'checking'
  const id = project.id
  const read = useEffectEvent((signal: AbortSignal) =>
    api<Blob>(projectArchivePath(id), { responseType: 'blob', signal, redirect: 'error' }))

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function prepare() {
      if (!globalThis.crypto?.subtle) {
        setResult('unsupported')
        return
      }
      let file: Blob
      try {
        file = await read(signal)
      } catch (error) {
        if (!signal.aborted) setResult(error instanceof RequestError &&
          (error.status === 403 || error.status === 404) ? 'unavailable' : 'failed')
        return
      }
      if (signal.aborted) return
      setResult('checking')
      try {
        const entries = await verifyProjectArchive(file, id, signal)
        if (!signal.aborted) setResult({ file, entries })
      } catch {
        if (!signal.aborted) setResult('invalid')
      }
    }
    // Strict Mode immediately cleans up a trial mount. Avoid starting the
    // server's full snapshot for a panel already closed in the same turn.
    queueMicrotask(() => { if (!signal.aborted) void prepare() })
    return () => controller.abort()
  }, [id, attempt])

  function download() {
    if (!archive) return
    try {
      downloadBlob(`quya-project-${id}.tar`, archive.file)
      setNotice('started')
    } catch {
      setNotice('blocked')
    }
  }

  return <section className="project-stats project-export" aria-label={copy.open} aria-busy={busy}>
    <div className="draft-head">
      <h4>{copy.open} · <bdi>{project.name}</bdi></h4>
      <button type="button" className="text-button" onClick={close}>{copy.close}</button>
    </div>
    <p>{copy.note}</p>
    {typeof result === 'string' && <p role={busy ? 'status' : 'alert'}>{copy[result]}</p>}
    {archive && <>
      <p role="status">{copy.verified}</p>
      {archive.entries[1].records === 0 ? <p>{copy.empty}</p> : <>
        {archive.entries[2].records === 0 && <p>{copy.noVersions}</p>}
        {archive.entries[3].records === 0 && <p>{copy.noLyrics}</p>}
        {archive.entries[4].records === 0 && <p>{copy.noJobs}</p>}
      </>}
      <dl className="project-totals">
        {[stats.song_count, stats.version_count, copy.lyrics, stats.job_count].map((name, i) =>
          <div key={name}><dt>{name}</dt><dd>{archive.entries[i + 1].records}</dd></div>)}
      </dl>
      <details>
        <summary>{copy.manifest} · SHA-256</summary>
        <ul>{archive.entries.map(entry => <li key={entry.path}>
          <b>{entry.path}</b> · {copy.records} {entry.records} · {copy.bytes} {entry.bytes}
          <code>{entry.sha256}</code>
        </li>)}</ul>
      </details>
    </>}
    {notice && <p role={notice === 'blocked' ? 'alert' : 'status'}>{copy[notice]}</p>}
    {!busy && <div className="account-actions">
      {archive && <button type="button" className="primary-button" onClick={download}>{copy.download}</button>}
      <button type="button" className="text-button" onClick={() => {
        setNotice(undefined)
        setResult('loading')
        setAttempt(n => n + 1)
      }}>{archive ? copy.refresh : copy.retry}</button>
    </div>}
  </section>
}
