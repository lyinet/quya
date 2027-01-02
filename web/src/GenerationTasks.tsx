import {
  generationHistoryCopy, generationHistoryStatus, isActive, savedVersion, taskPercent,
} from './generations'
import type { Generation, GenerationHistoryLanguage } from './generations'
import { generationTaskCopy } from './generationTaskCopy'

type Props = {
  draftId: string
  lang: GenerationHistoryLanguage
  history?: Generation[]
  current?: Generation
  deletedVersions?: ReadonlySet<string>
  busy: boolean
  pending?: string
  error?: string
  refresh: () => void
  change: (job: Generation, attached: boolean) => void
  cancel: (job: Generation) => void
  retry: (job: Generation) => void
}

// History is song-wide. Never infer draft membership from a revision number.
export function GenerationTasks({ draftId, lang, history, current, deletedVersions, busy,
  pending, error, refresh, change, cancel, retry }: Props) {
  const copy = generationTaskCopy[lang]
  const labels = generationHistoryCopy[lang]
  const rows = history?.filter(item => item.source_draft_id === draftId) ?? []
  if (current?.source_draft_id === draftId) {
    const index = rows.findIndex(item => item.id === current.id)
    // SSE can be ahead of the list. Once complete, the list can reflect an
    // attachment made in another tab or a deleted version.
    if (index < 0) rows.unshift(current)
    else if (isActive(rows[index])) rows[index] = current
  }
  const latest = new Set<number>()
  return <section className="generation-tasks" lang={lang} aria-label={copy.tasks}>
    <div className="task-heading">
      <h3>{copy.tasks}</h3>
      <button type="button" className="secondary-button" disabled={busy} onClick={refresh}>{copy.refresh}</button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!rows.length && <p>{history ? copy.empty : labels.loading}</p>}
    {rows.length > 0 && <>
      <p>{copy.hint}</p>
      <ol>
        {rows.map(item => {
          const first = !latest.has(item.revision)
          latest.add(item.revision)
          const snapshot = item.snapshot_revision
          const version = savedVersion(item)
          const link = item.attached_version_id && !deletedVersions?.has(item.attached_version_id)
            ? item.attached_version_id : null
          const attached = !!link && link === item.version_id
          const ownControls = current?.id !== item.id
          const active = isActive(item)
          const progress = item.progress_percent ?? taskPercent(item)
          const status = generationHistoryStatus(item.status, lang)
          return <li key={item.id} className={attached ? 'task-attached' : undefined}>
            <div className="task-heading">
              <strong>R{snapshot ?? item.revision}{version && ` · V${version}`}</strong>
              <span>{status}{(active || version) && ` · ${progress}%`}</span>
            </div>
            {active && item.stage && <span>{labels[item.stage]}</span>}
            {active && ownControls && <>
              <progress aria-label={labels.progress} max={100} value={progress} />
              <button type="button" className="secondary-button" disabled={busy}
                onClick={() => cancel(item)}>{labels.cancelPreview} · R{item.revision}</button>
            </>}
            {ownControls && first && item.status === 'failed' &&
              <button type="button" className="secondary-button" disabled={busy}
                onClick={() => retry(item)}>{labels.retryGeneration} · R{item.revision}</button>}
            {item.status === 'succeeded' && (!version || !item.version_id || !item.audio_url
              ? <span>{labels.deletedVersion}</span>
              : !snapshot ? <span>{copy.unavailable}</span>
              : link && !attached ? <span>{copy.occupied}</span>
              : <div className="task-heading">
                {attached && <strong>{copy.attached} · R{snapshot} ← V{version}</strong>}
                <button type="button" className="secondary-button" disabled={busy}
                  onClick={() => change(item, !attached)}>
                  {pending === item.id ? copy.pending : attached ? copy.undo : copy.attach}
                </button>
              </div>)}
          </li>
        })}
      </ol>
    </>}
  </section>
}
