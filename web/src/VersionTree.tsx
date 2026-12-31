import { useContext, useEffect, useEffectEvent, useReducer, useState } from 'react'
import { Locale } from './locale'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  comparisonReducer, emptyComparison, loadVersions, needsVersionRead, saveFavorite, sides,
  versionCopy, versionMetadata, versionRows,
} from './versions'
import type { VersionNode, VersionRead } from './versions'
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

export function VersionTree({ api, songId, currentId, base, latest, allowReuse, onReuse }: Props) {
  const lang = useContext(Locale)
  const copy = versionCopy[lang]
  const reuse = reuseCopy[lang]
  const [reuseId, setReuseId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<VersionRead>()
  const [favorites, setFavorites] = useState(false)
  const [selection, select] = useReducer(comparisonReducer, emptyComparison)
  const { busy, error, run } = useAction()
  const key = `${songId}:${attempt}`
  const loading = needsVersionRead(result, key, latest)
  const read = useEffectEvent((signal: AbortSignal) => loadVersions(api, songId, signal))
  useEffect(() => {
    // A completed preview can request a reload while a favorite is being saved.
    if (!loading || busy) return
    const controller = new AbortController()
    const { signal } = controller
    read(signal).then(nodes => {
      if (!signal.aborted) setResult({ key, latest, nodes })
    }).catch(() => {
      if (!signal.aborted) setResult({ key, latest, nodes: null })
    })
    return () => controller.abort()
  }, [key, latest, loading, busy])

  function toggle(node: VersionNode) {
    const favorite = !node.favorite
    void run(signal => saveFavorite(api, node.id, favorite, signal), () => {
      setResult(prev => prev?.nodes ? {
        ...prev, nodes: prev.nodes.map(item => item.id === node.id ? { ...item, favorite } : item),
      } : prev)
    })
  }

  const nodes = result?.nodes ?? []
  const allRows = versionRows(nodes)
  const rows = allRows.filter(({ node }) => !favorites || node.favorite)
  const a = allRows.find(({ node }) => node.id === selection.A)
  const b = allRows.find(({ node }) => node.id === selection.B)
  return (
    <section className="draft-target version-tree" aria-label={copy.title}>
      <div className="version-toolbar">
        <h2>{copy.title}</h2>
        <button type="button" aria-pressed={favorites} onClick={() => setFavorites(!favorites)}>
          {copy.favorites}
        </button>
        <button type="button" disabled={busy || loading} onClick={() => setAttempt(attempt + 1)}>
          {copy.refresh}
        </button>
      </div>
      {!allowReuse && <p>{reuse.saveFirst}</p>}
      {loading && <p role="status">{copy.loading}</p>}
      {!loading && !result?.nodes && <p role="alert" className="form-error">{copy.loadFailed}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {result?.nodes && <>
        {!rows.length && <p role="status">{favorites ? copy.none : copy.empty}</p>}
        {nodes.length > 1 && <div className="version-toolbar">
          <p role="status">
            {(!a || !b) && copy.hint} {a && `A · V${a.node.version_number}`} {a && b && '↔'} {b && `B · V${b.node.version_number}`}
          </p>
          {(a || b) && <button type="button" onClick={() => select('clear')}>{copy.clear}</button>}
        </div>}
        {a && b && <VersionComparison key={`${result.key}:${a.node.id}:${b.node.id}`}
          api={api} a={a} b={b} base={base} disabled={!allowReuse || busy || loading} choose={onReuse} />}
        <ol className="version-list">
          {rows.map(({ node, depth, parent }) => {
            const meta = versionMetadata(node, lang)
            const expanded = allowReuse && reuseId === node.id
            const favoriteLabel = node.favorite ? copy.remove : copy.favorite
            const name = `V${node.version_number}`
            return (
              <li key={node.id} style={{ paddingInlineStart: `${Math.min(depth, 5) * 0.85}rem` }}>
                <div className={depth ? 'version-branch' : ''}>
                  <strong>{name}</strong> · {parent ? `${copy.parent} V${parent}` : copy.root}
                  {node.id === currentId && <b> · {copy.current}</b>}
                  <p><time dateTime={node.created_at}>{meta.created}</time> · {meta.status} · {meta.mode}</p>
                </div>
                <div className="version-actions">
                  <button type="button" aria-label={`${favoriteLabel} ${name}`} title={favoriteLabel}
                    aria-pressed={node.favorite} disabled={busy || loading} onClick={() => toggle(node)}>
                    <span aria-hidden="true">{node.favorite ? '★' : '☆'}</span> {favoriteLabel}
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
                {expanded && <ReusePanel key={attempt} api={api} id={node.id} nodes={nodes}
                  disabled={loading || busy} choose={onReuse} />}
              </li>
            )
          })}
        </ol>
      </>}
    </section>
  )
}
