import { useContext, useEffect, useEffectEvent, useState } from 'react'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import type { Draft } from './drafts'
import { followGeneration, fusionGenerationLabel, generationPayload, previewNotice } from './generations'
import type { Generation } from './generations'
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
    }), setJob)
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
      {job?.audio_url && <AudioPreview api={api} path={job.audio_url} />}
    </section>
  )
}

function AudioPreview({ api, path }: { api: RequestApi, path: string }) {
  const t = useText()
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const fetchAudio = useEffectEvent((signal: AbortSignal) => api<Blob>(path, { signal, responseType: 'blob' }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    fetchAudio(signal).then(bytes => {
      if (signal.aborted) return
      url = URL.createObjectURL(bytes)
      setSrc(url)
    }).catch(() => {
      if (!signal.aborted) setFailed(true)
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, attempt])
  if (failed) return <button className="secondary-button" type="button" onClick={() => {
    setFailed(false)
    setAttempt(attempt + 1)
  }}>{t('Reload audio', '重新加载音频')}</button>
  return src ? <audio aria-label={t('Music preview', '音乐试听')} controls src={src} />
    : <p>{t('Loading audio…', '正在加载音频…')}</p>
}
