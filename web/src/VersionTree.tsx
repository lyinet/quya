import { useContext, useEffect, useEffectEvent, useReducer, useRef, useState } from 'react'
import { BlindHistory, RecordStatus } from './BlindHistory'
import { Locale } from './locale'
import { generationHistoryCopy, generationHistoryStatus } from './generations'
import type { GenerationHistoryLanguage } from './generations'
import { LyricComparison } from './LyricComparison'
import { ReleaseSheetActions } from './ReleaseSheetActions'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { useVersionBatch } from './useVersionBatch'
import { batchCopy } from './versionBatch'
import type { VersionOutcome } from './versionBatch'
import {
  blindResultsUrl, blindWinRate, comparisonReducer, emptyComparison, loadVersions, needsVersionRead, recommendedVersionId,
  isRestoredVersion, restoreLyricsPath, saveBlindResult, saveFavorite, saveMilestone, saveRating, saveRelease, saveTags, sides,
  stars, versionCopy, versionFilters, versionLanguages, versionMetadata, versionOrders, versionRows, visibleVersionRows,
} from './versions'
import type {
  BlindPick, BlindScore, Rating, VersionChange, VersionFilter, VersionLanguage, VersionNode, VersionOrder, VersionRead,
} from './versions'
import type { Direction } from './producers'
import { VersionComparison } from './VersionComparison'
import { useVersionDiscussion } from './useVersionDiscussion'
import { VersionDiscussion } from './VersionDiscussion'
import { ShareLinks } from './ShareLinks'
import { discussionCopy } from './versionDiscussion'
import { VersionDiff } from './VersionDiff'
import { useVersionSearch, VersionSearch, VersionTags } from './VersionSearch'
import { ReusePanel } from './VersionReuse'
import { reuseCopy } from './reuse'
import type { ReuseChoice } from './reuse'
import './versions.css'

interface Props {
  api: RequestApi
  songId: string
  currentId: string
  revision: number
  base: Direction
  latest: number | null
  generationLanguage?: GenerationHistoryLanguage
  allowReuse: boolean
  onReuse: (choice: ReuseChoice) => void
  onDeleting?: (pending: boolean) => void
  onDeleted?: (ids: Set<string>) => void
  draftRemoved?: boolean
}

interface TagChange {
  id: string
  name: string
  tags: string[]
  done?: (confirmed: string[]) => void
}

