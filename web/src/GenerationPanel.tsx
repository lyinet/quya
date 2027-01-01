import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { AudioPreview } from './AudioPreview'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import type { Draft } from './drafts'
import {
  applyProgress, cancelAllQueuedPath, cancelGenerationPath, followGeneration, fusionGenerationLabel,
  generationHistoryCopy, generationHistoryLanguages, generationHistoryStatus, generationPayload,
  generationQueuePath, hasQueuePosition, isActive, isGenerationHistory, isGenerationQueue, isQueueCancellation,
  isQueuePause, isQueueRetry, localResumeTime, previewNotice, queueHint, queuePausePath, reorderGenerationPath,
  replayGenerationPath, retryFailedPath,
} from './generations'
import type {
  Generation, GenerationHistory, GenerationHistoryLanguage, GenerationQueue, QueueCancellation, QueuePause, QueueRetry,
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
  const [account, setAccount] = useState<GenerationQueue>()
  const [accountFailed, setAccountFailed] = useState(false)
  const [queueVersion, setQueueVersion] = useState(job?.queue_version ?? 0)
  // The account GET can finish before React commits the history update.
  const latestVersion = useRef(queueVersion)
  const priorityVersion = useRef(0)
  const [failed, setFailed] = useState(false)
  const polling = useRef<AbortController | null>(null)
  const lastQueueSnapshot = useRef<GenerationQueue | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  const load = useEffectEvent((signal: AbortSignal) =>
    api<GenerationHistory[]>(`/api/songs/${songId}/generations`, { signal }))
  function observeVersion(version: number, priority = false) {
    if (!Number.isSafeInteger(version) || version < latestVersion.current) return false
    if (priority) priorityVersion.current = version
    if (version > latestVersion.current) {
      latestVersion.current = version
      setQueueVersion(version)
    }
    return true
  }
  function reconcileQueue(next: GenerationQueue) {
    const previous = lastQueueSnapshot.current
    // A version identifies a single pause state and deadline. Keep the version
    // after resume too, so a stale GET cannot bring back an expired timer.
    if (previous && next.queue_version === previous.queue_version && previous.paused !== undefined &&
      (next.paused !== previous.paused || next.resume_at !== previous.resume_at)) return previous
    if (!observeVersion(next.queue_version)) return previous
    lastQueueSnapshot.current = next
    return next
  }
  const loadAccount = useEffectEvent((signal: AbortSignal) =>
    api<unknown>(generationQueuePath, { signal }))
  // Different drafts can share the same revision number. Only switch to the
  // new ID named by the receipt, once this song's history confirms it.
  const replacement = job && (job.status === 'failed' || isActive(job)) &&
    receipt && Object.hasOwn(receipt.retries, job.id) ? receipt.retries[job.id] : undefined
  const receive = useEffectEvent((items: GenerationHistory[]) => {
    // A refresh can clear the account counts. A successful move still
    // confirms a rank and version even when the preview is a different job.
    const refreshing = !account && lastQueueSnapshot.current
    const minimum = refreshing ? priorityVersion.current : latestVersion.current
    const previous = new Map(history?.map(item => [item.id, item]))
    if (items.some(item => item.queue_version < minimum ||
      (item.status === 'queued' && item.queue_version < (previous.get(item.id)?.queue_version ?? 0)))) {
      throw new TypeError('Stale generation history')
    }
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
    for (const item of items) observeVersion(item.queue_version)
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
        const value = await loadAccount(signal)
        if (signal.aborted) return
        if (!isGenerationQueue(value)) throw new TypeError('Invalid queue snapshot')
        const snapshot = reconcileQueue(value)
        if (!snapshot || snapshot.queue_version < latestVersion.current) throw new TypeError('Stale queue snapshot')
        setAccount(snapshot)
        // Ignoring a stale response cannot confirm counts after a failed read.
        if (snapshot === value) setAccountFailed(false)
        active ||= snapshot.queued_count > 0
      } catch {
        if (signal.aborted) return
        // Preserve the confirmed switch in either direction, but never offer
        // batch actions based on counts we could not refresh.
        setAccountFailed(true)
        // If both reads lag a move, keep polling the last confirmed work.
        const last = lastQueueSnapshot.current
        active ||= !!last?.resume_at || !!last?.queued_count
      }
      // Even an empty queue needs a fresh GET at its deadline. Only the
      // worker can end the pause. Poll until its newer snapshot arrives.
      const deadline = lastQueueSnapshot.current?.resume_at
      if (active) timer = setTimeout(poll, 2000)
      else if (deadline) {
        const delay = Math.max(2000, Math.min(2_147_483_647, Date.parse(deadline) - Date.now()))
        timer = setTimeout(poll, delay)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [songId, job?.id, job?.status, attempt, awaitingReceipt])

  function refresh(update?: (item: GenerationHistory) => GenerationHistory, snapshot?: GenerationQueue) {
    if (update) setHistory(items => items?.map(update))
    const last = lastQueueSnapshot.current
    const confirmed = last?.paused || last?.resume_at !== undefined ? last : undefined
    setAccount(snapshot ? reconcileQueue(snapshot) : confirmed)
    setAttempt(n => n + 1)
  }
  // History cannot confirm the account's timer or counts. Keep the last
  // switch visible without authorizing writes against its old snapshot.
  const accountStale = !!account && account.queue_version < queueVersion
  return {
    history, account: accountFailed ? null : accountStale ? undefined : account, pauseSnapshot: account,
    failed, refresh, replacement, accountStale, observeVersion, queueVersion,
    isCurrentVersion: (version: number) => version === latestVersion.current,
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
      if (signal.aborted) return
      queue.observeVersion(final.queue_version)
      setJob(prev => prev && applyProgress(prev, final))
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
    }), next => {
      queue.observeVersion(next.queue_version)
      setJob(next)
    })
  }

  function execute(action: Command) {
    const cancel = action.kind === 'cancel'
    const priority = 'queueVersion' in action
    // A newer read can arrive before React commits the disabled buttons.
    if (priority && !queue.isCurrentVersion(action.queueVersion)) return
    setCommand(action)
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
      const current = queue.observeVersion(next.queue_version, priority)
      if (priority && !current) return queue.refresh()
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

  function changePause(snapshot: GenerationQueue, change: QueuePause) {
    if (busy || queue.accountStale || snapshot.paused === undefined) return
    queue.interruptPoll()
    setCommand('pause')
    void run(async signal => {
      try {
        const result = await api<unknown>(queuePausePath, {
          method: 'POST', signal,
          body: JSON.stringify({ ...change, queue_version: snapshot.queue_version }),
        })
        if (!isQueuePause(result, snapshot, change)) throw new TypeError('Invalid queue pause result')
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
      queue.observeVersion(result.queue_version)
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
      queue.observeVersion(result.queue_version)
      setRetrySummary(result)
      queue.refresh()
    })
  }

  const { account, pauseSnapshot } = queue
  const paused = pauseSnapshot?.paused === true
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
          <QueueHint job={job} lang={lang} paused={paused} ready={positionReady(job, queue.queueVersion)}
            showLast={queue.failed && command === 'cancelAll' && !!summary} />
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
          {pauseSnapshot?.paused !== undefined && <PauseControls key={pauseSnapshot.resume_at ?? String(paused)}
            account={pauseSnapshot} lang={lang} busy={busy || queue.accountStale} changing={changingPause}
            change={input => changePause(pauseSnapshot, input)} />}
          {command === 'pause' && error && <p role="alert" className="form-error">
            {errorCode === 'generation_queue_conflict' ? copy.priorityConflict
              : errorStatus === 400 ? copy.invalidResume : copy.pauseFailed}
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
          queueVersion={queue.queueVersion} paused={paused} busy={busy} pending={pending} execute={execute} />}
      </section>
    </section>
  )
}

