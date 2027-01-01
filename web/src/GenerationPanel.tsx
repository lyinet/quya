import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { AudioPreview } from './AudioPreview'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import type { Draft } from './drafts'
import {
  applyProgress, cancelAllQueuedPath, cancelGenerationPath, followGeneration, fusionGenerationLabel,
  generationHistoryCopy, generationHistoryLanguages, generationHistoryStatus, generationPayload,
  generationQueuePath, isActive, isGenerationHistory, isGenerationQueue, isQueueCancellation,
  isQueuePause, isQueueRetry, previewNotice, queueHint, queuePausePath, reorderGenerationPath,
  replayGenerationPath, retryFailedPath,
} from './generations'
import type {
  Generation, GenerationHistory, GenerationHistoryLanguage, GenerationQueue, QueueCancellation, QueueRetry,
} from './generations'
import { Locale, useText } from './locale'

type Props = { api: RequestApi, draft: Draft, dirty: boolean, onVersion: (number: number) => void }

export function GenerationPanel(props: Props) {
  const t = useText()
  const id = props.draft.generation_id
  if (!id) return <Preview {...props} />
  return (
    <Load<Generation> api={props.api} url={`/api/generations/${id}`} loading={t('Loading preview…', '正在读取试听…')}>
      {job => <Preview {...props} initial={job} />}
    </Load>
  )
}

type PriorityAction = 'up' | 'down' | 'top'
type Command = { id: string, kind: 'cancel' | 'retry' | 'replay' }
  | { id: string, kind: PriorityAction, queueVersion: number }

