import { useEffect, useRef, useState } from 'react'
import { RequestError, type RequestApi } from './WorkspaceApi'
import type { ProjectLanguage } from './projects'
import { providerHealthCopy } from './providerHealth'
import {
  type DrillAction, type DrillReport, isDrillReport, providerDrillCopy, providerDrillPath,
} from './providerDrill'

const routes = { mock_a: 'Mock A', mock_b: 'Mock B', mock_c: 'Mock C' }

export function ProviderDrillPanel({ api, lang }: { api: RequestApi, lang: ProjectLanguage }) {
  const copy = providerDrillCopy[lang]
  const health = providerHealthCopy[lang]
  const [report, setReport] = useState<DrillReport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'conflict' | 'error'>()
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => { request.current?.abort() }, [])

  async function run(action?: DrillAction) {
    if (request.current) return
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setBusy(true)
    const timer = setTimeout(() => {
      controller.abort()
      request.current = null
      setError('error')
      setBusy(false)
    }, 8000)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    try {
      const data = await api<unknown>(providerDrillPath, {
        signal, ...(action && { method: 'POST', body: JSON.stringify({ action, revision: report?.revision }) }),
      })
      if (signal.aborted) return
      if (!isDrillReport(data, report, action)) throw new TypeError('Invalid drill response')
      setReport(data)
      setError(undefined)
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof RequestError && reason.status === 409 ? 'conflict' : 'error')
    } finally {
      clearTimeout(timer)
      if (!signal.aborted) {
        request.current = null
        setBusy(false)
      }
    }
  }

  const latest = report?.records[0]
  const timestamp = (value: string) => <time dateTime={value}>{new Date(value).toLocaleString(lang)}</time>
  const onStandby = latest?.active === 'mock_b'
  return <section className="provider-drill" aria-labelledby="drill-title" aria-busy={busy}>
    <div className="provider-settings-heading">
      <h2 id="drill-title">{copy.title}</h2>
      <button className="secondary-button" type="button" disabled={busy} onClick={() => void run()}>{copy.refresh}</button>
    </div>
    <p>{copy.scope}</p>
    <p>{copy.timing}</p>
    <div className="drill-actions">
      <button type="button" className="primary-button" disabled={busy || !!error} onClick={() => void run('check')}>
        {copy.check}
      </button>
      {latest && (onStandby
        ? <button type="button" className="secondary-button" disabled={busy || !!error}
          onClick={() => void run('undo')}>{copy.undo}</button>
        : <>
          <button type="button" className="secondary-button" disabled={busy || !!error}
            onClick={() => void run('timeout')}>{copy.injectTimeout}</button>
          <button type="button" className="secondary-button" disabled={busy || !!error}
            onClick={() => void run('http503')}>{copy.inject503}</button>
        </>)}
    </div>
    {error && <p role="alert">{copy[error]}</p>}
    <p role="status">{busy ? copy.checking : !error && latest &&
      <strong>{copy.active} · {routes[latest.active]}</strong>}</p>
    {latest && !error && <>
      <dl>
        {(['primary', 'standby'] as const).map(key => {
          const { status, latency_ms: latency } = latest[key]
          return <div key={key}>
            <dt>{copy[key]} · {key === 'primary' ? routes.mock_a : routes.mock_b}</dt>
            <dd data-status={status === 'healthy' ? 'connected' : 'outage'}>
              {status !== 'healthy' && copy.reason + ' · '}{copy[status]}
            </dd>
            <dd>{health.latency} · {latency === 0 ? '<1' : latency} ms</dd>
          </div>
        })}
        <div><dt>{health.checked}</dt><dd>{timestamp(latest.checked_at)}</dd></div>
      </dl>
    </>}
    {report && !error && <>
      <h3>{copy.tasks}</h3>
      {report.tasks.length === 0 ? <p>{copy.empty}</p> : <ul>
        {report.tasks.map(task => <li key={task.id}>
          <code>{task.id}</code>
          <strong>{copy[task.status]} · {task.progress_percent}%{task.provider && ' · ' + routes[task.provider]}</strong>
        </li>)}
      </ul>}
      {latest && <>
        <h3>{copy.history}</h3>
        <ol>
          {report.records.map((row, i) => <li key={report.revision - i}>
            {timestamp(row.checked_at)}
            <span>{row.action === 'check' ? copy.checked : row.action === 'undo' ? copy.restored : copy.switched}
              {' · '}{copy[row.primary.status]} → {routes[row.active]}</span>
          </li>)}
        </ol>
      </>}
    </>}
  </section>
}
