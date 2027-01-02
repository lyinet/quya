import { useState } from 'react'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { batchCopy, batchLimit, sendVersionBatch } from './versionBatch'
import type { BatchAction, VersionOutcome } from './versionBatch'
import { versionCopy } from './versions'
import type { VersionLanguage, VersionNode } from './versions'

type Item = VersionOutcome & { number: number }
type Preview = { nodes: VersionNode[], items: Item[] }

export function useVersionBatch({ api, songId, nodes, currentId, lang, disabled, canDeleteCurrent,
  apply, setDeleting }: {
  api: RequestApi
  songId: string
  nodes: VersionNode[]
  currentId: string
  lang: VersionLanguage
  disabled: boolean
  canDeleteCurrent: boolean
  apply: (items: VersionOutcome[]) => void
  setDeleting?: (pending: boolean) => void
}) {
  const copy = batchCopy[lang]
  const labels = versionCopy[lang]
  const [ids, setIds] = useState<string[]>([])
  const [review, setReview] = useState<Preview>()
  const [results, setResults] = useState<Item[]>([])
  const { busy, run, error, clearError } = useAction()
  const locked = disabled || busy
  const byId = new Map(nodes.map(node => [node.id, node]))
  const selected = ids.filter(id => byId.has(id))
  // Filter and sort changes preserve the selection. Any new tree snapshot
  // invalidates confirmation, even when the same IDs are still visible.
  const preview = review?.nodes === nodes ? review.items : undefined
  const ready = preview?.filter(item => item.status === 'ready').map(item => item.version_id) ?? []
  const unsaved = ready.includes(currentId) && !canDeleteCurrent

  function change(next: string[]) {
    setIds(next)
    setReview(undefined)
    setResults([])
    clearError()
  }

  function toggle(node: VersionNode) {
    const active = selected.includes(node.id)
    return <button type="button" aria-pressed={active} aria-label={`${copy.select} V${node.version_number}`}
      disabled={locked || (!active && selected.length >= batchLimit)}
      onClick={() => change(active ? selected.filter(id => id !== node.id) : [...selected, node.id])}>
      {active && <span aria-hidden="true">✓ </span>}{copy.select}
    </button>
  }

  function submit(action: BatchAction) {
    const deleting = action === 'delete'
    const target = deleting ? ready : selected
    if (locked || !target.length || (deleting && unsaved)) return
    setReview(undefined)
    setResults([])
    void run(async signal => {
      if (deleting) setDeleting?.(true)
      try {
        return await sendVersionBatch(api, songId, action, target, signal)
      } finally {
        if (deleting && !signal.aborted) setDeleting?.(false)
      }
    }, response => {
      const items = response.map(item => ({ ...item, number: byId.get(item.version_id)!.version_number }))
      if (action === 'preview_delete') {
        setReview({ nodes, items })
        return
      }
      // Keep blocked entries in the final report without sending them for deletion.
      const confirmed = new Map(items.map(item => [item.version_id, item]))
      setResults(deleting && preview ? preview.map(item => confirmed.get(item.version_id) ?? item) : items)
      setIds([])
      apply(response)
    })
  }

  const panel = <section className="version-batch" aria-label={copy.title}>
    <div className="version-toolbar">
      <strong>{copy.title}</strong>
      <button type="button" disabled={locked || !selected.length} onClick={() => change([])}>{copy.clear}</button>
    </div>
    <p role="status">{!nodes.length ? copy.noVersions : !selected.length ? copy.empty :
      `${copy.selected} (${selected.length}) · ${selected.map(id => 'V' + byId.get(id)!.version_number).join(', ')}`}</p>
    {selected.length >= batchLimit && <p>{copy.limit}</p>}
    {!preview && <div className="version-actions">
      <button type="button" disabled={locked || !selected.length} onClick={() => submit('favorite')}>{copy.favorite}</button>
      <button type="button" disabled={locked || !selected.length} onClick={() => submit('unfavorite')}>{copy.unfavorite}</button>
      <button type="button" disabled={locked || !selected.length} onClick={() => submit('preview_delete')}>{copy.preview}</button>
    </div>}
    {busy && <p role="status">{copy.pending}</p>}
    {error && <p role="alert" className="form-error">{copy.failed}</p>}
    {preview && <div role="group" aria-label={copy.review}>
      <strong>{copy.review}</strong>
      <ul>{preview.map(item => {
        const node = byId.get(item.version_id)!
        return <li key={item.version_id}>
          V{item.number}{node.change_summary && <> · <bdi>{node.change_summary}</bdi></>}
          {node.id === currentId && <> · {labels.current}</>}{node.is_release && <> · {labels.release}</>}
          {' · '}{copy[item.status]}
        </li>
      })}</ul>
      <p role="status">{!ready.length ? copy.none : unsaved ? copy.dirty : copy.warning}</p>
      <div className="version-actions">
        <button type="button" disabled={locked || !ready.length || unsaved} onClick={() => submit('delete')}>{copy.confirm}</button>
        <button type="button" disabled={busy} onClick={() => setReview(undefined)}>{copy.cancel}</button>
      </div>
    </div>}
    {!!results.length && <div role="status">
      <strong>{copy.results}</strong>
      <ul>{results.map(item => <li key={item.version_id}>V{item.number} · {copy[item.status]}</li>)}</ul>
    </div>}
  </section>
  return { panel, toggle, busy }
}
