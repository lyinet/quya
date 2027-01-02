import { useCallback, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { ProfileAccount, ProfilePicker, useProviderProfiles } from './ProviderProfiles'
import { PreviewEvents } from './PreviewEvents'
import { GenerationTasks } from './GenerationTasks'
import { generationTaskCopy } from './generationTaskCopy'
import { RecoveryControls, RecoveryNotice } from './PreviewRecovery'
import { AudioPreview } from './AudioPreview'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi, ServerTimeSample } from './WorkspaceApi'
import { downloadBlob } from './download'
import type { Draft } from './drafts'
import { jobBatchCopy, selectionAction, sendJobSelection } from './generationBatch'
import { useJobSelection } from './useJobSelection'
import type { SelectionControls } from './useJobSelection'
import {
  applyProgress, cancelAllQueuedPath, cancelGenerationPath, createQueueClock, followGeneration, fusionGenerationLabel,
  generationHistoryCopy, generationHistoryLanguages, generationHistoryStatus, generationLanguage, generationPayload,
  generationQueuePath, generationStatuses, hasQueuePosition, isActive, isGenerationHistory, isGenerationQueue,
  isGenerationSnapshot, isQueueCancellation, isQueuePause, isQueueRetry, isStaleAttempt, localResumeTime,
  previewNotice, previewProgress, queueHint, queuePausePath, profileName, reorderGenerationPath, replayGenerationPath,
  resumeCountdown, retryFailedPath, savedVersion, withKnownProfile,
} from './generations'
import type {
  Generation, GenerationHistory, GenerationHistoryLanguage, GenerationQueue, QueueCancellation, QueuePause, QueueRetry,
  ProfileSelection, RecoveryScenario,
} from './generations'
import { Locale, useText } from './locale'
import {
  acceptProviderStatus, localProviderStatus, providerStatusCopy, providerStatusPath,
} from './providerStatus'
import type { ProviderStatusResponse } from './providerStatus'

type Props = {
  api: RequestApi, draft: Draft, dirty: boolean, onVersion: (number: number) => void
  saveGenerate?: (profile: ProfileSelection) => void
  unconfirmedSubmission?: boolean
  deletedVersions?: ReadonlySet<string>
  language?: [GenerationHistoryLanguage | undefined, (lang: GenerationHistoryLanguage) => void]
}

export function GenerationPanel(props: Props) {
  const t = useText()
  // Copy numbers can collide across accounts. Drop pending confirmations,
  // requests and cached job details when the same panel changes owners.
  const account = useContext(ProfileAccount)
  const { generation_id: id, revision } = props.draft
  const matchesDraft = useCallback((value: unknown): value is Generation =>
    isGenerationSnapshot(value) && value.id === id && value.revision === revision &&
    (!value.source_draft_id || value.source_draft_id === props.draft.id), [id, revision, props.draft.id])
  if (!id) return <Preview key={`${account}:${props.draft.id}:${revision}`} {...props} />
  return (
    <Load<Generation> key={`${account}:${id}`} api={props.api} url={`/api/generations/${id}`} validate={matchesDraft}
      loading={t('Loading preview…', '正在读取试听…')}>
      {job => <Preview {...props} initial={job} />}
    </Load>
  )
}

type PriorityAction = 'up' | 'down' | 'top' | 'raise' | 'lower'
type QueueCommand = { id: string, kind: 'cancel' }
  | { id: string, kind: 'retry' | 'replay', revision: number }
  | { id: string, kind: PriorityAction, queueVersion: number }
type Command = QueueCommand | { id: string, kind: 'attachment' }

