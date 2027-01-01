import { useContext, useEffect, useEffectEvent, useState } from 'react'
import { AudioPreview } from './AudioPreview'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import type { Draft } from './drafts'
import { followGeneration, fusionGenerationLabel, generationHistoryLanguages, generationHistoryStatus,
  generationHistoryText, generationPayload, isGenerationHistory, previewNotice, replayGenerationPath } from './generations'
import type { Generation, GenerationHistory } from './generations'
import type { GenerationHistoryLanguage } from './generations'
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

function Preview({ api, draft, dirty, initial, onVersion }: Props & { initial?: Generation }) {
  const t = useText()
  const lang = useContext(Locale)
  const fusionLabel = fusionGenerationLabel(draft.reuse, lang)
  const [job, setJob] = useState(initial)
  const notice = previewNotice(job, lang)
  const [disconnected, setDisconnected] = useState(false)
  const [connection, setConnection] = useState(0)
  const [historyRefresh, setHistoryRefresh] = useState(0)
  const { busy, error, run } = useAction()
  const active = job?.status === 'queued' || job?.status === 'running' ? job.id : null
  // On reopen, the first job detail can already be newer than the tree.
  const completed = job?.status === 'succeeded' ? job.version_number : null
  useEffect(() => {
    if (completed !== null) onVersion(completed)
  }, [completed, onVersion])
  const watch = useEffectEvent((id: string, signal: AbortSignal) =>
    followGeneration(api, id, signal, ({ status, attempts, error_code }) => {
      if (!signal.aborted) setJob(prev => prev && { ...prev, status, attempts, error_code })
    }).then(final => {
      if (!signal.aborted) setJob(final)
    }))
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    watch(active, signal).catch(() => {
      if (!signal.aborted) setDisconnected(true)
    })
    return () => controller.abort()
  }, [active, connection])

  function submit() {
    void run(signal => api<Generation>('/api/generations', {
      method: 'POST', signal, body: JSON.stringify(generationPayload(draft, job)),
    }), next => {
      setJob(next)
      setHistoryRefresh(value => value + 1)
    })
  }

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
        {busy && t('Submitting…', '正在提交…')}
        {!busy && (job?.status === 'queued' || job?.status === 'failed') && notice.error && <p>{notice.error}</p>}
        {!busy && job?.status === 'queued' && (job.attempts
          ? t('Waiting to retry…', '等待自动重试…') : t('Queued…', '排队中…'))}
        {!busy && job?.status === 'running' && t('Generating…', '正在生成…')}
        {!busy && job?.status === 'failed' && t('Generation failed. Your credits were returned.', '生成失败，积分已退回。')}
        {job?.status === 'succeeded' && t(`V${job.version_number} saved · ${job.cost_credits} credits charged`,
          `已保存 V${job.version_number} · 已扣 ${job.cost_credits} 积分`)}
      </div>
      {disconnected && <button type="button" className="secondary-button" onClick={() => {
        setDisconnected(false)
        setConnection(connection + 1)
      }}>{t('Reconnect to progress', '重新连接进度')}</button>}
      {(!job || job.status === 'failed') && (
        <button type="button" className="primary-button" disabled={busy || dirty} onClick={submit}>
          {job ? t('Retry generation', '重新生成') : t('Generate preview', '生成试听')}
        </button>
      )}
      {error && <p role="alert" className="form-error">{error}</p>}
      {job?.audio_url && <AudioPreview key={job.audio_url} api={api} path={job.audio_url} />}
      <GenerationHistoryList key={historyRefresh} api={api} songId={draft.song_id} onReplay={next => {
        setJob(next)
        setHistoryRefresh(value => value + 1)
      }} />
    </section>
  )
}

function GenerationHistoryList({ api, songId, onReplay }: {
  api: RequestApi, songId: string, onReplay: (job: Generation) => void
}) {
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<GenerationHistoryLanguage>()
  const lang = selected ?? locale
  const copy = (key: keyof typeof import('./generations').generationHistoryCopy.en) => generationHistoryText(lang, key)
  return (
    <section className="generation-history-shell" lang={lang}>
      <div className="generation-history-toolbar">
        <label>{copy('language')}
          <select value={lang} onChange={event => setSelected(event.target.value as GenerationHistoryLanguage)}>
            {generationHistoryLanguages.map(value => (
              <option key={value} value={value}>{generationHistoryText(value, 'name')}</option>
            ))}
          </select>
        </label>
      </div>
      <Load<GenerationHistory[]> api={api} url={`/api/songs/${songId}/generations`}
      loading={generationHistoryText(lang, 'loading')}
      errorCopy={{ failed: generationHistoryText(lang, 'failed'), retry: generationHistoryText(lang, 'retry') }}
      validate={isGenerationHistory}>
      {history => <HistoryItems api={api} history={history} lang={lang} onReplay={onReplay} />}
      </Load>
    </section>
  )
}

function HistoryItems({ api, history, lang, onReplay }: {
  api: RequestApi, history: GenerationHistory[], lang: GenerationHistoryLanguage,
  onReplay: (job: Generation) => void
}) {
  const { busy, error, run } = useAction()
  const copy = (key: keyof typeof import('./generations').generationHistoryCopy.en) => generationHistoryText(lang, key)
  return (
    <section className="generation-history" aria-label={copy('title')}>
      <h3>{copy('title')}</h3>
      {!history.length && <p>{copy('empty')}</p>}
      {history.map(item => (
        <article className="generation-history-item" key={item.id}>
          <div className="generation-history-head">
            <strong>{copy('revision')} {item.revision}</strong>
            <span>{generationHistoryStatus(item.status, lang)}</span>
          </div>
          <p>{copy(item.mock ? 'simulation' : 'unavailable')} · {new Date(item.created_at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US')}</p>
          <details>
            <summary>{copy('parameters')}</summary>
            <pre>{JSON.stringify(item.params, null, 2)}</pre>
          </details>
          {item.status !== 'queued' && item.status !== 'running' && (
            <button type="button" className="secondary-button" disabled={busy} onClick={() => {
              void run(signal => api<Generation>(replayGenerationPath(item.id), { method: 'POST', signal }), onReplay)
            }}>{busy ? copy('replaying') : copy('replay')}</button>
          )}
        </article>
      ))}
      {error && <p role="alert" className="form-error">{error}</p>}
    </section>
  )
}
