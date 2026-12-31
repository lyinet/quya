import { useContext, useEffect, useEffectEvent, useReducer, useState } from 'react'
import { Locale } from './locale'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  comparisonReducer, emptyComparison, loadVersions, needsVersionRead, saveFavorite, saveRating, sides,
  stars, versionCopy, versionFilters, versionMetadata, versionOrders, versionRows, visibleVersionRows,
} from './versions'
import type { Rating, VersionChange, VersionFilter, VersionOrder, VersionRead } from './versions'
import type { Direction } from './producers'
import { VersionComparison } from './VersionComparison'
import { ReusePanel } from './VersionReuse'
import { reuseCopy } from './reuse'
import type { ReuseChoice } from './reuse'
import './versions.css'

interface Props {
  api: RequestApi
  songId: string
  currentId: string
  base: Direction
  latest: number | null
  allowReuse: boolean
  onReuse: (choice: ReuseChoice) => void
}

function VersionRating({ name, rating, disabled, onChange }: {
  name: string
  rating: Rating | null
  disabled: boolean
  onChange: (value: Rating | null) => void
}) {
  const copy = versionCopy[useContext(Locale)]
  return (
    <div className="version-rating" role="group" aria-label={`${name} · ${copy.rating}`}>
      {stars.map(score => {
        const label = `${name} · ${copy.rating} ${score}/5`
        return <button type="button" key={score} title={label} aria-label={label}
          aria-pressed={rating === score} disabled={disabled} onClick={() => onChange(score)}>
          <span aria-hidden="true">{score <= (rating ?? 0) ? '★' : '☆'}</span>
        </button>
      })}
      {rating == null ? <span>{copy.unrated}</span> : (
        <button type="button" aria-label={`${copy.clearRating} ${name}`}
          disabled={disabled} onClick={() => onChange(null)}>
          {copy.clearRating}
        </button>
      )}
    </div>
  )
}

export function VersionTree(props: Props) {
  // DraftSpace is keyed by account. Scope confirmed reads and pending writes to one song too.
  return <SongVersions key={props.songId} {...props} />
}

