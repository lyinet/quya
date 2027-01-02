import { useEffect, useRef, useState } from 'react'
import { downloadBlob } from './download'
import { generationHistoryCopy, providerProfile } from './generations'
import { exportCopy } from './projectExport'
import type { ProjectLanguage } from './projects'
import { buildReleaseArchive } from './releaseArchive'
import { checkRelease, promptLimit } from './releasePackage'
import type { ReleaseCatalog, ReleaseEdits } from './releasePackage'
import { releasePackageCopy } from './releasePackageCopy'
import './releasePackage.css'

type Package = Awaited<ReturnType<typeof buildReleaseArchive>>

export function ReleasePackageEditor({ catalog, lang }: { catalog: ReleaseCatalog, lang: ProjectLanguage }) {
  const copy = releasePackageCopy[lang]
  const common = exportCopy[lang]
  const [edits, setEdits] = useState<ReleaseEdits>(() => new Map())
  const [result, setResult] = useState<Package | 'building' | 'failed'>()
  const [notice, setNotice] = useState<'started' | 'blocked'>()
  const current = useRef<AbortController | null>(null)
  const { tracks, named, complete, ready } = checkRelease(catalog, edits)
  const prepared = typeof result === 'object' ? result : undefined
  useEffect(() => () => current.current?.abort(), [])

  function change(next: ReleaseEdits) {
    current.current?.abort()
    setResult(undefined)
    setNotice(undefined)
    setEdits(next)
  }

  function suggest() {
    const next = new Map(edits)
    for (const { song, prompt } of tracks) {
      if (prompt.trim()) continue
      next.set(song.id, { ...next.get(song.id), prompt: copy.suggestion.replace('{title}', () => song.title) })
    }
    change(next)
  }

  async function prepare() {
    if (!ready || result === 'building') return
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    setResult('building')
    try {
      const archive = await buildReleaseArchive(catalog, edits, controller.signal)
      if (!controller.signal.aborted) setResult(archive)
    } catch {
      if (!controller.signal.aborted) setResult('failed')
    }
  }

  function download() {
    if (!prepared || !ready) return
    try {
      downloadBlob(`quya-release-${catalog.project.id}.tar`, prepared.file)
      setNotice('started')
    } catch {
      setNotice('blocked')
    }
  }

  if (!tracks.length) return <p role="status">{copy.empty}</p>
  return <div className="release-package">
    <div className="release-progress">
      <h5>{copy.preflight}</h5>
      <span role="status">{complete} / {tracks.length} {copy.complete}</span>
    </div>
    {!named && <p role="alert">{copy.projectName}</p>}
    <button type="button" className="secondary-button" disabled={tracks.every(track => track.prompt.trim())}
      onClick={suggest}>{copy.suggest}</button>
    <ol>
      {tracks.map(({ song, selected, prompt, issues }, i) => {
        const edit = edits.get(song.id)
        const label = `${i + 1} · ${song.title}`
        return <li className="release-track" key={song.id}>
          <div className="release-progress">
            <strong><bdi>{label}</bdi></strong>
            {!issues.length && <span>✓ {copy.ready}</span>}
          </div>
          {song.versions.length > 0 && <label>{copy.version}
            <select value={selected?.info.version_id ?? ''} aria-label={copy.version + ' ' + label}
              onChange={e => change(new Map(edits).set(song.id, { ...edit, versionId: e.target.value }))}>
              {song.versions.map(({ info, generated }) =>
                <option key={info.version_id} value={info.version_id}>
                  V{info.version_number} · {info.is_release ? copy.release : generated ? copy.preview : copy.draft}
                </option>)}
            </select>
          </label>}
          {selected?.lyrics && <p>{copy.revision} {selected.lyrics.revision}
            {selected.job && <> · {selected.job.provider === 'mock' ? copy.mock : selected.job.provider}
              {' · '}{selected.job.model} · {generationHistoryCopy[lang][providerProfile(selected.job.provider_profile)]}</>}
          </p>}
          <label>{copy.prompt} · {[...prompt].length} / {promptLimit}
            <textarea rows={3} placeholder={copy.placeholder} value={prompt} aria-label={copy.prompt + ' ' + label}
              aria-invalid={issues.includes('invalidPrompt') || issues.includes('missingPrompt')}
              onChange={e => change(new Map(edits).set(song.id, { ...edit, prompt: e.target.value }))} />
          </label>
          {issues.length > 0 && <ul className="release-issues">
            {issues.map(issue => <li key={issue}>{copy[issue]}</li>)}
          </ul>}
        </li>
      })}
    </ol>
    {result === 'failed' && <p role="alert">{copy.failed}</p>}
    {prepared ? <>
      <p role="status">{copy.verified}</p>
      <details open>
        <summary>{copy.manifest} · SHA-256</summary>
        <ul>{prepared.manifest.files.map(entry => <li key={entry.path}>
          <b>{entry.path}</b> · {common.records} {entry.records} · {common.bytes} {entry.bytes}
          <code>{entry.sha256}</code>
        </li>)}</ul>
        <b>manifest.json</b><code>{prepared.digest}</code>
      </details>
      <button type="button" className="primary-button" onClick={download}>{copy.download}</button>
    </> : <button type="button" className="primary-button" disabled={!ready || result === 'building'}
      onClick={prepare}>{result === 'building' ? copy.building : copy.prepare}</button>}
    {notice && <p role={notice === 'blocked' ? 'alert' : 'status'}>{common[notice]}</p>}
  </div>
}