// A job's SSE stream has no events when another job leaves the queue. Refresh
// one song snapshot while there is work, including jobs on other revisions.
function useSongQueue(api: RequestApi, songId: string, job: Generation | undefined,
  receipt: QueueRetry | undefined, awaitingReceipt: boolean,
  onProgress: (item: Generation, replacing: boolean) => void,
  onVersion: Props['onVersion']) {
  const [history, setHistory] = useState<GenerationHistory[]>()
  const [account, setAccount] = useState<GenerationQueue | null>()
  const [failed, setFailed] = useState(false)
  const polling = useRef<AbortController | null>(null)
  const lastPauseSnapshot = useRef<GenerationQueue | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  const load = useEffectEvent((signal: AbortSignal) =>
    api<GenerationHistory[]>(`/api/songs/${songId}/generations`, { signal }))
  function reconcilePauseSnapshot(next: GenerationQueue) {
    const previous = lastPauseSnapshot.current
    if (previous && (next.queue_version < previous.queue_version ||
      (next.queue_version === previous.queue_version && next.paused !== true))) return previous
    if (next.paused === true && (!previous || next.queue_version >= previous.queue_version)) {
      lastPauseSnapshot.current = next
    } else if (previous && next.queue_version > previous.queue_version && next.paused === false) {
      lastPauseSnapshot.current = undefined
    }
    return next
  }
  const loadAccount = useEffectEvent(async (signal: AbortSignal) => {
    const value = await api<unknown>(generationQueuePath, { signal })
    if (!isGenerationQueue(value)) throw new TypeError('Invalid queue snapshot')
    // A cached GET after a successful switch can predate the receipt.
    if (account && value.queue_version < account.queue_version) {
      if (account.paused === true) lastPauseSnapshot.current = account
      else if (lastPauseSnapshot.current && account.queue_version > lastPauseSnapshot.current.queue_version) {
        lastPauseSnapshot.current = undefined
      }
      return account
    }
    return reconcilePauseSnapshot(value)
  })
  // Different drafts can share the same revision number. Only switch to the
  // new ID named by the receipt, once this song's history confirms it.
  const replacement = job && (job.status === 'failed' || isActive(job)) &&
    receipt && Object.hasOwn(receipt.retries, job.id) ? receipt.retries[job.id] : undefined
  const receive = useEffectEvent((items: GenerationHistory[]) => {
    // The prior account read or switch completed before this history read.
    // Keep confirmed ranks and versions until history has caught up.
    if (account && items.some(item => item.queue_version < account.queue_version)) {
      throw new TypeError('Stale generation history')
    }
    const previous = new Map(history?.map(item => [item.id, item]))
    const newIds = new Set<string>()
    if (receipt) {
      const byId = new Map(items.map(item => [item.id, item]))
      for (const [id, nextId] of Object.entries(receipt.retries)) {
        const source = byId.get(id)
        const next = byId.get(nextId)
        // A known local source can disappear from an incomplete refresh.
        if (!source && !next && job?.id !== id && !previous.has(id)) continue // Another song.
        // Only refreshed history can confirm the failure, even if the preview stream lags.
        if (source?.status !== 'failed' || !next || next.queue_version < receipt.queue_version ||
          source.revision !== next.revision) {
          throw new TypeError('History does not match the retry receipt')
        }
        newIds.add(nextId)
      }
    }
    setFailed(false)
    setHistory(items)
    const current = items.find(item => item.id === (replacement ?? job?.id))
    if (current && (replacement || isActive(job))) onProgress(current, !!replacement)
    // A new retry can finish before the first poll, without an active row
    // in the previous history. Notify once, leaving the open preview to SSE.
    const finished = items.find(item => {
      if (item.id === current?.id || item.status !== 'succeeded') return false
      const prior = previous.get(item.id)
      return prior ? isActive(prior) : newIds.has(item.id)
    })
    if (finished?.version_number) onVersion(finished.version_number)
  })

  useEffect(() => {
    if (awaitingReceipt) return
    const controller = new AbortController()
    polling.current = controller
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      if (signal.aborted) return
      let active = false
      try {
        const items = await load(signal)
        if (signal.aborted) return
        if (!isGenerationHistory(items)) throw new TypeError('Invalid generation history')
        receive(items)
        active = items.some(isActive)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
      // Song history may be empty while another song has queued jobs.
      if (signal.aborted) return
      try {
        const snapshot = await loadAccount(signal)
        if (signal.aborted) return
        setAccount(snapshot)
        active ||= snapshot.queued_count > 0
      } catch {
        if (!signal.aborted) setAccount(lastPauseSnapshot.current ?? null)
      }
      if (!signal.aborted && active) timer = setTimeout(poll, 2000)
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [songId, job?.id, job?.status, attempt, awaitingReceipt])

  function refresh(update?: (item: GenerationHistory) => GenerationHistory, snapshot?: GenerationQueue) {
    if (update) setHistory(items => items?.map(update))
    setAccount(snapshot ? reconcilePauseSnapshot(snapshot) : lastPauseSnapshot.current)
    setAttempt(n => n + 1)
  }
  return {
    history, account, failed, refresh, replacement,
    historyReady: history !== undefined && !failed,
    interruptPoll: () => polling.current?.abort(),
  }
}

function Preview({ api, draft, dirty, initial, onVersion }: Props & { initial?: Generation }) {
  const t = useText()
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<GenerationHistoryLanguage>()
  const lang = selected ?? locale
  const copy = generationHistoryCopy[lang]
  const fusionLabel = fusionGenerationLabel(draft.reuse, locale)
  const [job, setJob] = useState(initial)
  const [fromHistory, setFromHistory] = useState(false)
  const notice = previewNotice(job, locale)
  const [disconnected, setDisconnected] = useState<string>()
  const [connection, setConnection] = useState(0)
  const [command, setCommand] = useState<Command | 'cancelAll' | 'retryAll' | 'pause'>()
  const [summary, setSummary] = useState<QueueCancellation>()
  const [retrySummary, setRetrySummary] = useState<QueueRetry>()
  const { busy, error, errorStatus, errorCode, run } = useAction()
  const batch = typeof command === 'string'
  const single = batch ? undefined : command
  const pending = busy ? single : undefined
  const active = job && isActive(job) ? job.id : null
  const retryingAll = busy && command === 'retryAll'
  const changingPause = busy && command === 'pause'
  const queue = useSongQueue(api, draft.song_id, job, retrySummary, retryingAll || changingPause, (item, replacing) => {
    setJob(prev => replacing ? item : prev && applyProgress(prev, item))
  }, onVersion)

  // On reopen, the first job detail can already be newer than the tree.
  const completed = job?.status === 'succeeded' ? job.version_number : null
  useEffect(() => {
    if (completed !== null) onVersion(completed)
  }, [completed, onVersion])
  const watch = useEffectEvent((id: string, signal: AbortSignal) =>
    followGeneration(api, id, signal, progress => {
      if (!signal.aborted) setJob(prev => prev?.id === id ? applyProgress(prev, progress) : prev)
    }).then(final => {
      if (!signal.aborted) setJob(prev => prev && applyProgress(prev, final))
    }))
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    watch(active, signal).catch(() => {
      if (!signal.aborted) setDisconnected(active)
    })
    return () => controller.abort()
  }, [active, connection])

  function submit() {
    // A replay can belong to an older revision or another draft of this song.
    if (fromHistory && job) return execute({ id: job.id, kind: 'retry' })
    setCommand(undefined)
    void run(signal => api<Generation>('/api/generations', {
      method: 'POST', signal, body: JSON.stringify(generationPayload(draft, job)),
    }), setJob)
  }

  function execute(action: Command) {
    setCommand(action)
    const cancel = action.kind === 'cancel'
    const priority = 'queueVersion' in action
    const path = cancel ? cancelGenerationPath(action.id)
      : priority ? reorderGenerationPath(action.id) : replayGenerationPath(action.id)
    void run(async signal => {
      try {
        return await api<Generation>(path, {
          method: 'POST', signal,
          ...(priority ? {
            body: JSON.stringify({ action: action.kind, queue_version: action.queueVersion }),
          } : {}),
        })
      } catch (reason) {
        // A claim may have won the race or an HTTP response may have been lost.
        if (!signal.aborted) queue.refresh()
        throw reason
      }
    }, next => {
      if (cancel || priority) {
        setJob(prev => prev?.id === action.id ? applyProgress(prev, next) : prev)
        queue.refresh(item => item.id === next.id ? { ...item, ...applyProgress(item, next) } : item)
      } else {
        setFromHistory(true)
        setJob(next)
        queue.refresh()
      }
    })
  }

  function togglePause(snapshot: GenerationQueue) {
    if (busy || snapshot.paused === undefined) return
    queue.interruptPoll()
    setCommand('pause')
    void run(async signal => {
      try {
        const result = await api<unknown>(queuePausePath, {
          method: 'POST', signal,
          body: JSON.stringify({ paused: !snapshot.paused, queue_version: snapshot.queue_version }),
        })
        if (!isQueuePause(result, snapshot)) throw new TypeError('Invalid queue pause result')
        return result
      } catch (reason) {
        if (!signal.aborted) queue.refresh()
        throw reason
      }
    }, result => {
      // A confirmed switch leaves the order intact. Carry its version to
      // matching rows only, so a failed history read cannot force a stale move.
      function applyPause<T extends Generation>(item: T) {
        if (item.status !== 'queued' || item.queue_version !== snapshot.queue_version) return item
        return { ...item, queue_version: result.queue_version, estimated_wait_seconds: null }
      }
      setJob(prev => prev && applyPause(prev))
      queue.refresh(applyPause, result)
    })
  }

  function cancelAll(snapshot: GenerationQueue) {
    if (busy || !snapshot.queued_count) return
    setCommand('cancelAll')
    setSummary(undefined)
    void run(async signal => {
      try {
        const result = await api<unknown>(cancelAllQueuedPath, {
          method: 'POST', signal, body: JSON.stringify({ queue_version: snapshot.queue_version }),
        })
        if (!isQueueCancellation(result, snapshot)) throw new TypeError('Invalid cancellation result')
        return result
      } catch (reason) {
        // Reconcile both views even on a conflict or a lost acknowledgement.
        if (!signal.aborted) queue.refresh()
        throw reason
      }
    }, result => {
      // The receipt has no job IDs. Only the submitted snapshot proves membership.
      function markCancelled<T extends Generation>(item: T) {
        if (item.status !== 'queued' || item.queue_version !== snapshot.queue_version) return item
        return {
          ...item, status: 'cancelled' as const, error_code: null,
          queue_position: null, estimated_wait_seconds: null, queue_version: result.queue_version,
        }
      }
      setSummary(result)
      setJob(prev => prev && markCancelled(prev))
      queue.refresh(markCancelled)
    })
  }

  function retryAll(snapshot: GenerationQueue) {
    if (busy || !queue.historyReady || !snapshot.retryable_count) return
    // Freeze the pre-retry baseline before the POST, even if an old read
    // completes before React runs the effect cleanup. SSE stays connected.
    queue.interruptPoll()
    // All rows share one queue version. Compare IDs at submission, before
    // subsequent polls can include the actual replacements.
    const previousIds = new Set(queue.history?.map(row => row.id))
    if (job) previousIds.add(job.id)
    setCommand('retryAll')
    setRetrySummary(undefined)
    void run(async signal => {
      try {
        const result = await api<unknown>(retryFailedPath, {
          method: 'POST', signal, body: JSON.stringify({ queue_version: snapshot.queue_version }),
        })
        if (!isQueueRetry(result, snapshot) || Object.values(result.retries).some(id => previousIds.has(id))) {
          throw new TypeError('Invalid retry result')
        }
        return result
      } catch (reason) {
        if (!signal.aborted) queue.refresh()
        throw reason
      }
    }, result => {
      setRetrySummary(result)
      queue.refresh()
    })
  }

  const account = queue.account
  const paused = account?.paused === true
  const submitting = busy && !command
  const retrying = submitting || (pending?.kind === 'retry' && pending.id === job?.id)
  const cancellingAll = busy && command === 'cancelAll'
  const confirmed = command === 'cancelAll' ? summary : command === 'retryAll' ? retrySummary : undefined
  const priorityCommand = single && 'queueVersion' in single
  const actionError = errorStatus === 402 ? copy.insufficient
    : single?.kind === 'cancel' && errorStatus === 409 ? copy.notQueued
    : priorityCommand && errorCode === 'generation_not_reorderable' ? copy.notQueued
    : priorityCommand && errorStatus === 409 ? copy.priorityConflict
    : command ? copy.actionFailed : error
  return (
    <section className="draft-target generation">
      <h2>{t('Music preview', '音乐试听')}</h2>
      {fusionLabel && <p className="generation-fusion" aria-label={fusionLabel}>{fusionLabel}</p>}
      {notice.mode && (
        <div>
          <strong className="generation-mode">{notice.mode}</strong>
          <p>{t('One-second test tone · 5 credits', '一秒测试音 · 5 积分')}</p>
        </div>
      )}
      {dirty && <p>{t('Save your edits to preview the new revision.', '请先保存修改，再为新修订生成试听。')}</p>}
      <div role="status">
        {submitting && t('Submitting…', '正在提交…')}
        {fromHistory && job && <p lang={lang}>{copy.revision} {job.revision}</p>}
        {(job?.status === 'queued' || job?.status === 'failed') && notice.error && <p>{notice.error}</p>}
        {job?.status === 'queued' && <>
          <span lang={lang}>{paused ? copy.pausedJob : job.attempts ? copy.waitingRetry : copy.queued}</span>
          <QueueHint job={job} lang={lang} paused={paused} />
        </>}
        {job?.status === 'running' && <span lang={lang}>{copy.running}</span>}
        {job?.status === 'failed' && <span lang={lang}>{queue.replacement ? copy.awaitingRetry : copy.failureRefund}</span>}
        {job?.status === 'cancelled' && <span lang={lang}>
          {summary?.queue_version === job.queue_version ? copy.cancelled : copy.refunded}
        </span>}
        {job?.status === 'succeeded' && t(`V${job.version_number} saved · ${job.cost_credits} credits charged`,
          `已保存 V${job.version_number} · 已扣 ${job.cost_credits} 积分`)}
      </div>
      {active && disconnected === active && <button type="button" lang={lang} className="secondary-button" onClick={() => {
        setDisconnected(undefined)
        setConnection(connection + 1)
      }}>{copy.reconnect}</button>}
      {job?.status === 'queued' && <button type="button" lang={lang} className="secondary-button"
        disabled={busy} onClick={() => execute({ id: job.id, kind: 'cancel' })}>
        {pending?.id === job.id && pending.kind === 'cancel' ? copy.cancelling : copy.cancel}
      </button>}
      {!queue.replacement && (!job || job.status === 'failed' || job.status === 'cancelled') && (
        <button type="button" className="primary-button" lang={job ? lang : locale} disabled={busy || dirty} onClick={submit}>
          {!job ? t('Generate preview', '生成试听')
            : retrying ? copy.retrying
            : job.status === 'failed' ? copy.retryGeneration : copy.resubmit}
        </button>
      )}
      {error && !batch && <p role="alert" className="form-error">{actionError}</p>}
      {job?.audio_url && <AudioPreview key={job.audio_url} api={api} path={job.audio_url} />}
      <section className="generation-history-shell" lang={lang}>
        <div className="generation-history-toolbar">
          <label>{copy.language}
            <select value={lang} onChange={event => setSelected(event.target.value as GenerationHistoryLanguage)}>
              {generationHistoryLanguages.map(value => (
                <option key={value} value={value}>{generationHistoryCopy[value].name}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="generation-account-queue" aria-busy={changingPause}>
          {account?.paused !== undefined && <>
            <p role="status">{paused ? copy.queuePaused : copy.queueActive}</p>
            <button type="button" role="switch" aria-label={copy.pauseSwitch} aria-checked={paused}
              className="secondary-button" disabled={busy} onClick={() => togglePause(account)}>
              {changingPause ? copy.changingQueue : paused ? copy.resumeQueue : copy.pauseQueue}
            </button>
          </>}
          {command === 'pause' && error && <p role="alert" className="form-error">
            {errorCode === 'generation_queue_conflict' ? copy.priorityConflict : copy.pauseFailed}
          </p>}
        </div>
        <div className="generation-account-queue" aria-busy={cancellingAll}>
          {cancellingAll && <button type="button" className="secondary-button" disabled>{copy.cancellingAll}</button>}
          {!cancellingAll && account && account.queued_count > 0 && <>
            <p>{copy.queueScope.replace('{count}', String(account.queued_count))}</p>
            <button type="button" className="secondary-button" disabled={busy}
              onClick={() => cancelAll(account)}>{copy.cancelAll}</button>
          </>}
          {!cancellingAll && (account === null || account?.queued_count === 0) && <>
            {account === null ? <p role="alert">{copy.queueFailed}</p> : <p>{copy.queueEmpty}</p>}
            <button type="button" className="secondary-button" disabled={busy}
              onClick={() => queue.refresh()}>{copy.refreshQueue}</button>
          </>}
          {command === 'cancelAll' && error && <p role="alert" className="form-error">
            {errorCode === 'generation_queue_conflict' ? copy.priorityConflict : copy.bulkFailed}
          </p>}
          {command === 'cancelAll' && summary && <p role="status">{copy.bulkResult
            .replace('{count}', String(summary.cancelled_count))
            .replace('{credits}', String(summary.refunded_credits))}</p>}
        </div>
        <div className="generation-account-queue" aria-busy={retryingAll}>
          {retryingAll && <button type="button" className="secondary-button" disabled>{copy.retryingAll}</button>}
          {!retryingAll && account && !!account.retryable_count && <>
            <p>{copy.retryScope.replace('{total}', String(account.failed_count))
              .replace('{count}', String(account.retryable_count))}</p>
            <button type="button" className="secondary-button" disabled={busy || !queue.historyReady}
              onClick={() => retryAll(account)}>{copy.retryAll}</button>
            {queue.failed && <p>{copy.retryNeedsHistory}</p>}
          </>}
          {!retryingAll && !!account?.failed_count && !account.retryable_count && <p>{copy.retryUnavailable}</p>}
          {command === 'retryAll' && error && <p role="alert" className="form-error">
            {errorCode === 'generation_queue_conflict' ? copy.priorityConflict : copy.retryFailed}
          </p>}
          {command === 'retryAll' && retrySummary && <p role="status">{copy.retryResult
            .replace('{count}', String(retrySummary.retried_count))
            .replace('{skipped}', String(retrySummary.skipped_count))
            .replace('{failed}', String(retrySummary.failed_count))}
            {retrySummary.failed_count > 0 && ` ${copy.retryAdvice}`}</p>}
        </div>
        {queue.failed && <div className="workspace-state">
          <p role="alert">{copy.failed}{confirmed && ` ${copy.checkOlder}`}</p>
          <button type="button" className="secondary-button" onClick={() => queue.refresh()}>{copy.retry}</button>
        </div>}
        {!queue.failed && !queue.history && <p role="status">{copy.loading}</p>}
        {queue.history && <HistoryItems history={queue.history} current={job} lang={lang} receipt={retrySummary}
          paused={paused} busy={busy} pending={pending} execute={execute} />}
      </section>
    </section>
  )
}

function QueueHint({ job, lang, paused }: { job: Generation, lang: GenerationHistoryLanguage, paused: boolean }) {
  const hint = queueHint(job, lang, paused)
  return hint ? <p className="generation-queue-hint" lang={lang}>{hint}</p> : null
}

function HistoryItems({ history, current, lang, receipt, paused, busy, pending, execute }: {
  history: GenerationHistory[], current?: Generation, lang: GenerationHistoryLanguage, receipt?: QueueRetry,
  paused: boolean, busy: boolean, pending?: Command, execute: (action: Command) => void
}) {
  const copy = generationHistoryCopy[lang]
  return (
    <section className="generation-history" aria-label={copy.title}>
      <h3>{copy.title}</h3>
      {!history.length && <p>{copy.empty}</p>}
      {history.map(row => {
        const item = current?.id === row.id ? { ...row, ...current } : row
        const kind = item.status === 'queued' ? 'cancel' : item.status === 'failed' ? 'retry' : 'replay'
        const working = pending?.id === item.id && pending.kind === kind
        const awaitingHistory = !!receipt && Object.hasOwn(receipt.retries, item.id) &&
          !history.some(row => row.id === receipt.retries[item.id])
        const label = kind === 'cancel' ? (working ? copy.cancelling : copy.cancel)
          : kind === 'retry' ? (working ? copy.retrying : copy.retryGeneration)
          : working ? copy.replaying : copy.replay
        return (
          <article className="generation-history-item" key={item.id}>
            <div className="generation-history-head">
              <strong>{copy.revision} {item.revision}</strong>
              <span>{paused && item.status === 'queued' ? copy.pausedJob : generationHistoryStatus(item.status, lang)}</span>
            </div>
            <QueueHint job={item} lang={lang} paused={paused} />
            <p>{copy[item.mock ? 'simulation' : 'unavailable']} · {new Date(item.created_at).toLocaleString(lang)}</p>
            <details>
              <summary>{copy.parameters}</summary>
              <pre>{JSON.stringify(item.params, null, 2)}</pre>
            </details>
            {item.status === 'queued' && <div className="generation-priority-actions">
              {(['up', 'down', 'top'] as const).map(action => {
                const label = action === 'up' ? copy.moveUp : action === 'down' ? copy.moveDown : copy.moveTop
                const working = pending?.id === item.id && pending.kind === action
                return <button type="button" className="secondary-button" key={action}
                  disabled={busy || (action !== 'down' && item.queue_position === 1)}
                  aria-label={`${working ? copy.moving : label} · ${copy.revision} ${item.revision}`}
                  onClick={() => execute({ id: item.id, kind: action, queueVersion: item.queue_version })}>
                  {working ? copy.moving : label}
                </button>
              })}
            </div>}
            {item.status !== 'running' && (
              <button type="button" className="secondary-button" disabled={busy || awaitingHistory}
                aria-label={`${label} · ${copy.revision} ${item.revision}`}
                onClick={() => execute({ id: item.id, kind })}>{label}</button>
            )}
          </article>
        )
      })}
    </section>
  )
}
