import { useState } from 'react'
import { jobBatchCopy, jobLimit, selectionAction } from './generationBatch'
import type { JobReceipt, JobSelection } from './generationBatch'
import { generationHistoryCopy, generationHistoryStatus } from './generations'
import type { GenerationHistory, GenerationHistoryLanguage } from './generations'

export type SelectionControls = {
  ready: boolean
  pending?: 'quote' | 'confirm'
  error?: 'error' | 'unknown' | 'stale'
  clearError: () => void
  submit: (input: JobSelection, done: (result: JobReceipt) => void) => void
}

type Choice = Pick<GenerationHistory, 'id' | 'revision' | 'status'>

export function useJobSelection(controls: SelectionControls, rows: GenerationHistory[], hasCandidates: boolean,
  lang: GenerationHistoryLanguage, queueVersion: number, busy: boolean) {
  const [choices, setChoices] = useState<Choice[]>([])
  const [result, setResult] = useState<JobReceipt>()
  const copy = jobBatchCopy[lang]
  const revision = generationHistoryCopy[lang].revision
  const finished = result?.preview === false
  const selected = finished ? [] : choices
  const action = selected.length ? selectionAction(selected[0].status) : undefined
  const current = new Map(rows.map(row => [row.id, row]))
  const changed = selected.some(({ id, revision, status }) => {
    const row = current.get(id)
    return row?.revision !== revision || row.status !== status
  })
  const stale = !finished && (changed || (!!result && result.queue_version !== queueVersion))
  const quote = result?.preview && !stale ? result : undefined
  const shown = finished ? result : quote
  const total = shown?.items.reduce((sum, item) => sum + item.credits, 0) ?? 0
  const retry = shown?.action === 'retry'
  const label = finished ? retry ? copy.reserved : copy.refunded : retry ? copy.reserve : copy.refund

  function change(next: Choice[]) {
    controls.clearError()
    setResult(undefined)
    setChoices(next)
  }

  function submit(confirm: boolean) {
    if (busy || changed || !action || !controls.ready || (confirm && (!quote || !total))) return
    // A lost acknowledgement requires a fresh quote. Never reuse the old confirm button.
    setResult(undefined)
    controls.submit({
      action, queue_version: queueVersion, job_ids: selected.map(row => row.id),
      confirmed_credits: confirm ? quote?.items.map(item => item.credits) : undefined,
    }, setResult)
  }

  function toggle({ id, status, revision: number }: Choice, awaiting: boolean) {
    const kind = selectionAction(status)
    const chosen = selected.some(row => row.id === id)
    if (!kind && !chosen) return null
    const blocked = !chosen && (awaiting || !controls.ready || selected.length >= jobLimit ||
      (!!action && kind !== action))
    return <button type="button" className="secondary-button job-choice" aria-pressed={chosen}
      aria-label={`${copy.select} · ${revision} ${number} · ${id}`} disabled={busy || blocked}
      onClick={() => change(chosen ? selected.filter(row => row.id !== id)
        : [...selected, { id, status, revision: number }])}>
      {chosen && '✓ '}{copy.select} · {id.slice(0, 8)}
    </button>
  }

  const panel = <section className="job-selection" aria-label={copy.title} aria-busy={!!controls.pending}>
    <h4>{finished ? copy.results : copy.title} · {choices.length}</h4>
    {!choices.length && <p>{hasCandidates ? copy.hint : copy.empty}</p>}
    {selected.length === jobLimit && <p>{copy.limit}</p>}
    {choices.length > 0 && <>
      {shown && <strong role="status">{label} · {total}</strong>}
      {quote && <p>{total ? copy.review : copy.none}</p>}
      <ul>
        {choices.map(({ id, revision: number, status }, index) => {
          const item = shown?.items[index]
          return <li key={id}>
            {revision} {number} · {generationHistoryStatus(status, lang)} · <bdi>{id}</bdi>
            {item && <> · <b>{copy[item.status]}</b> · {item.credits}
              {item.replacement_id && <> → <bdi>{item.replacement_id}</bdi></>}</>}
          </li>
        })}
      </ul>
      {controls.pending && <p role="status">{controls.pending === 'quote' ? copy.checking : copy.executing}</p>}
      {(controls.error || stale) && <p role="alert" className="form-error">{copy[controls.error ?? 'stale']}</p>}
      <div>
        {/* A top-up changes the balance without advancing the queue version. */}
        {action && (!quote || quote.items.some(item => item.status === 'insufficient')) &&
          <button type="button" className="secondary-button"
            disabled={busy || !controls.ready || changed} onClick={() => submit(false)}>
            {action === 'retry' ? copy.previewRetry : copy.previewCancel}
          </button>}
        {quote && <button type="button" className="primary-button"
          disabled={busy || !controls.ready || !total} onClick={() => submit(true)}>
          {action === 'retry' ? copy.confirmRetry : copy.confirmCancel}
        </button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => change([])}>
          {copy.clear}
        </button>
      </div>
    </>}
  </section>
  return { panel, toggle }
}
