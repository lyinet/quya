import { useContext, useEffect, useEffectEvent, useState } from 'react'
import { Locale } from './locale'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import {
  loadVersions, needsVersionRead, saveFavorite, toggleComparison, versionCopy, versionMetadata, versionRows,
} from './versions'
import type { VersionNode, VersionRead } from './versions'
import type { Direction } from './producers'
import { VersionFusion } from './VersionFusion'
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

function Comparison({ nodes }: { nodes: VersionNode[] }) {
  const lang = useContext(Locale)
  const copy = versionCopy[lang]
  const values = nodes.map(node => versionMetadata(node, lang))
  return (
    <table className="version-comparison" aria-label={copy.comparison}>
      <thead><tr>
        <th scope="col">{copy.comparison}</th>
        {nodes.map(node => <th scope="col" key={node.id}>V{node.version_number}</th>)}
      </tr></thead>
      <tbody>
        {(['created', 'status', 'mode'] as const).map(key => (
          <tr key={key} className={values[0][key] !== values[1][key] ? 'different' : undefined}>
            <th scope="row">{copy[key]}</th>
            {values.map((meta, i) => <td key={nodes[i].id}>{meta[key]}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function VersionTree({ api, songId, currentId, base, latest, allowReuse, onReuse }: Props) {
  const lang = useContext(Locale)
  const copy = versionCopy[lang]
  const reuse = reuseCopy[lang]
  const [reuseId, setReuseId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<VersionRead>()
  const [favorites, setFavorites] = useState(false)
  const [ids, setIds] = useState<string[]>([])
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
  const rows = versionRows(nodes).filter(({ node }) => !favorites || node.favorite)
  const selected = ids.flatMap(id => nodes.filter(node => node.id === id))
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
          <p role="status">{selected.length < 2 && copy.hint} {selected.map(n => `V${n.version_number}`).join(' ↔ ')}</p>
          {selected.length > 0 && (
            <button type="button" onClick={() => setIds([])}>{copy.clear}</button>
          )}
        </div>}
        {selected.length === 2 && <>
          <Comparison nodes={selected} />
          <VersionFusion key={`${key}:${selected[0].id}:${selected[1].id}`} api={api}
            firstId={selected[0].id} secondId={selected[1].id} base={base}
            disabled={!allowReuse || busy || loading} choose={onReuse} />
        </>}
        <ol className="version-list">
          {rows.map(({ node, depth, parent }) => {
            const meta = versionMetadata(node, lang)
            const active = ids.includes(node.id)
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
                  <button type="button" aria-label={`${copy.compare} ${name}`} aria-pressed={active}
                    disabled={!active && ids.length === 2} onClick={() => setIds(prev => toggleComparison(prev, node.id))}>
                    {active ? copy.selected : copy.compare}
                  </button>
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