function PauseControls({ account, lang, busy, changing, change }: {
  account: GenerationQueue, lang: GenerationHistoryLanguage, busy: boolean, changing: boolean,
  change: (input: QueuePause) => void,
}) {
  const copy = generationHistoryCopy[lang]
  const { paused, resume_at: deadline } = account
  const [choice, setChoice] = useState(deadline ? 'scheduled' : 'manual')
  const [localTime, setLocalTime] = useState('')
  const [invalid, setInvalid] = useState(false)

  function pause() {
    if (choice === 'manual') return change({ paused: true })
    const resume_at = choice === 'hour' ? new Date(Date.now() + 3_600_000).toISOString() : localResumeTime(localTime)
    if (!resume_at) return setInvalid(true)
    change({ paused: true, resume_at })
  }

  return <>
    <p role="status">{paused ? copy.queuePaused : copy.queueActive}
      {deadline && <> {copy.resumeAt} <time dateTime={deadline}>
        {new Date(deadline).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'long' })}
      </time></>}
    </p>
    {deadline !== undefined && <>
      <label>{copy.resumeChoice}
        <select disabled={busy} value={choice} onChange={event => {
          setChoice(event.target.value)
          setInvalid(false)
        }}>
          {deadline && <option value="scheduled">{copy.resumeScheduled}</option>}
          <option value="manual">{copy.resumeManual}</option>
          <option value="hour">{copy.resumeHour}</option>
          <option value="custom">{copy.resumeCustom}</option>
        </select>
      </label>
      {choice === 'custom' && <label>{copy.resumeLocal}
        <input type="datetime-local" disabled={busy} value={localTime} aria-invalid={invalid}
          onChange={event => {
            setLocalTime(event.target.value)
            setInvalid(false)
          }} />
      </label>}
      {invalid && <p role="alert" className="form-error">{copy.invalidResume}</p>}
      {paused && choice !== 'scheduled' && (deadline || choice !== 'manual') &&
        <button type="button" className="secondary-button" disabled={busy} onClick={pause}>
          {choice === 'manual' ? copy.clearResume : copy.setResume}
        </button>}
    </>}
    <button type="button" role="switch" aria-label={copy.pauseSwitch} aria-checked={paused}
      className="secondary-button" disabled={busy} onClick={() => paused ? change({ paused: false }) : pause()}>
      {changing ? copy.changingQueue : paused ? copy.resumeQueue : copy.pauseQueue}
    </button>
  </>
}