// A job's SSE stream has no events when another job leaves the queue. Refresh
// one song snapshot while there is work, including jobs on other revisions.
function useSongQueue(api: RequestApi, songId: string, job: Generation | undefined,
  receipt: QueueRetry | undefined, awaitingReceipt: boolean,
  onProgress: (item: Generation, replacing: boolean) => void,
  onVersion: Props['onVersion'], deletedVersions: Props['deletedVersions']) {
  const [history, setHistory] = useState<GenerationHistory[]>()
  const lastHistory = useRef<GenerationHistory[]>([])
  const [account, setAccount] = useState<GenerationQueue>()
  const [accountFailed, setAccountFailed] = useState(false)
  const [clock] = useState(createQueueClock)
  const [resumeDue, setResumeDue] = useState<number>()
  const previewActive = isActive(job)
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
  const observeVersion = useCallback((version: number, priority = false) => {
    if (!Number.isSafeInteger(version) || version < latestVersion.current) return false
    if (priority) priorityVersion.current = version
    if (version > latestVersion.current) {
      latestVersion.current = version
      setQueueVersion(version)
    }
    return true
  }, [])
  const reconcileQueue = useCallback((next: GenerationQueue, serverTime?: ServerTimeSample) => {
    const previous = lastQueueSnapshot.current
    // A version identifies a single pause state and deadline. Keep the version
    // after resume too, so a stale GET cannot bring back an expired timer.
    if (previous && next.queue_version === previous.queue_version && previous.paused !== undefined &&
      (next.paused !== previous.paused || next.resume_at !== previous.resume_at ||
        next.queued_count !== previous.queued_count)) return
    if (!observeVersion(next.queue_version)) return
    // Arm only future deadlines. An already-due snapshot goes straight to
    // worker polling, even when a new Date header corrects the clock.
    if (serverTime) clock.sync(serverTime)
    const due = clock.deadline(next.resume_at)
    setResumeDue(due !== undefined && due > performance.now() ? due : undefined)
    lastQueueSnapshot.current = next
    return next
  }, [clock, observeVersion])
  const loadAccount = useEffectEvent((signal: AbortSignal, onServerTime: (sample: ServerTimeSample) => void) =>
    api<unknown>(generationQueuePath, { signal, onServerTime }))
  // Different drafts can share the same revision number. Only switch to the
  // new ID named by the receipt, once this song's history confirms it.
  const replacement = job && (job.status === 'failed' || isActive(job)) &&
    receipt && Object.hasOwn(receipt.retries, job.id) ? receipt.retries[job.id] : undefined
  const receive = useEffectEvent((incoming: GenerationHistory[]) => {
    // A refresh can clear the account counts. A successful move still
    // confirms a rank and version even when the preview is a different job.
    const refreshing = !account && lastQueueSnapshot.current
    const previous = new Map(history?.map(item => [item.id, item]))
    const items = incoming.map(row => withKnownProfile(row, job, previous.get(row.id)))
    if (items.some(item => {
      const prior = previous.get(item.id)
      if (item.status === 'queued' && prior && item.queue_version < prior.queue_version) return true
      // Refresh may clear the counts after a conflict, but an older snapshot
      // cannot finish a preview or reopen a terminal job.
      if (prior && (item.revision !== prior.revision || isStaleAttempt(prior, item) ||
        (!isActive(prior) && item.status !== prior.status))) return true
      const finishing = !isActive(item) && (isActive(prior) || (item.id === job?.id && isActive(job)))
      return item.queue_version < (refreshing && !finishing ? priorityVersion.current : latestVersion.current)
    })) {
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
        if (source?.status !== 'failed' || !next || source.revision !== next.revision ||
          next.queue_version < Math.max(receipt.queue_version, latestVersion.current)) {
          throw new TypeError('History does not match the retry receipt')
        }
        newIds.add(nextId)
      }
    }
    const current = items.find(item => item.id === (replacement ?? job?.id))
    if (current && (current.revision !== job?.revision ||
      (!replacement && !isActive(current) && current.attempts < job.attempts) ||
      (current.status === 'succeeded' && !savedVersion(current) && (replacement || isActive(job))))) {
      throw new TypeError('Unconfirmed generation history')
    }
    for (const item of items) observeVersion(item.queue_version)
    setFailed(false)
    lastHistory.current = items
    setHistory(items)
    if (current && job && (replacement || isActive(job) || (!job.provider_profile && current.provider_profile) ||
      (!job.provider_profile_copy && current.provider_profile_copy) ||
      (!job.provider_profile_name && current.provider_profile_name))) {
      onProgress(current, !!replacement)
    }
    // A new retry can finish before the first poll, without an active row
    // in the previous history. Notify once, leaving the open preview to SSE.
    const finished = items.find(item => {
      if (item.id === current?.id || !savedVersion(item)) return false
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
    let pendingHistory: Promise<boolean> | undefined
    function resumeDueNow() {
      const due = clock.deadline(lastQueueSnapshot.current?.resume_at)
      return due !== undefined && due <= performance.now()
    }
    async function readHistory() {
      const request = new AbortController()
      const abort = () => request.abort()
      signal.addEventListener('abort', abort)
      const timeout = setTimeout(abort, 10_000)
      try {
        // Release the poll even if the API does not settle on abort.
        const cancelled = new Promise<never>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        })
        return await Promise.race([load(request.signal), cancelled])
      } catch {
        return undefined
      } finally {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
      }
    }
    function applyHistory(items?: GenerationHistory[]) {
      if (signal.aborted) return false
      try {
        if (!isGenerationHistory(items)) throw new TypeError('Invalid generation history')
        receive(items)
        return items.some(isActive)
      } catch {
        setFailed(true)
        return false
      }
    }
    async function poll() {
      if (signal.aborted) return
      // At expiry share one history GET across worker checks without delaying
      // the account. Otherwise apply history immediately before the account GET.
      if (resumeDueNow() && !pendingHistory) {
        pendingHistory = readHistory().then(applyHistory).finally(() => { pendingHistory = undefined })
      }
      const historyActive = pendingHistory ?? applyHistory(await readHistory())
      // Song history may be empty while another song has queued jobs.
      if (signal.aborted) return
      let accountActive: boolean
      try {
        // Bind the clock sample to this read, including its abort and version checks.
        let serverTime: ServerTimeSample | undefined
        const value = await loadAccount(signal, time => { serverTime = time })
        if (signal.aborted) return
        if (!isGenerationQueue(value)) throw new TypeError('Invalid queue snapshot')
        const snapshot = reconcileQueue(value, serverTime)
        if (!snapshot) throw new TypeError('Stale queue snapshot')
        setAccount(snapshot)
        setAccountFailed(false)
        accountActive = snapshot.queued_count > 0
      } catch {
        if (signal.aborted) return
        // Preserve the confirmed switch in either direction, but never offer
        // batch actions based on counts we could not refresh.
        setAccountFailed(true)
        // If both reads lag a move, keep polling the last confirmed work.
        const last = lastQueueSnapshot.current
        if (last?.paused !== undefined) setAccount(last)
        accountActive = !!last?.resume_at || !!last?.queued_count
      }
      // Poll an expired pause even with no jobs. Before stopping, check
      // whether pending history overtook the account with a newer version.
      const versionAtRead = latestVersion.current
      // Running previews no longer count as queued. Keep their fallback poll
      // alive across transient errors even if the event stream has closed.
      if (previewActive || accountActive || resumeDueNow() || await historyActive || latestVersion.current > versionAtRead) {
        if (!signal.aborted) timer = setTimeout(poll, 2000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [songId, job?.id, job?.status, previewActive, attempt, awaitingReceipt, clock, reconcileQueue, deletedVersions])

  function reread() {
    polling.current?.abort()
    setAttempt(n => n + 1)
  }
  useEffect(() => {
    // Another tab may have replaced or cleared even an empty queue's timer.
    function revisit() {
      if (document.visibilityState !== 'hidden') reread()
    }
    document.addEventListener('visibilitychange', revisit)
    window.addEventListener('focus', revisit)
    return () => {
      document.removeEventListener('visibilitychange', revisit)
      window.removeEventListener('focus', revisit)
    }
  }, [])

  function refresh(update?: (item: GenerationHistory) => GenerationHistory, snapshot?: GenerationQueue) {
    if (update) setHistory(items => items?.map(update))
    const last = lastQueueSnapshot.current
    const confirmed = last?.paused || last?.resume_at !== undefined ? last : undefined
    setAccount(snapshot ? reconcileQueue(snapshot) ?? confirmed : confirmed)
    setAttempt(n => n + 1)
  }
  // History cannot confirm the account's timer or counts. Keep the last
  // switch visible without authorizing writes against its old snapshot.
  const accountStale = !!account && account.queue_version < queueVersion
  return {
    history, account: accountFailed ? null : accountStale ? undefined : account, pauseSnapshot: account,
    failed, refresh, replacement, accountStale, observeVersion, queueVersion,
    now: clock.now, resumeDue, onDeadline: (due: number) => {
      if (due === clock.deadline(lastQueueSnapshot.current?.resume_at)) reread()
    },
    isCurrentVersion: (version: number) => version === latestVersion.current,
    isStaleVersion: (version: number) => version < latestVersion.current,
    // Running → succeeded leaves the queue version unchanged. A delayed
    // submission can resolve after history has already published its child.
    reconcileReceipt(next: Generation) {
      const known = lastHistory.current.find(row => row.id === next.id)
      if (!known) return next
      if (known.revision !== next.revision) throw new TypeError('Unrelated generation history')
      const latest = known.queue_version === next.queue_version ? applyProgress(known, next) : next
      return withKnownProfile(latest, known, next)
    },
    historyReady: history !== undefined && !failed,
    interruptPoll: () => polling.current?.abort(),
  }
}

function Preview({ api, draft, dirty, initial, onVersion, language, deletedVersions,
  saveGenerate, unconfirmedSubmission }: Props & { initial?: Generation }) {
  const locale = useContext(Locale)
  const localLanguage = useState<GenerationHistoryLanguage>()
  const [selected, setSelected] = language ?? localLanguage
  const lang = selected ?? locale
  const languageTag = lang === 'zh-Hant' ? 'zh-TW' : lang
  const copy = generationHistoryCopy[lang]
  const tasks = generationTaskCopy[lang]
  const fusionLabel = fusionGenerationLabel(draft.reuse, lang)
  const profiles = useProviderProfiles(api)
  const [job, setJob] = useState(initial)
  const [fromHistory, setFromHistory] = useState(false)
  const notice = previewNotice(job, lang)
  const stageLabel = job?.mock && job.status === 'running' && job.stage ? copy[job.stage] : undefined
  const [disconnected, setDisconnected] = useState<string>()
  const [connection, setConnection] = useState(0)
  const [command, setCommand] = useState<Command | 'cancelAll' | 'retryAll' | 'pause' | 'quote' | 'confirm'>()
  const [summary, setSummary] = useState<QueueCancellation>()
  const [selectedRefund, setSelectedRefund] = useState<{ id: string, credits: number }>()
  const [retrySummary, setRetrySummary] = useState<QueueRetry>()
  const { busy, error, errorStatus, errorCode, run, clearError } = useAction()
  const selectionCommand = command === 'quote' || command === 'confirm' ? command : undefined
  const batch = typeof command === 'string'
  const single = batch ? undefined : command
  const pending = busy ? single : undefined
  const active = job && isActive(job) ? job.id : null
  const retryingAll = busy && command === 'retryAll'
  const changingPause = busy && command === 'pause'
  const notifiedVersion = useRef<number | null>(null)
  const notifyVersion = useCallback((version: number) => {
    if (notifiedVersion.current === version) return
    notifiedVersion.current = version
    onVersion(version)
  }, [onVersion])
  const awaitingReceipt = retryingAll || changingPause || (busy && command === 'confirm')
  const queue = useSongQueue(api, draft.song_id, job, retrySummary, awaitingReceipt, (item, replacing) => {
    setJob(prev => {
      if (replacing) return item
      if (!prev) return prev
      if (isActive(prev)) return applyProgress(prev, item)
      // Reopened terminal details may lack the profile returned by history.
      return withKnownProfile(prev, prev, item)
    })
  }, notifyVersion, deletedVersions)

  // Deleting an output invalidates its audio and version link, not the active
  // job, queue controls or receipts. A reload can still return older history.
  const outputDeleted = job?.version_id && deletedVersions?.has(job.version_id)
  const completed = outputDeleted ? null : savedVersion(job)
  const history = deletedVersions ? queue.history?.map(item =>
    item.version_id && deletedVersions.has(item.version_id)
      ? { ...item, version_id: null, version_number: null, audio_url: null } : item) : queue.history
  useEffect(() => {
    if (completed !== null) notifyVersion(completed)
  }, [completed, notifyVersion])
  const watch = useEffectEvent((id: string, signal: AbortSignal) =>
    followGeneration(api, id, signal, progress => {
      if (!signal.aborted) setJob(prev => prev?.id === id ? applyProgress(prev, progress) : prev)
    }))
  // A stream can span multiple attempts. Compare against the latest render
  // before a late detail can raise the queue version and block the next poll.
  const receiveFinal = useEffectEvent((final: Generation) => {
    if (final.id !== job?.id || final.revision !== job.revision || final.attempts < job.attempts ||
      (final.status === 'succeeded' && !savedVersion(final)) || !queue.observeVersion(final.queue_version)) {
      throw new TypeError('Unconfirmed generation detail')
    }
    setJob(prev => prev && applyProgress(prev, final))
  })
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    watch(active, signal).then(final => {
      if (!signal.aborted) receiveFinal(final)
    }).catch(() => {
      if (!signal.aborted) setDisconnected(active)
    })
    return () => controller.abort()
  }, [active, connection])

  // Both draft submission and replay can be overtaken by an account read.
  // Recheck the accepted ID once, never repeat the POST or change revisions.
  async function confirmReceipt(receipt: Generation, revision: number, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!isGenerationSnapshot(receipt) || receipt.revision !== revision) {
      throw new TypeError('Invalid generation receipt')
    }
    if (!queue.isStaleVersion(receipt.queue_version)) return receipt
    const detail = await api<Generation>(`/api/generations/${receipt.id}`, { signal })
    if (detail.id !== receipt.id || detail.revision !== revision) {
      throw new TypeError('Unrelated generation detail')
    }
    return withKnownProfile(detail, detail, receipt)
  }

  function acceptPreview(next: Generation) {
    if (!isGenerationSnapshot(next) || (next.status === 'succeeded' && !savedVersion(next)) ||
      !queue.observeVersion(next.queue_version)) {
      queue.refresh()
      throw new TypeError('Unconfirmed generation receipt')
    }
    setJob(queue.reconcileReceipt(next))
  }

  function submit(simulation: boolean | RecoveryScenario = false) {
    // A replay can belong to an older revision or another draft of this song.
    if (fromHistory && job) return execute({ id: job.id, revision: job.revision, kind: 'retry' })
    setCommand(undefined)
    void run(async signal => {
      const receipt = await api<Generation>('/api/generations', {
        method: 'POST', signal, body: JSON.stringify(generationPayload(draft, job, simulation, profiles.selected)),
      })
      const next = await confirmReceipt(receipt, draft.revision, signal)
      if (next.source_draft_id && (next.source_draft_id !== draft.id ||
          next.snapshot_revision !== (draft.head_revision ?? draft.revision))) {
        throw new TypeError('Unrelated draft preview')
      }
      return next
    }, acceptPreview)
  }

  function changeAttachment(item: Generation, attached: boolean) {
    if (busy || item.source_draft_id !== draft.id || !item.snapshot_revision ||
      !savedVersion(item) || !item.version_id || deletedVersions?.has(item.version_id)) return
    const expected = attached ? item.version_id : null
    setCommand({ id: item.id, kind: 'attachment' })
    void run(async signal => {
      try {
        const result = await api<Generation>(`/api/generations/${item.id}/attachment`, {
          method: 'POST', signal, body: JSON.stringify({
            draft_id: draft.id, snapshot_revision: item.snapshot_revision, version_id: item.version_id, attached,
          }),
        })
        if (!isGenerationSnapshot(result) || result.id !== item.id || result.source_draft_id !== draft.id ||
            result.revision !== item.revision || result.snapshot_revision !== item.snapshot_revision ||
            result.status !== 'succeeded' || result.version_id !== item.version_id ||
            result.version_number !== item.version_number || result.attached_version_id !== expected) {
          throw new TypeError('Unconfirmed attachment')
        }
      } catch (reason) {
        if (!signal.aborted) queue.refresh()
        throw reason
      }
    }, () => {
      // Invalidate in-flight reads. Replays and checkouts share a snapshot,
      // but a matching revision in a different draft is unrelated.
      queue.interruptPoll()
      function update<T extends Generation>(row: T): T {
        return row.source_draft_id === draft.id && row.snapshot_revision === item.snapshot_revision
          ? { ...row, attached_version_id: expected } : row
      }
      setJob(previous => previous && update(previous))
      queue.refresh(update)
    })
  }

  function execute(action: QueueCommand) {
    const cancel = action.kind === 'cancel'
    const priority = 'queueVersion' in action
    // A newer read can arrive before React commits the disabled buttons.
    if (busy || (priority && !queue.isCurrentVersion(action.queueVersion))) return
    setCommand(action)
    const path = cancel ? cancelGenerationPath(action.id)
      : priority ? reorderGenerationPath(action.id) : replayGenerationPath(action.id)
    void run(async signal => {
      try {
        const next = await api<Generation>(path, {
          method: 'POST', signal,
          ...(priority ? {
            body: JSON.stringify({ action: action.kind, queue_version: action.queueVersion }),
          } : {}),
        })
        if ('revision' in action) return await confirmReceipt(next, action.revision, signal)
        if (!isGenerationSnapshot(next) || next.id !== action.id) throw new TypeError('Unrelated generation receipt')
        if ((action.kind === 'raise' || action.kind === 'lower') &&
          (!hasQueuePosition(next) || next.queue_version !== action.queueVersion + 1)) {
          throw new TypeError('Invalid priority receipt')
        }
        return next
      } catch (reason) {
        // A claim may have won the race or an HTTP response may have been lost.
        if (!signal.aborted) queue.refresh()
        throw reason
      }
    }, next => {
      if (cancel || priority) {
        if (!queue.observeVersion(next.queue_version, priority)) return queue.refresh()
        setJob(prev => prev?.id === action.id ? applyProgress(prev, next) : prev)
        queue.refresh(item => item.id === next.id ? { ...item, ...applyProgress(item, next) } : item)
      } else {
        acceptPreview(next)
        setFromHistory(true)
        queue.refresh()
      }
    })
  }

  function changePause(snapshot: GenerationQueue, change: QueuePause) {
    if (busy || !queue.isCurrentVersion(snapshot.queue_version) || snapshot.paused === undefined) return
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
    if (busy || !queue.historyReady || !snapshot.retryable_count || !queue.isCurrentVersion(snapshot.queue_version)) return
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

  const selection: SelectionControls = {
    ready: queue.historyReady,
    pending: busy ? selectionCommand : undefined,
    error: !selectionCommand || !error ? undefined : errorStatus === 409 ? 'stale'
      : selectionCommand === 'confirm' ? 'unknown' : 'error',
    clearError: () => { if (selectionCommand) clearError() },
    submit(input, done) {
      if (busy || !queue.historyReady) return
      if (!queue.isCurrentVersion(input.queue_version)) return queue.refresh()
      const existing = new Set(history?.map(item => item.id))
      if (job) existing.add(job.id)
      if (input.confirmed_credits) queue.interruptPoll()
      setCommand(input.confirmed_credits ? 'confirm' : 'quote')
      void run(async signal => {
        try {
          return await sendJobSelection(api, draft.song_id, input, existing, signal)
        } catch (reason) {
          if (!signal.aborted) queue.refresh()
          throw reason
        }
      }, result => {
        done(result)
        if (result.preview) return
        queue.observeVersion(result.queue_version)
        if (result.action === 'retry') {
          const retries = Object.fromEntries(result.items.flatMap(item =>
            item.replacement_id ? [[item.job_id, item.replacement_id]] : []))
          const retried = Object.keys(retries).length
          const failures = result.items.filter(item => item.status === 'failed').length
          if (retried) setRetrySummary({
            queue_version: result.queue_version, retries, retried_count: retried, failed_count: failures,
            skipped_count: result.items.length - retried - failures,
          })
          queue.refresh()
        } else {
          const cancelled = new Set(result.items.filter(item => item.status === 'cancelled').map(item => item.job_id))
          const current = result.items.find(item => item.job_id === job?.id && item.status === 'cancelled')
          if (current) setSelectedRefund({ id: current.job_id, credits: current.credits })
          function apply<T extends Generation>(item: T) {
            if (!cancelled.has(item.id) || !isActive(item) || item.queue_version > result.queue_version) return item
            return { ...item, status: 'cancelled' as const, stage: undefined, error_code: null, queue_position: null,
              ...(item.progress_percent !== undefined && { progress_percent: 0 }),
              estimated_wait_seconds: null, queue_version: result.queue_version }
          }
          setJob(previous => previous && apply(previous))
          queue.refresh(apply)
        }
      })
    },
  }
  const { account, pauseSnapshot } = queue
  const paused = pauseSnapshot?.paused === true
  // Retries use a job snapshot, so only fresh previews depend on the live copy.
  const submitDisabled = busy || dirty || (!job && (profiles.awaitingDefault || profiles.selectedPendingDeletion))
  const submitting = busy && !command
  const retrying = submitting || (pending?.kind === 'retry' && pending.id === job?.id)
  const cancellingAll = busy && command === 'cancelAll'
  const confirmed = command === 'cancelAll' ? summary : command === 'retryAll' ? retrySummary : undefined
  const priorityCommand = single && 'queueVersion' in single
  const actionError = errorStatus === 402 ? copy.insufficient
    : single?.kind === 'cancel' && errorStatus === 409 ? copy.notQueued
    : priorityCommand && errorCode === 'generation_not_reorderable' ? copy.notQueued
    : priorityCommand && (errorStatus === 404 || errorStatus === 403) ? copy.priorityMissing
    : priorityCommand && errorStatus === 409 ? copy.priorityConflict
    : command ? copy.actionFailed : error
  return (
    <section className="draft-target generation">
      <h2 lang={lang}>{tasks.title}</h2>
      <h3 lang={lang}>{copy.preview}</h3>
      <ProviderStatusBadges api={api} lang={lang} />
      {fusionLabel && <p lang={lang} className="generation-fusion" aria-label={fusionLabel}>{fusionLabel}</p>}
      {notice.mode && (
        <div lang={lang}>
          <strong className="generation-mode">{notice.mode}</strong>
          <p>{copy.testTone}</p>
        </div>
      )}
      {(!job || job.mock) && (
        <ProfilePicker profiles={profiles} lang={languageTag} />
      )}
      {dirty && <p lang={lang}>{copy.saveEdits}</p>}
      {dirty && saveGenerate && <button type="button" className="primary-button" lang={lang}
        disabled={busy || profiles.awaitingDefault || profiles.selectedPendingDeletion}
        onClick={() => saveGenerate(profiles.selected)}>{tasks.saveGenerate}</button>}
      {unconfirmedSubmission && !job && <p role="alert" lang={lang}>{tasks.savedOnly}</p>}
      {job?.mock && <p lang={lang} className="generation-task-profile">
        {copy.taskProfile} · {profileName(job, lang)}
      </p>}
      {job?.mock && (isActive(job) || completed !== null) && (
        <progress lang={lang} aria-label={copy.progress}
          aria-valuetext={paused && job.status === 'queued' ? copy.pausedJob : stageLabel ?? generationHistoryStatus(job.status, lang)}
          max={job.progress_percent === undefined ? 3 : 100} value={job.progress_percent ?? previewProgress(job)} />
      )}
      <div role="status" lang={lang}>
        {submitting && copy.submitting}
        {fromHistory && job && <p lang={lang}>{copy.revision} {job.revision}</p>}
        {(job?.status === 'queued' || job?.status === 'failed') && notice.error && <p>{notice.error}</p>}
        {job?.mock && <RecoveryNotice event={job} lang={lang} />}
        {job?.status === 'queued' && <>
          <span lang={lang}>{paused ? copy.pausedJob : job.attempts ? copy.waitingRetry : copy.queued}</span>
          <QueueHint job={job} lang={lang} paused={paused} ready={positionReady(job, queue.queueVersion)}
            showLast={queue.failed && command === 'cancelAll' && !!summary} />
        </>}
        {job?.status === 'running' && <span lang={lang}>{copy.running}
          {stageLabel && ` · ${copy.attempt.replace('{number}', String(job.attempts))} · ${stageLabel}`}
        </span>}
        {job?.status === 'failed' && <span lang={lang}>{queue.replacement ? copy.awaitingRetry : copy.failureRefund}</span>}
        {job?.status === 'cancelled' && <span lang={lang}>
          {selectedRefund?.id === job.id
            ? `${copy.cancelled} · ${jobBatchCopy[lang].refunded} · ${selectedRefund.credits}`
            : summary?.queue_version === job.queue_version ? copy.cancelled : copy.refunded}
        </span>}
        {job?.status === 'succeeded' && (outputDeleted ? copy.deletedVersion : completed === null ? copy.missingVersion : copy.saved
          .replace('{version}', String(completed)).replace('{credits}', String(job.cost_credits)))}
      </div>
      {active && disconnected === active && <button type="button" lang={lang} className="secondary-button" onClick={() => {
        setDisconnected(undefined)
        setConnection(connection + 1)
      }}>{copy.reconnect}</button>}
      {(job?.status === 'queued' || (job?.mock && job.status === 'running')) &&
        <button type="button" lang={lang} className="secondary-button"
          disabled={busy} onClick={() => execute({ id: job.id, kind: 'cancel' })}>
          {pending?.id === job.id && pending.kind === 'cancel' ? copy.cancelling
            : job.status === 'running' ? copy.cancelPreview : copy.cancel}
        </button>}
      {!queue.replacement && (!job || job.status === 'failed' || job.status === 'cancelled') && (
        <div className="generation-submit" lang={lang}>
          <button type="button" className="primary-button" disabled={submitDisabled} onClick={() => submit()}>
            {!job ? copy.generate : retrying ? copy.retrying : job.status === 'failed' ? copy.retryGeneration : copy.resubmit}
          </button>
          {!job && <button type="button" className="secondary-button" disabled={submitDisabled} onClick={() => submit(true)}>
            {copy.simulateFailure}
          </button>}
          {!job && <RecoveryControls lang={lang} disabled={submitDisabled} submit={submit} />}
        </div>
      )}
      {error && !batch && single?.kind !== 'attachment' && <p role="alert" className="form-error">{actionError}</p>}
      <GenerationTasks draftId={draft.id} lang={lang} history={history} current={outputDeleted ? undefined : job}
        deletedVersions={deletedVersions} busy={busy} pending={pending?.kind === 'attachment' ? pending.id : undefined}
        error={error && single?.kind === 'attachment' ? errorStatus === 409 ? tasks.conflict : tasks.unconfirmed : undefined}
        refresh={() => { clearError(); queue.refresh() }} change={changeAttachment}
        cancel={item => execute({ id: item.id, kind: 'cancel' })}
        retry={item => execute({ id: item.id, kind: 'retry', revision: item.revision })} />
      {!outputDeleted && job?.audio_url && <AudioPreview key={job.audio_url} api={api} path={job.audio_url} lang={lang} />}
      <section className="generation-history-shell" lang={lang}>
        <div className="generation-history-toolbar">
          <label>{copy.language}
            <select value={languageTag} onChange={event => setSelected(generationLanguage(event.target.value))}>
              {generationHistoryLanguages.map(value => (
                <option key={value} value={value}>{generationHistoryCopy[value].name}</option>
              ))}
            </select>
          </label>
        </div>
        {pauseSnapshot && <QueueOverview account={pauseSnapshot} lang={lang}
          lastConfirmed={queue.accountStale || account === null} due={queue.resumeDue} onDeadline={queue.onDeadline} />}
        {account?.items && account.items.length > 0 &&
          <QueuePriority account={account} lang={lang} busy={busy} pending={pending} execute={execute} />}
        <div className="generation-account-queue" aria-busy={changingPause}>
          {pauseSnapshot?.paused !== undefined && <PauseControls key={pauseSnapshot.resume_at ?? String(paused)}
            account={pauseSnapshot} lang={lang} now={queue.now} busy={busy || queue.accountStale} changing={changingPause}
            change={input => changePause(pauseSnapshot, input)} />}
          {command === 'pause' && error && <p role="alert" className="form-error">
            {errorCode === 'generation_queue_conflict' ? copy.priorityConflict
              : errorStatus === 400 ? copy.invalidResume : copy.pauseFailed}
          </p>}
        </div>
        <div className="generation-account-queue" aria-busy={cancellingAll}>
          {cancellingAll && <button type="button" className="secondary-button" disabled>{copy.cancellingAll}</button>}
          {!cancellingAll && account && account.queued_count > 0 &&
            <button type="button" className="secondary-button" disabled={busy}
              onClick={() => cancelAll(account)}>{copy.cancelAll}</button>}
          {!cancellingAll && (account === null || account?.queued_count === 0) && <>
            {account === null && <p role="alert">{copy.queueFailed}</p>}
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
        {history && <HistoryItems api={api} history={history} selection={selection}
          current={outputDeleted ? undefined : job} lang={lang} receipt={retrySummary}
          queueVersion={queue.queueVersion} paused={paused} busy={busy} pending={pending} execute={execute} />}
      </section>
    </section>
  )
}

function ProviderStatusBadges({ api, lang }: { api: RequestApi, lang: GenerationHistoryLanguage }) {
  const copy = providerStatusCopy[lang]
  const [{ snapshot, checkedAt, degraded }, setStatus] = useState<{
    snapshot?: ProviderStatusResponse, checkedAt?: Date, degraded: boolean
  }>({ degraded: false })
  const [checking, setChecking] = useState(true)
  const pending = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    // Two clicks can arrive before React commits the disabled button.
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setChecking(true)
    const { signal } = controller
    function receive(value: unknown) {
      if (signal.aborted) return
      pending.current = null
      setChecking(false)
      const receivedAt = new Date()
      setStatus(current => {
        const next = acceptProviderStatus(current.snapshot, value)
        if (!next) return { ...current, degraded: true }
        if (next !== value) return current
        return { snapshot: next, checkedAt: receivedAt, degraded: false }
      })
    }
    api<unknown>(providerStatusPath, { signal }).then(receive, () => receive(null))
  }, [api])
  useEffect(() => {
    refresh()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [refresh])

  const { providers } = snapshot ?? localProviderStatus
  return (
    <section className="provider-status" aria-label={copy.heading} lang={lang}>
      <div className="provider-status-header">
        <h3>{copy.heading}</h3>
        <button type="button" className="secondary-button" disabled={checking} onClick={refresh}>
          {copy.refresh}
        </button>
      </div>
      <div className="provider-status-list">
        {providers.map(item => (
          <span key={item.id} className={`provider-status-badge provider-status-${item.status}`}>
            {copy.provider[item.id]} · {copy[item.status]}{!item.enabled && ` · ${copy.disabled}`}
          </span>
        ))}
      </div>
      <p role="status">
        {checking && <span>{copy.checking} </span>}
        {checkedAt && <>{copy.lastChecked} <time dateTime={checkedAt.toISOString()}>
          {checkedAt.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'medium' })}
        </time></>}
        {!checkedAt && !checking && copy.noCheck}
      </p>
      {degraded && !checking && <p role="alert">{snapshot ? copy.stale : copy.degraded}</p>}
    </section>
  )
}

