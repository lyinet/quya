import { useContext, useEffect, useEffectEvent, useState } from 'react'
import { AudioPreview } from './AudioPreview'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import type { Draft } from './drafts'
import {
  applyProgress, cancelGenerationPath, followGeneration, fusionGenerationLabel, generationHistoryCopy,
  generationHistoryLanguages, generationHistoryStatus, generationPayload, isActive, isGenerationHistory,
  previewNotice, queueHint, reorderGenerationPath, replayGenerationPath,
} from './generations'
import type { Generation, GenerationHistory, GenerationHistoryLanguage } from './generations'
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
  onProgress: (item: Generation) => void, onVersion: Props['onVersion']) {
  const [history, setHistory] = useState<GenerationHistory[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const load = useEffectEvent((signal: AbortSignal) =>
    api<GenerationHistory[]>(`/api/songs/${songId}/generations`, { signal }))
  const receive = useEffectEvent((items: GenerationHistory[]) => {
    setFailed(false)
    setHistory(items)
    const current = items.find(item => item.id === job?.id)
    if (current && isActive(job)) onProgress(current)
    const finished = items.find(item => item.id !== job?.id && item.status === 'succeeded' &&
      history?.some(previous => previous.id === item.id && isActive(previous)))
    if (finished?.version_number) onVersion(finished.version_number)
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const items = await load(signal)
        if (signal.aborted) return
        if (!isGenerationHistory(items)) throw new TypeError('Invalid generation history')
        receive(items)
        if (items.some(isActive)) timer = setTimeout(poll, 2000)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [songId, job?.id, job?.status, attempt])

  function refresh(updated?: Generation) {
    if (updated) {
      setHistory(items => items?.map(item => item.id === updated.id
        ? { ...item, ...applyProgress(item, updated) } : item))
    }
    setFailed(false)
    setAttempt(n => n + 1)
  }
  return { history, failed, refresh }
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
  const [command, setCommand] = useState<Command>()
  const { busy, error, errorStatus, errorCode, run } = useAction()
  const pending = busy ? command : undefined
  const active = job && isActive(job) ? job.id : null
  const queue = useSongQueue(api, draft.song_id, job, item => {
    setJob(prev => prev && applyProgress(prev, item))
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
        queue.refresh(next)
      } else {
        setFromHistory(true)
        setJob(next)
        queue.refresh()
      }
    })
  }

  const priorityCommand = command && 'queueVersion' in command
  const actionError = errorStatus === 402 ? copy.insufficient
    : command?.kind === 'cancel' && errorStatus === 409 ? copy.notQueued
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
        {busy && !command && t('Submitting…', '正在提交…')}
        {fromHistory && job && <p lang={lang}>{copy.revision} {job.revision}</p>}
        {(job?.status === 'queued' || job?.status === 'failed') && notice.error && <p>{notice.error}</p>}
        {job?.status === 'queued' && <>
          <span lang={lang}>{job.attempts ? copy.waitingRetry : copy.queued}</span>
          <QueueHint job={job} lang={lang} />
        </>}
        {job?.status === 'running' && <span lang={lang}>{copy.running}</span>}
        {job?.status === 'failed' && <span lang={lang}>{copy.failureRefund}</span>}
        {job?.status === 'cancelled' && <span lang={lang}>{copy.refunded}</span>}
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
      {(!job || job.status === 'failed' || job.status === 'cancelled') && (
        <button type="button" className="primary-button" lang={job ? lang : locale} disabled={busy || dirty} onClick={submit}>
          {!job ? t('Generate preview', '生成试听')
            : busy && (!pending || pending.id === job.id && pending.kind === 'retry') ? copy.retrying
            : job.status === 'failed' ? copy.retryGeneration : copy.resubmit}
        </button>
      )}
      {error && <p role="alert" className="form-error">{actionError}</p>}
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
        {queue.failed && <div className="workspace-state">
          <p role="alert">{copy.failed}</p>
          <button type="button" className="secondary-button" onClick={() => queue.refresh()}>{copy.retry}</button>
        </div>}
        {!queue.failed && !queue.history && <p role="status">{copy.loading}</p>}
        {queue.history && <HistoryItems history={queue.history} current={job} lang={lang}
          busy={busy} pending={pending} execute={execute} />}
      </section>
    </section>
  )
}

function QueueHint({ job, lang }: { job: Generation, lang: GenerationHistoryLanguage }) {
  const hint = queueHint(job, lang)
  return hint ? <p className="generation-queue-hint" lang={lang}>{hint}</p> : null
}

function HistoryItems({ history, current, lang, busy, pending, execute }: {
  history: GenerationHistory[], current?: Generation, lang: GenerationHistoryLanguage,
  busy: boolean, pending?: Command, execute: (action: Command) => void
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
        const label = kind === 'cancel' ? (working ? copy.cancelling : copy.cancel)
          : kind === 'retry' ? (working ? copy.retrying : copy.retryGeneration)
          : working ? copy.replaying : copy.replay
        return (
          <article className="generation-history-item" key={item.id}>
            <div className="generation-history-head">
              <strong>{copy.revision} {item.revision}</strong>
              <span>{generationHistoryStatus(item.status, lang)}</span>
            </div>
            <QueueHint job={item} lang={lang} />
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
              <button type="button" className="secondary-button" disabled={busy}
                aria-label={`${label} · ${copy.revision} ${item.revision}`}
                onClick={() => execute({ id: item.id, kind })}>{label}</button>
            )}
          </article>
        )
      })}
    </section>
  )
}