function VersionRating({ name, lang, rating, disabled, onChange }: {
  name: string, lang: VersionLanguage
  rating: Rating | null
  disabled: boolean
  onChange: (value: Rating | null) => void
}) {
  const copy = versionCopy[lang]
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

function SongVersions({ api, songId, currentId, revision, base, latest, generationLanguage, allowReuse, onReuse,
  onDeleting, onDeleted, draftRemoved }: Props) {
  const locale = useContext(Locale)
  const [selectedLanguage, setSelectedLanguage] = useState<VersionLanguage>()
  const lang = selectedLanguage ?? locale
  const copy = versionCopy[lang]
  const reuse = reuseCopy[lang === 'zh-Hant' ? 'zh' : lang]
  const [reuseId, setReuseId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<VersionRead>()
  const [filter, setFilter] = useState<VersionFilter>('all')
  const [order, setOrder] = useState<VersionOrder>('tree')
  const [selection, select] = useReducer(comparisonReducer, emptyComparison)
  const [comparing, setComparing] = useState(false)
  const { busy: editing, error, run, clearError } = useAction()
  const { busy: tagging, run: writeTags } = useAction()
  const { busy: marking, run: writeMark, error: markError, clearError: clearMarkError } = useAction()
  const [unconfirmed, setUnconfirmed] = useState<TagChange>()
  const restoring = useAction()
  const [restoreSourceId, setRestoreSourceId] = useState<string>()
  const [restoreNotice, setRestoreNotice] = useState('')
  // Save results independently from optional stars and hearts, even after closing the dialog.
  const recording = useAction()
  const clearing = useAction()
  const historyPending = useRef(false)
  const [lastPick, setLastPick] = useState<BlindPick | null>(null)
  const [historyRevision, setHistoryRevision] = useState(0)
  const key = `${songId}:${attempt}`
  const loading = needsVersionRead(result, key, latest)
  const nodes = result?.nodes ?? []
  const notes = discussionCopy[lang]
  const discussion = useVersionDiscussion(api, (id, count) => {
    setResult(prev => prev?.nodes ? {
      ...prev, nodes: prev.nodes.map(node => node.id === id ? { ...node, unresolved_count: count } : node),
    } : prev)
  })
  const batch = useVersionBatch({
    api, songId, nodes, currentId, lang, canDeleteCurrent: allowReuse, apply: applyBatch, setDeleting: onDeleting,
    disabled: discussion.busy || loading || !!result?.refreshFailed || !!unconfirmed || editing || tagging || marking ||
      recording.busy || clearing.busy || restoring.busy,
  })
  const busy = editing || tagging || marking || batch.busy
  const historyBusy = recording.busy || clearing.busy
  const writing = busy || historyBusy || restoring.busy || discussion.busy
  const read = useEffectEvent((signal: AbortSignal) => loadVersions(api, songId, signal))
  useEffect(() => {
    // A background read must not overwrite a confirmed write.
    if (!loading || writing) return
    const controller = new AbortController()
    const { signal } = controller
    read(signal).then(nodes => {
      if (signal.aborted) return
      setResult(previous => ({
        key, latest, nodes,
        snapshotKey: previous?.key === key ? previous.snapshotKey : key,
      }))
      clearError()
      clearMarkError()
      if (unconfirmed) {
        unconfirmed.done?.(nodes.find(node => node.id === unconfirmed.id)?.tags ?? [])
        setUnconfirmed(undefined)
      }
    }).catch(() => {
      if (signal.aborted) return
      // Record this attempt even on failure so a missing preview cannot trigger a retry loop.
      setResult(previous => ({
        key, latest, nodes: previous?.nodes ?? null,
        snapshotKey: previous?.snapshotKey ?? key, refreshFailed: !!previous?.nodes,
      }))
    })
    return () => controller.abort()
  }, [key, latest, loading, writing, clearError, clearMarkError, unconfirmed])

  function applyBatch(items: VersionOutcome[]) {
    const statuses = new Map(items.map(item => [item.version_id, item.status]))
    const removed = new Set(items.filter(item => item.status === 'deleted').map(item => item.version_id))
    setResult(previous => {
      if (!previous?.nodes) return previous
      const nodes = previous.nodes.filter(node => !removed.has(node.id)).map(node => {
        const status = statuses.get(node.id)
        return status === 'favorited' || status === 'unfavorited' ? { ...node, favorite: status === 'favorited' } : node
      })
      return { ...previous, nodes }
    })
    if (removed.size) {
      select({ removed })
      if (reuseId && removed.has(reuseId)) setReuseId(null)
      if (discussion.selected && removed.has(discussion.selected)) discussion.close()
      setLastPick(null)
      onDeleted?.(removed)
    }
    // Deletion also changes blind scores. Refresh after conflicts to discover
    // children that may have been created since the preview.
    if (items.some(item => item.status !== 'favorited' && item.status !== 'unfavorited')) {
      setAttempt(value => value + 1)
    }
  }

  function applyScores(scores: BlindScore[] | null) {
    setResult(prev => {
      if (!prev?.nodes) return prev
      const nodes = prev.nodes.map(node => {
        if (scores === null) return { ...node, blind_wins: 0, blind_total: 0 }
        const score = scores.find(row => row.version_id === node.id)
        return score ? { ...node, blind_wins: score.blind_wins, blind_total: score.blind_total } : node
      })
      return { ...prev, nodes }
    })
    setHistoryRevision(value => value + 1)
  }

  async function writeHistory(pick: BlindPick | 'clear') {
    // Retry and clear have separate errors but must exclude each other before React commits.
    if (historyPending.current) return
    historyPending.current = true
    try {
      if (pick === 'clear') {
        await clearing.run(signal => api<void>(blindResultsUrl, { method: 'DELETE', signal }), () => {
          setLastPick(null)
          recording.clearError()
          applyScores(null)
        })
      } else {
        setLastPick(pick)
        await recording.run(signal => saveBlindResult(api, pick, signal), applyScores)
      }
    } finally {
      historyPending.current = false
    }
  }

  const blind = {
    busy: recording.busy, clearing: clearing.busy, error: recording.error, record: writeHistory,
    retry: () => { if (lastPick) void writeHistory(lastPick) },
  }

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

  function setMilestone(id: string, milestone: boolean) {
    void writeMark(signal => saveMilestone(api, id, milestone, signal), () => {
      setResult(prev => prev?.nodes ? {
        ...prev, nodes: prev.nodes.map(item => item.id === id ? { ...item, milestone } : item),
      } : prev)
    })
  }

  function setTags(change: TagChange) {
    // PUT replaces the entire list. Until confirmed, only replay this exact edit.
    if (busy || loading || (unconfirmed && change !== unconfirmed)) return
    const { id, tags, done } = change
    void writeTags(signal => {
      setUnconfirmed(change)
      return saveTags(api, id, tags, signal)
    }, () => {
      setResult(prev => prev?.nodes ? {
        ...prev, nodes: prev.nodes.map(item => item.id === id ? { ...item, tags } : item),
      } : prev)
      setUnconfirmed(undefined)
      done?.(tags)
    })
  }

  function setRelease(id: string, release: boolean) {
    void run(signal => saveRelease(api, id, release, signal), () => {
      // The previous release may be hidden by a filter.
      setResult(prev => {
        if (!prev?.nodes) return prev
        const nodes = prev.nodes.map(node => {
          if (node.id === id) return { ...node, is_release: release }
          return release && node.is_release ? { ...node, is_release: false } : node
        })
        return { ...prev, nodes }
      })
    })
  }

  function restoreLyrics(source: VersionNode) {
    if (!allowReuse || loading || restoring.busy || source.has_lyrics === false) return
    setRestoreSourceId(source.id)
    setRestoreNotice('')
    restoring.clearError()
    void restoring.run(async signal => {
      const result = await api<unknown>(restoreLyricsPath(source.id), {
        method: 'POST', signal, body: JSON.stringify({ parent_version_id: currentId }),
      })
      if (!isRestoredVersion(result)) throw new TypeError('Invalid restored version')
      return result
    }, () => {
      setRestoreSourceId(undefined)
      setRestoreNotice(copy.restoreCreated)
      setAttempt(value => value + 1)
    })
  }

  const snapshotKey = result?.snapshotKey
  const release = nodes.find(node => node.is_release)
  const recommendedId = recommendedVersionId(nodes)
  const allRows = versionRows(nodes)
  const search = useVersionSearch(api, songId, `${snapshotKey}:${revision}:${nodes.length}`)
  const rows = visibleVersionRows(allRows, filter, order, search.tags, search.matches)
  const pinned = rows.filter(({ node }) => node.milestone)
  const showBranches = order === 'tree' && filter === 'all' && !search.active
  const a = allRows.find(({ node }) => node.id === selection.A)
  const b = allRows.find(({ node }) => node.id === selection.B)
  const pairKey = `${snapshotKey}:${selection.A}:${selection.B}`
  const lyricRevision = selection.A === currentId || selection.B === currentId ? revision : 0
  return (
    <section className="draft-target version-tree" aria-label={copy.title}>
      <div className="version-toolbar">
        <h2>{copy.title}</h2>
        {result?.nodes && <button type="button" aria-expanded={comparing} onClick={() => setComparing(!comparing)}>
          {comparing ? copy.closeDiff : copy.compareVersions}
        </button>}
        <div className="version-filters" role="group" aria-label={copy.language}>
          {versionLanguages.map(value => (
            <button type="button" key={value} aria-pressed={lang === value}
              onClick={() => setSelectedLanguage(value)}>{copy.language} · {versionCopy[value].name}</button>
          ))}
        </div>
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
        <button type="button" disabled={writing || loading} onClick={() => setAttempt(attempt + 1)}>
          {copy.refresh}
        </button>
      </div>
      {result?.nodes && <VersionSearch search={search} nodes={nodes} filter={filter} noMilestones={copy.noMilestones}
        clear={() => { search.clear(); setFilter('all') }} empty={!rows.length}
        retryTags={unconfirmed && !tagging ? {
          name: unconfirmed.name, disabled: busy || loading, retry: () => setTags(unconfirmed),
        } : undefined} />}
      {pinned.length > 0 && <nav className="version-pins" aria-label={copy.pinned}>
        <strong>{copy.pinned} · {pinned.length}</strong>
        {pinned.map(({ node }) => <a key={node.id} href={`#version-${node.id}`}>
          V{node.version_number}{node.change_summary && <> · <bdi>{node.change_summary}</bdi></>}
        </a>)}
      </nav>}
      {marking && <p role="status">{copy.marking}</p>}
      {markError && <p role="alert" className="form-error">{copy.markFailed}</p>}
      {/* Remount to abort a pending export when the language or saved snapshot changes. */}
      {result?.nodes && <ReleaseSheetActions key={`${lang}:${release?.id}:${loading}:${writing}`}
        api={api} songId={songId} release={release} disabled={writing || loading || !!result.refreshFailed} />}
      {draftRemoved ? <p role="status">{batchCopy[lang].removedDraft}</p> : !allowReuse && <p>{reuse.saveFirst}</p>}
      {loading && <p role="status">{copy.loading}</p>}
      {!loading && !result?.nodes && <p role="alert" className="form-error">{copy.loadFailed}</p>}
      {!loading && result?.refreshFailed && <p role="alert" className="form-error">{copy.refreshFailed}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {restoring.error && <p role="alert" className="form-error">
        {restoring.errorCode === 'restore_lyrics_empty' ? copy.restoreEmpty
          : restoring.errorStatus === 409 ? copy.restoreConflict : restoring.error}
      </p>}
      {restoreNotice && <p role="status">{restoreNotice}</p>}
      {lastPick && <RecordStatus feedback={blind} />}
      {clearing.busy && <p role="status">{copy.clearing}</p>}
      {clearing.error && <p role="alert" className="form-error">{copy.clearFailed} {clearing.error}</p>}
      <BlindHistory api={api} revision={`${snapshotKey}:${historyRevision}`} busy={historyBusy || batch.busy}
        clear={() => void writeHistory('clear')} />
      {result?.nodes && <>
        {batch.panel}
        {nodes.length > 1 && <div className="version-toolbar">
          <p role="status">
            {(!a || !b) && copy.hint} {a && `A · V${a.node.version_number}`} {a && b && '↔'} {b && `B · V${b.node.version_number}`}
          </p>
          {(a || b) && <button type="button" onClick={() => select('clear')}>{copy.clear}</button>}
        </div>}
        {comparing && <VersionDiff key={pairKey} api={api} songId={songId} lang={lang} nodes={nodes}
          a={a?.node} b={b?.node} readKey={`${pairKey}:${lyricRevision}`} toggle={(side, id) => select({ side, id })} />}
        {!comparing && a && b && <>
          <LyricComparison api={api} a={a.node} b={b.node} readKey={`${pairKey}:${lyricRevision}`}
            onRestore={restoreLyrics} restoreDisabled={!allowReuse || busy || loading || restoring.busy}
            restoringId={restoreSourceId} />
          <VersionComparison key={pairKey} api={api} a={a} b={b} base={base}
            feedback={{ blind, pending: busy ? 'saving' : loading ? 'loading' : null, error, update }}
            disabled={!allowReuse || busy || loading} choose={onReuse} />
        </>}
        <ol className="version-list">
          {rows.map(({ node, depth, parent }) => {
            const meta = versionMetadata(node, lang)
            const provider = node.mock && node.status && generationLanguage && generationLanguage !== lang
              ? <span lang={generationLanguage}>{generationHistoryStatus(node.status, generationLanguage)}
                {' · '}{generationHistoryCopy[generationLanguage].simulation}</span>
              : <>{meta.status} · {meta.mode}</>
            const rate = blindWinRate(node)
            const expanded = allowReuse && reuseId === node.id
            const favoriteLabel = node.favorite ? copy.remove : copy.favorite
            const name = `V${node.version_number}`
            const discussing = discussion.selected === node.id
            const recommended = node.id === recommendedId
            const releaseLabel = node.is_release ? copy.clearRelease : copy.setRelease
            const releaseAction = (
              <button type="button" aria-label={`${releaseLabel} ${name}`} disabled={busy || loading}
                onClick={() => setRelease(node.id, !node.is_release)}>
                {releaseLabel}
              </button>
            )
            const indent = showBranches ? Math.min(depth, 5) : 0
            return (
              <li key={node.id} id={`version-${node.id}`} tabIndex={-1}
                style={{ paddingInlineStart: `calc(${indent} * var(--branch-step))` }}>
                <div className={indent ? 'version-branch' : ''}>
                  <strong>{name}</strong>{node.change_summary && <> · <bdi>{node.change_summary}</bdi></>}
                  {' · '}{parent ? `${copy.parent} V${parent}` : copy.root}
                  {node.id === currentId && <b> · {copy.current}</b>}
                  {node.is_release && <b className="version-release">{copy.release}</b>}
                  <p><time dateTime={node.created_at}>{meta.created}</time> · {provider}</p>
                  <p className="blind-score">
                    {copy.blindScore} · {meta.blindScore}
                    {rate !== null && <> · {rate.toLocaleString(lang === 'zh' ? 'zh-CN' : lang === 'zh-Hant' ? 'zh-Hant' : 'en-US',
                      { style: 'percent', maximumFractionDigits: 1 })}</>}
                    {recommended && <>
                      <b className="blind-recommendation" title={copy.recommendationHint}>{copy.recommended}</b>
                      {releaseAction}
                    </>}
                  </p>
                  <VersionRating name={name} lang={lang} rating={node.rating} disabled={busy || loading}
                    onChange={rating => update(node.id, { rating })} />
                  <VersionTags name={name} tags={node.tags} lang={search.lang} disabled={busy || loading || !!unconfirmed}
                    save={(tags, done) => setTags({ id: node.id, name, tags, done })} />
                </div>
                <div className="version-actions">
                  {batch.toggle(node)}
                  <button type="button" aria-expanded={discussing} disabled={discussion.busy || loading || batch.busy}
                    aria-label={`${discussing ? notes.close : notes.title} ${name} · ${notes.unresolved} ${node.unresolved_count ?? 0}`}
                    onClick={() => discussing ? discussion.close() : discussion.load(node.id)}>
                    {discussing ? notes.close : notes.title} · {notes.unresolved} {node.unresolved_count ?? 0}
                  </button>
                  <button type="button" aria-label={`${node.milestone ? copy.unmark : copy.mark} ${name}`}
                    aria-pressed={!!node.milestone} disabled={busy || loading || !!result.refreshFailed}
                    onClick={() => setMilestone(node.id, !node.milestone)}>
                    {node.milestone ? copy.unmark : copy.mark}
                  </button>
                  {!recommended && releaseAction}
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
                <ShareLinks api={api} scope="version" id={node.id} name={name} lang={lang} />
                {discussing && <VersionDiscussion discussion={discussion} id={node.id} name={name} lang={lang}
                  count={node.unresolved_count ?? 0} draftRevision={node.id === currentId ? revision : undefined} />}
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