function SongVersions({ api, songId, currentId, base, latest, allowReuse, onReuse }: Props) {
  const lang = useContext(Locale)
  const copy = versionCopy[lang]
  const reuse = reuseCopy[lang]
  const [reuseId, setReuseId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<VersionRead>()
  const [filter, setFilter] = useState<VersionFilter>('all')
  const [order, setOrder] = useState<VersionOrder>('tree')
  const [selection, select] = useReducer(comparisonReducer, emptyComparison)
  const { busy, error, run, clearError } = useAction()
  const key = `${songId}:${attempt}`
  const loading = needsVersionRead(result, key, latest)
  const read = useEffectEvent((signal: AbortSignal) => loadVersions(api, songId, signal))
  useEffect(() => {
    // A completed preview can request a reload while a rating or favorite is being saved.
    if (!loading || busy) return
    const controller = new AbortController()
    const { signal } = controller
    read(signal).then(nodes => {
      if (signal.aborted) return
      setResult(previous => ({
        key, latest, nodes,
        snapshotKey: previous?.key === key ? previous.snapshotKey : key,
      }))
      clearError()
    }).catch(() => {
      if (signal.aborted) return
      // Record this attempt even on failure so a missing preview cannot trigger a retry loop.
      setResult(previous => ({
        key, latest, nodes: previous?.nodes ?? null,
        snapshotKey: previous?.snapshotKey ?? key, refreshFailed: !!previous?.nodes,
      }))
    })
    return () => controller.abort()
  }, [key, latest, loading, busy, clearError])

  function update(id: string, change: VersionChange) {
    const save = (signal: AbortSignal) => 'rating' in change
      ? saveRating(api, id, change.rating, signal)
      : saveFavorite(api, id, change.favorite, signal)
    void run(save, () => {
      setResult(prev => prev?.nodes ? {
        ...prev, nodes: prev.nodes.map(item => item.id === id ? { ...item, ...change } : item),
      } : prev)
    })
  }

  const snapshotKey = result?.snapshotKey
  const nodes = result?.nodes ?? []
  const allRows = versionRows(nodes)
  const rows = visibleVersionRows(allRows, filter, order)
  const showBranches = order === 'tree' && filter === 'all'
  const a = allRows.find(({ node }) => node.id === selection.A)
  const b = allRows.find(({ node }) => node.id === selection.B)
  return (
    <section className="draft-target version-tree" aria-label={copy.title}>
      <div className="version-toolbar">
        <h2>{copy.title}</h2>
        <div className="version-filters" role="group" aria-label={copy.filter}>
          {versionFilters.map(value => (
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {copy[value]}
            </button>
          ))}
        </div>
        <label className="version-order">
          {copy.sort}
          <select value={order} onChange={event => setOrder(event.target.value as VersionOrder)}>
            {versionOrders.map(value => <option key={value} value={value}>{copy[value]}</option>)}
          </select>
        </label>
        <button type="button" disabled={busy || loading} onClick={() => setAttempt(attempt + 1)}>
          {copy.refresh}
        </button>
      </div>
      {!allowReuse && <p>{reuse.saveFirst}</p>}
      {loading && <p role="status">{copy.loading}</p>}
      {!loading && !result?.nodes && <p role="alert" className="form-error">{copy.loadFailed}</p>}
      {!loading && result?.refreshFailed && <p role="alert" className="form-error">{copy.refreshFailed}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {result?.nodes && <>
        {!rows.length && <p role="status">
          {!nodes.length ? copy.empty : filter === 'favorites' ? copy.none : copy.noHighRated}
        </p>}
        {nodes.length > 1 && <div className="version-toolbar">
          <p role="status">
            {(!a || !b) && copy.hint} {a && `A · V${a.node.version_number}`} {a && b && '↔'} {b && `B · V${b.node.version_number}`}
          </p>
          {(a || b) && <button type="button" onClick={() => select('clear')}>{copy.clear}</button>}
        </div>}
        {a && b && <VersionComparison key={`${snapshotKey}:${a.node.id}:${b.node.id}`}
          api={api} a={a} b={b} base={base}
          feedback={{ pending: busy ? 'saving' : loading ? 'loading' : null, error, update }}
          disabled={!allowReuse || busy || loading} choose={onReuse} />}
        <ol className="version-list">
          {rows.map(({ node, depth, parent }) => {
            const meta = versionMetadata(node, lang)
            const expanded = allowReuse && reuseId === node.id
            const favoriteLabel = node.favorite ? copy.remove : copy.favorite
            const name = `V${node.version_number}`
            const indent = showBranches ? Math.min(depth, 5) : 0
            return (
              <li key={node.id} style={{ paddingInlineStart: `calc(${indent} * var(--branch-step))` }}>
                <div className={indent ? 'version-branch' : ''}>
                  <strong>{name}</strong> · {parent ? `${copy.parent} V${parent}` : copy.root}
                  {node.id === currentId && <b> · {copy.current}</b>}
                  <p><time dateTime={node.created_at}>{meta.created}</time> · {meta.status} · {meta.mode}</p>
                  <VersionRating name={name} rating={node.rating} disabled={busy || loading}
                    onChange={rating => update(node.id, { rating })} />
                </div>
                <div className="version-actions">
                  <button type="button" aria-label={`${favoriteLabel} ${name}`} title={favoriteLabel}
                    aria-pressed={node.favorite} disabled={busy || loading}
                    onClick={() => update(node.id, { favorite: !node.favorite })}>
                    <span aria-hidden="true">{node.favorite ? '♥' : '♡'}</span> {favoriteLabel}
                  </button>
                  {nodes.length > 1 && sides.map(side => {
                    const active = selection[side] === node.id
                    const label = `${copy.assign} ${side}`
                    return <button type="button" key={side} aria-label={`${label} · ${name}`} aria-pressed={active}
                      disabled={selection[side === 'A' ? 'B' : 'A'] === node.id}
                      onClick={() => select({ side, id: node.id })}>
                      {active && <span aria-hidden="true">✓ </span>}{label}
                    </button>
                  })}
                  <button type="button" aria-label={`${expanded ? reuse.close : reuse.open} ${name}`}
                    aria-expanded={expanded} disabled={!allowReuse || busy || loading}
                    onClick={() => setReuseId(expanded ? null : node.id)}>
                    {expanded ? reuse.close : reuse.open}
                  </button>
                </div>
                {expanded && <ReusePanel key={snapshotKey} api={api} id={node.id} nodes={nodes}
                  disabled={loading || busy} choose={onReuse} />}
              </li>
            )
          })}
        </ol>
      </>}
    </section>
  )
}