function QueueOverview({ account, lang, lastConfirmed, due, onDeadline }: {
  account: GenerationQueue, lang: GenerationHistoryLanguage, lastConfirmed: boolean,
  due?: number, onDeadline: (due: number) => void,
}) {
  const copy = generationHistoryCopy[lang]
  const { paused, queued_count: count, resume_at: resumeAt } = account
  const total = paused === undefined ? copy.queueScope : copy.queueCount
  return (
    <section className="generation-queue-overview" aria-label={copy.queueOverview}>
      {account.items?.length === 0 && <strong>{copy.queuePriority}</strong>}
      <p role="status">
        {lastConfirmed && <span>{copy.lastConfirmed} · </span>}
        <strong>{count ? total.replace('{count}', String(count)) : copy.queueEmpty}</strong>
        {paused !== undefined && <> · {paused ? copy.queuePaused : copy.queueActive}</>}
      </p>
      {paused && resumeAt && <p>
        {copy.resumeAt} <time dateTime={resumeAt}>
          {new Date(resumeAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'long' })}
        </time>
        <strong role="timer">{due === undefined ? copy.resumeDue
          : <ResumeCountdown key={due} due={due} lang={lang} onDeadline={onDeadline} />}</strong>
      </p>}
    </section>
  )
}

function QueuePriority({ account, lang, busy, pending, execute }: {
  account: GenerationQueue, lang: GenerationHistoryLanguage, busy: boolean, pending?: Command,
  execute: (action: QueueCommand) => void,
}) {
  const copy = generationHistoryCopy[lang]
  const items = account.items ?? []
  return (
    <section className="queue-priority" aria-label={copy.queuePriority}>
      <h3>{copy.queuePriority}</h3>
      <p>{copy.priorityHint}</p>
      <ol>
          {items.map((item, index) => {
            const title = `${item.song_title} · ${copy.revision} ${item.revision}`
            return <li key={item.id}>
              <div>
                <strong>{title}</strong>
                <p>{queueHint({ ...item, status: 'queued' }, lang, account.paused)}</p>
              </div>
              <div className="generation-priority-actions">
                {(['raise', 'lower'] as const).map(kind => {
                  const working = pending?.id === item.id && pending.kind === kind
                  const label = working ? copy.moving : kind === 'raise' ? copy.raisePriority : copy.lowerPriority
                  return <button type="button" key={kind} className="secondary-button"
                    aria-label={`${label} · ${title} · #${item.queue_position}`}
                    disabled={busy || (kind === 'raise' ? index === 0 : index === items.length - 1)}
                    onClick={() => execute({ id: item.id, kind, queueVersion: account.queue_version })}>
                    {label}
                  </button>
                })}
              </div>
            </li>
          })}
      </ol>
    </section>
  )
}