// A move confirms only the returned job. An account read confirms no ranks.
function positionReady(job: Generation, queueVersion: number) {
  return job.queue_version === queueVersion && hasQueuePosition(job)
}

function QueueHint({ job, lang, paused, ready, showLast }: {
  job: Generation, lang: GenerationHistoryLanguage, paused: boolean, ready: boolean, showLast?: boolean
}) {
  if (job.status !== 'queued') return null
  const copy = generationHistoryCopy[lang]
  const position = `${copy.queuePosition} ${job.queue_position}`
  // Resume can confirm a position before its ETA. Bulk cancellation has
  // no job IDs, so a failed reread leaves only the preview's prior position.
  const hint = ready ? queueHint(job, lang, paused) || position
    : showLast && hasQueuePosition(job) ? `${copy.lastConfirmed} · ${position}`
    : copy.positionPending
  return <p className="generation-queue-hint" lang={lang}>{hint}</p>
}

function HistoryItems({ history, current, lang, receipt, queueVersion, paused, busy, pending, execute }: {
  history: GenerationHistory[], current?: Generation, lang: GenerationHistoryLanguage, receipt?: QueueRetry,
  queueVersion: number, paused: boolean, busy: boolean, pending?: Command, execute: (action: Command) => void
}) {
  const copy = generationHistoryCopy[lang]
  return (
    <section className="generation-history" aria-label={copy.title}>
      <h3>{copy.title}</h3>
      {!history.length && <p>{copy.empty}</p>}
      {history.map(row => {
        const item = current?.id === row.id ? { ...row, ...current } : row
        const ready = positionReady(item, queueVersion)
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
            <QueueHint job={item} lang={lang} paused={paused} ready={ready} />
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
                  disabled={busy || !ready || (action !== 'down' && item.queue_position === 1)}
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