function ResumeCountdown({ due, lang, onDeadline }: {
  due: number, lang: GenerationHistoryLanguage, onDeadline: (due: number) => void,
}) {
  const [left, setLeft] = useState(() => due - performance.now())
  const expire = useEffectEvent(onDeadline)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    function tick() {
      if (stopped) return
      const ms = due - performance.now()
      setLeft(ms)
      if (ms <= 0) return expire(due)
      // Recompute after late callbacks. During the final minute the next
      // label change is the deadline itself, even for a sub-second pause.
      const delay = ms < 60_000 ? ms : Math.min(ms - 59_999, ms % 1000 || 1000)
      timer = setTimeout(tick, Math.ceil(delay))
    }
    // Rendering itself can finish after a short deadline has passed.
    tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [due])
  return resumeCountdown(left, lang)
}

function PauseControls({ account, lang, now, busy, changing, change }: {
  account: GenerationQueue, lang: GenerationHistoryLanguage, busy: boolean, changing: boolean,
  now: () => number,
  change: (input: QueuePause) => void,
}) {
  const copy = generationHistoryCopy[lang]
  const { paused, resume_at: deadline } = account
  const [choice, setChoice] = useState(deadline ? 'scheduled' : 'manual')
  const [localTime, setLocalTime] = useState('')
  const [invalid, setInvalid] = useState(false)

  function pause() {
    if (choice === 'manual') return change({ paused: true })
    const resume_at = choice === 'hour' ? new Date(now() + 3_600_000).toISOString() : localResumeTime(localTime, now())
    if (!resume_at) return setInvalid(true)
    change({ paused: true, resume_at })
  }

  return <>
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

const historyFilters = ['all', ...generationStatuses] as const
const historyDates = ['allDates', 'today', 'last7Days', 'last30Days', 'older'] as const
const historyOrders = ['newestFirst', 'oldestFirst', 'titleAZ'] as const

function historyDateBounds() {
  const now = new Date()
  // Count calendar days including today. A local day can be shorter or longer than 24 hours.
  const midnight = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime()
  return { tomorrow: midnight(1), today: midnight(0), last7Days: midnight(-6), last30Days: midnight(-29) }
}

function useHistoryDateBounds() {
  const [bounds, setBounds] = useState(historyDateBounds)
  useEffect(() => {
    // An idle history can stay open past midnight without a queue poll.
    const refresh = () => setBounds(historyDateBounds())
    const timer = setTimeout(refresh, bounds.tomorrow - new Date().getTime())
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [bounds])
  return bounds
}

function historySearchText(text: string) {
  // Lowercase ẞ to ß first, then uppercase both forms to SS and both σ and ς to Σ.
  return text.toLowerCase().toUpperCase()
}

function historyDirection(value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function historyTitle({ title, direction }: GenerationHistory['params']) {
  const direct = typeof title === 'string' ? title.trim() : ''
  if (direct) return direct
  const nested = historyDirection(direction)?.title
  return typeof nested === 'string' ? nested.trim() : ''
}

function compareHistoryTime(a: string, b: string) {
  const milliseconds = Date.parse(a) - Date.parse(b)
  if (milliseconds || a === b) return milliseconds
  // Date.parse accounts for UTC offsets but drops the server's sub-millisecond precision.
  const fraction = (time: string) => Number(time.match(/\.\d+/)?.[0] ?? 0)
  return fraction(a) - fraction(b)
}

// The preview prompt contains the musical direction. History omits lyrics.
// Search individual text fields so metadata and JSON keys cannot match.
function historyMatch({ title, prompt, direction }: GenerationHistory['params'], keyword: string) {
  const matches = (value: unknown): value is string => typeof value === 'string' && historySearchText(value).includes(keyword)
  const direct = [title, prompt].find(matches)
  const music = historyDirection(direction)
  if (direct || !music) return direct
  return [music.title, music.prompt, music.genre, music.mood, music.vocals, music.perspective].find(matches)
    ?? (Array.isArray(music.instruments) ? music.instruments.find(matches) : undefined)
}

type HistoryRow = { item: GenerationHistory, match?: string, title: string, provider?: string, model?: string }

function historySource({ params, mock, mock_reason }: GenerationHistory) {
  const text = (value: unknown) => typeof value === 'string' && value.trim() || undefined
  const provider = mock && mock_reason === 'missing_key' ? 'mock' : text(params.provider)
  return {
    provider: provider ?? (mock ? 'mock' : undefined),
    model: text(params.route_model) ?? text(params.model),
  }
}

function HistorySelect({ label, all, choices, value, onChange, resultsId }: {
  label: string, all: string, choices: (string | undefined)[], value: string,
  onChange: (value: string) => void, resultsId: string
}) {
  const counts = new Map<string, number>()
  // Keep an active choice available at zero, even when a refresh removes its last row.
  if (value) counts.set(value, 0)
  for (const choice of choices) {
    if (choice) counts.set(choice, (counts.get(choice) ?? 0) + 1)
  }
  return (
    <label>{label}
      <select value={value} disabled={!counts.size} aria-describedby={resultsId}
        onChange={event => onChange(event.currentTarget.value)}>
        <option value="">{all} ({choices.length})</option>
        {[...counts.keys()].sort().map(key => (
          <option key={key} value={key}>{key} ({counts.get(key)})</option>
        ))}
      </select>
    </label>
  )
}

function historyExportRow({ item: { status, created_at }, title, provider, model }: HistoryRow) {
  // Never export whole snapshots. Prompts and other parameters stay on the page.
  return { title, status, provider, model, created_at }
}

type HistoryExportRow = ReturnType<typeof historyExportRow>
const historyColumns = ['title', 'status', 'provider', 'model', 'created_at'] as const

function historyJSON(rows: HistoryExportRow[], indent = 2) {
  return JSON.stringify(rows, null, indent)
}

const markdownPunctuation = new Set(['\\', '`', '*', '_', '[', ']', '{', '}', '(', ')', '#', '!', '|', '>', '~'])

function historyMarkdownText(value: string) {
  return Array.from(value, character => markdownPunctuation.has(character) ? '\\' + character : character).join('')
    .replace(/\r\n?|\n/gu, () => '\\n')
}

function historyMarkdown(rows: HistoryExportRow[]) {
  return rows.map(row => {
    return historyColumns.filter(name => row[name] !== undefined).map((name, index) => {
      const value = row[name]
      const rendered = value ? ` ${historyMarkdownText(value)}` : ''
      return `${index ? '  -' : '-'} ${name}:${rendered}`
    }).join('\n')
  }).join('\n\n')
}

function historySingleLine(value: string) {
  return value.replace(/\r\n|[\t\r\n]/gu, ' ')
}

function historyPlainText(rows: HistoryExportRow[]) {
  return rows.map(row => historyColumns.map(name => {
    const text = historySingleLine(row[name] || '—').replace(/[\v\f\u0085\u2028\u2029]/gu, ' ')
    return `${name}: ${text}`
  }).join(' · ')).join('\n')
}

function guardHistoryFormula(value: string) {
  // CSV quotes alone do not prevent spreadsheets from interpreting formulas.
  return /^[=+@-]/u.test(value) ? "'" + value : value
}

function historyMarkdownTableCell(value: string) {
  const text = guardHistoryFormula(historySingleLine(value))
  // Keep inline markup literal. A raw </td><td> can split a cell just like an unescaped pipe.
  return text.replace(/[\\|<>&`*_[\]~]/gu, '\\$&')
}

function historyMarkdownTable(rows: HistoryExportRow[]) {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`
  const lines = rows.map(row => line(historyColumns.map(name => historyMarkdownTableCell(row[name] ?? ''))))
  return [line(historyColumns), line(historyColumns.map(() => '---')), ...lines].join('\n')
}

function historyHTMLTableCell(value: string) {
  return guardHistoryFormula(historySingleLine(value))
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function historyHTMLTable(rows: HistoryExportRow[]) {
  const header = historyColumns.map(name => `<th>${name}</th>`).join('')
  const lines = rows.map(row => {
    const cells = historyColumns.map(name => `<td>${historyHTMLTableCell(row[name] ?? '')}</td>`)
    return `<tr>${cells.join('')}</tr>`
  })
  return ['<table>', `<thead><tr>${header}</tr></thead>`, '<tbody>', ...lines, '</tbody>', '</table>'].join('\n')
}

function historyTSV(rows: HistoryExportRow[]) {
  const lines = rows.map(row => historyColumns.map(name => historySingleLine(row[name] ?? '')).join('\t'))
  return [historyColumns.join('\t'), ...lines].join('\n')
}

function historyCSVCell(value: string) {
  const text = guardHistoryFormula(value)
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function historyCSVLines(rows: HistoryExportRow[]) {
  const lines = rows.map(row => historyColumns.map(name => historyCSVCell(row[name] ?? '')).join(','))
  return lines
}

function historyCSV(rows: HistoryExportRow[]) {
  return [historyColumns.join(','), ...historyCSVLines(rows)].join('\r\n')
}

function historyCSVRows(rows: HistoryExportRow[]) {
  return historyCSVLines(rows).join('\r\n')
}

const historyCopyFormats = [
  { serialize: historyJSON, label: 'copyJSON', copying: 'copyingJSON', success: 'jsonCopied', failure: 'copyJSONFailed' },
  {
    serialize: (rows: HistoryExportRow[]) => historyJSON(rows, 0),
    label: 'copyCompactJSON', copying: 'copyingCompactJSON', success: 'compactJSONCopied',
    failure: 'copyCompactJSONFailed', empty: 'copyEmpty', noMatches: 'copyNoMatches',
  },
  {
    serialize: historyPlainText, label: 'copyPlainText', copying: 'copyingPlainText',
    success: 'plainTextCopied', failure: 'copyPlainTextFailed', empty: 'copyEmpty', noMatches: 'copyNoMatches',
  },
  { serialize: historyMarkdown, label: 'copyMarkdown', copying: 'copyingMarkdown', success: 'markdownCopied', failure: 'copyMarkdownFailed' },
  {
    serialize: historyMarkdownTable, label: 'copyMarkdownTable', copying: 'copyingMarkdownTable',
    success: 'markdownTableCopied', failure: 'copyMarkdownTableFailed', empty: 'copyEmpty', noMatches: 'copyNoMatches',
  },
  {
    serialize: historyHTMLTable, label: 'copyHTMLTable', copying: 'copyingHTMLTable',
    success: 'htmlTableCopied', failure: 'copyHTMLTableFailed', empty: 'copyEmpty', noMatches: 'copyNoMatches',
  },
  { serialize: historyTSV, label: 'copyTSV', copying: 'copyingTSV', success: 'tsvCopied', failure: 'copyTSVFailed' },
  { serialize: historyCSV, label: 'copyCSV', copying: 'copyingCSV', success: 'csvCopied', failure: 'copyCSVFailed' },
  {
    serialize: historyCSVRows, label: 'copyCSVRows', copying: 'copyingCSVRows', success: 'csvRowsCopied', failure: 'copyCSVRowsFailed',
    empty: 'copyEmpty', noMatches: 'copyNoMatches',
  },
] as const

type HistoryExportProps = {
  rows: HistoryExportRow[], hasHistory: boolean, lang: GenerationHistoryLanguage, resultsId: string
}

function CopyHistory({ rows, hasHistory, lang, resultsId, format }: HistoryExportProps & {
  format: typeof historyCopyFormats[number]
}) {
  const copy = generationHistoryCopy[lang]
  const emptyFeedback = 'empty' in format ? copy[hasHistory ? format.noMatches : format.empty] : copy.nothingToCopy
  const { run, busy, clearError, error } = useAction()
  const [copied, setCopied] = useState<number>()

  function copyVisible() {
    if (!rows.length) {
      clearError()
      return setCopied(0)
    }
    void run(() => navigator.clipboard.writeText(format.serialize(rows)), () => setCopied(rows.length))
  }

  return (
    <div className="history-copy">
      <button type="button" className="secondary-button" aria-describedby={resultsId}
        disabled={busy} onClick={copyVisible}>{copy[format.label]}</button>
      {error ? <span role="alert" className="form-error">{copy[format.failure]}</span>
        : <span role="status">{busy ? copy[format.copying] : copied === 0 ? emptyFeedback
          : copied && `${copy[format.success]} · ${copied}`}</span>}
    </div>
  )
}

const historyDownloadFormats = [
  {
    serialize: historyJSON, filename: 'quya-generation-history.json', type: 'application/json;charset=utf-8',
    label: 'downloadJSON', success: 'jsonDownloadStarted', failure: 'downloadJSONFailed',
  },
  {
    serialize: (rows: HistoryExportRow[]) => historyJSON(rows, 0), filename: 'quya-generation-history-compact.json',
    type: 'application/json;charset=utf-8', label: 'downloadCompactJSON', success: 'compactJSONDownloadStarted',
    failure: 'downloadCompactJSONFailed',
  },
  {
    serialize: historyPlainText, filename: 'quya-generation-history.txt', type: 'text/plain;charset=utf-8',
    label: 'downloadPlainText', success: 'plainTextDownloadStarted', failure: 'downloadPlainTextFailed',
  },
  {
    serialize: historyMarkdown, filename: 'quya-generation-history-list.md', type: 'text/markdown;charset=utf-8',
    label: 'downloadMarkdown', success: 'markdownDownloadStarted', failure: 'markdownDownloadFailed',
  },
  {
    // Only the CSV file needs a BOM for Excel to recognize UTF-8.
    serialize: (rows: HistoryExportRow[]) => '\uFEFF' + historyCSV(rows),
    filename: 'quya-generation-history.csv', type: 'text/csv;charset=utf-8',
    label: 'downloadCSV', success: 'csvDownloadStarted', failure: 'downloadCSVFailed',
  },
  {
    serialize: historyTSV, filename: 'quya-generation-history.tsv', type: 'text/tab-separated-values;charset=utf-8',
    label: 'downloadTSV', success: 'tsvDownloadStarted', failure: 'downloadTSVFailed',
  },
  {
    serialize: historyMarkdownTable, filename: 'quya-generation-history.md', type: 'text/markdown;charset=utf-8',
    label: 'downloadMarkdownTable', success: 'markdownTableDownloadStarted', failure: 'markdownTableDownloadFailed',
  },
  {
    serialize: historyHTMLTable, filename: 'quya-generation-history.html', type: 'text/html;charset=utf-8',
    label: 'downloadHTMLTable', success: 'htmlTableDownloadStarted', failure: 'downloadHTMLTableFailed',
  },
] as const

function DownloadHistory({ rows, hasHistory, lang, resultsId, format }: HistoryExportProps & {
  format: typeof historyDownloadFormats[number]
}) {
  const copy = generationHistoryCopy[lang]
  const [result, setResult] = useState<typeof format.success | typeof format.failure | 'downloadEmpty' | 'downloadNoMatches'>()

  function downloadVisible() {
    if (!rows.length) return setResult(hasHistory ? 'downloadNoMatches' : 'downloadEmpty')
    try {
      const file = new Blob([format.serialize(rows)], { type: format.type })
      downloadBlob(format.filename, file)
      setResult(format.success)
    } catch {
      setResult(format.failure)
    }
  }

  return (
    <div className="history-copy">
      <button type="button" className="secondary-button" aria-describedby={resultsId}
        onClick={downloadVisible}>{copy[format.label]}</button>
      {result === format.failure ? <span role="alert" className="form-error">{copy[result]}</span>
        : <span role="status">{result && copy[result]}{result === format.success && ` · ${rows.length}`}</span>}
    </div>
  )
}

function HistoryItems({ api, history, current, lang, receipt, queueVersion, paused, busy, pending, execute, selection }: {
  api: RequestApi, selection: SelectionControls
  history: GenerationHistory[], current?: Generation, lang: GenerationHistoryLanguage, receipt?: QueueRetry,
  queueVersion: number, paused: boolean, busy: boolean, pending?: Command, execute: (action: QueueCommand) => void
}) {
  const copy = generationHistoryCopy[lang]
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<typeof historyFilters[number]>('all')
  const [date, setDate] = useState<typeof historyDates[number]>('allDates')
  const bounds = useHistoryDateBounds()
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [order, setOrder] = useState<typeof historyOrders[number]>('newestFirst')
  const search = useRef<HTMLInputElement>(null)
  const resultsId = useId()
  const keyword = historySearchText(query.trim())
  const counts = { all: 0, queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 }
  const dateCounts = { allDates: 0, today: 0, last7Days: 0, last30Days: 0, older: 0 }
  const providers: (string | undefined)[] = []
  const models: (string | undefined)[] = []
  const visible: HistoryRow[] = []
  // Live progress can be ahead of the song snapshot. Count and select the same status we display.
  const rows = history.map(row => current?.id === row.id
    ? { ...row, ...current, params: row.params, created_at: row.created_at } : row)
  for (const item of rows) {
    const match = keyword ? historyMatch(item.params, keyword) : undefined
    if (keyword && !match) continue
    const source = historySource(item)
    const matchesStatus = filter === 'all' || filter === item.status
    const matchesProvider = !provider || provider === source.provider
    const matchesModel = !model || model === source.model
    const created = Date.parse(item.created_at)
    const matchesDate = {
      allDates: true,
      today: created >= bounds.today && created < bounds.tomorrow,
      last7Days: created >= bounds.last7Days && created < bounds.tomorrow,
      last30Days: created >= bounds.last30Days && created < bounds.tomorrow,
      older: created < bounds.last30Days,
    }
    // Each control counts rows matching the other controls, so alternatives stay selectable.
    if (matchesStatus && matchesProvider && matchesModel) {
      for (const key of historyDates) if (matchesDate[key]) dateCounts[key]++
    }
    if (!matchesDate[date]) continue
    if (matchesStatus && matchesModel) providers.push(source.provider)
    if (matchesStatus && matchesProvider) models.push(source.model)
    if (!matchesProvider || !matchesModel) continue
    counts.all++
    counts[item.status]++
    if (matchesStatus) visible.push({ item, match, title: historyTitle(item.params), ...source })
  }
  const jobs = useJobSelection(selection, rows, visible.some(({ item }) => !!selectionAction(item.status)),
    lang, queueVersion, busy)
  // The API already returns newest first. Sort only this render's rows, keeping ties in API order.
  if (order === 'oldestFirst') {
    visible.sort((a, b) => compareHistoryTime(a.item.created_at, b.item.created_at))
  } else if (order === 'titleAZ') {
    const titles = new Intl.Collator(lang, { sensitivity: 'accent', numeric: true })
    visible.sort((a, b) => a.title && b.title
      ? titles.compare(a.title, b.title)
      : Number(!a.title) - Number(!b.title))
  }
  const emptyMessage = !history.length ? copy.empty : date !== 'allDates' ? copy.noDateMatches
    : provider || model ? copy.noFilterMatches
    : !keyword ? copy.noMatches : counts.all ? copy.noMatchesInStatus : copy.noHistoryMatches
  // Drop pending feedback when the visible export changes, but keep it through
  // polls that return the same rows and export fields.
  const exportRows = visible.map(historyExportRow)
  const exportProps = { rows: exportRows, hasHistory: history.length > 0, lang, resultsId }
  const exportKey = JSON.stringify([query, filter, date, provider, model, order, !history.length, exportRows])
  return (
    <section className="generation-history" aria-label={copy.title}>
      <h3>{copy.title}</h3>
      <div className="history-search" role="search" aria-label={copy.searchHistory}>
        <label>{copy.searchHistory}
          <input type="search" ref={search} value={query} autoComplete="off" aria-describedby={resultsId}
            onChange={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
            }} />
        </label>
        <button type="button" className="secondary-button" disabled={!query}
          onClick={() => {
            setQuery('')
            search.current?.focus()
          }}>{copy.clearHistorySearch}</button>
      </div>
      <fieldset className="generation-history-filters">
        <legend>{copy.filterStatus}</legend>
        <div>
          {historyFilters.map(status => (
            <button key={status} type="button" className="secondary-button"
              aria-pressed={filter === status} aria-describedby={resultsId} onClick={() => setFilter(status)}>
              {status === 'all' ? copy.allStatuses : generationHistoryStatus(status, lang)} ({counts[status]})
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="generation-history-filters">
        <legend>{copy.filterDate}</legend>
        <div>
          {historyDates.map(key => (
            <button key={key} type="button" className="secondary-button"
              aria-pressed={date === key} aria-describedby={resultsId} onClick={() => setDate(key)}>
              {copy[key]} ({dateCounts[key]})
            </button>
          ))}
        </div>
      </fieldset>
      <div className="history-sources">
        <HistorySelect label={copy.filterProvider} all={copy.allProviders} choices={providers}
          value={provider} onChange={setProvider} resultsId={resultsId} />
        <HistorySelect label={copy.filterModel} all={copy.allModels} choices={models}
          value={model} onChange={setModel} resultsId={resultsId} />
        <button type="button" className="secondary-button" aria-describedby={resultsId}
          disabled={!query && filter === 'all' && date === 'allDates' && !provider && !model}
          onClick={() => {
            setQuery('')
            setFilter('all')
            setDate('allDates')
            setProvider('')
            setModel('')
            search.current?.focus()
          }}>{copy.clearHistoryFilters}</button>
      </div>
      <fieldset className="generation-history-sort">
        <legend>{copy.sortHistory}</legend>
        <div>
          {historyOrders.map(key => (
            <button key={key} type="button" className="secondary-button"
              aria-pressed={order === key} aria-describedby={resultsId} onClick={() => setOrder(key)}>
              {copy[key]}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="history-summary">
        <p id={resultsId} className="history-results" role="status">
          {copy.matchingJobs} · {visible.length} / {history.length}
          {!visible.length && ' · ' + emptyMessage}
        </p>
        {historyCopyFormats.map(format => (
          <CopyHistory key={exportKey + format.label} {...exportProps} format={format} />
        ))}
        {historyDownloadFormats.map(format => (
          <DownloadHistory key={exportKey + format.label} {...exportProps} format={format} />
        ))}
      </div>
      {jobs.panel}
      {visible.map(({ item, match }) => {
        const ready = positionReady(item, queueVersion)
        const kind = item.status === 'queued' || item.status === 'running' ? 'cancel'
          : item.status === 'failed' ? 'retry' : 'replay'
        const working = pending?.id === item.id && pending.kind === kind
        const awaitingHistory = !!receipt && Object.hasOwn(receipt.retries, item.id) &&
          !history.some(row => row.id === receipt.retries[item.id])
        const label = kind === 'cancel' ? (working ? copy.cancelling
          : item.status === 'running' ? copy.cancelRunning : copy.cancel)
          : kind === 'retry' ? (working ? copy.retrying : copy.retryGeneration)
          : working ? copy.replaying : copy.replay
        return (
          <article className="generation-history-item" key={item.id}>
            <div className="generation-history-head">
              <strong>{copy.revision} {item.revision}</strong>
              <span>{paused && item.status === 'queued' ? copy.pausedJob : generationHistoryStatus(item.status, lang)}</span>
            </div>
            {jobs.toggle(item, awaitingHistory)}
            {match && <p>{match}</p>}
            <QueueHint job={item} lang={lang} paused={paused} ready={ready} />
            {item.mock && <RecoveryNotice event={item} lang={lang} showReason />}
            <p>{copy[item.mock ? 'simulation' : 'unavailable']}
              {item.mock && ` · ${profileName(item, lang)}`} · {new Date(item.created_at).toLocaleString(lang)}
            </p>
            <details>
              <summary>{copy.parameters}</summary>
              <pre>{JSON.stringify(item.params, null, 2)}</pre>
            </details>
            {item.mock && !isActive(item) && (
              <PreviewEvents key={`${item.id}:${item.status}:${item.attempts}`} api={api} job={item} lang={lang} />
            )}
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
            <button type="button" className="secondary-button" disabled={busy || awaitingHistory}
              aria-label={`${label} · ${copy.revision} ${item.revision}`}
              onClick={() => execute(kind === 'cancel' ? { id: item.id, kind }
                : { id: item.id, revision: item.revision, kind })}>{label}</button>
          </article>
        )
      })}
    </section>
  )
}
