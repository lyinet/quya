import { useContext, useEffect, useState } from 'react'
import type { AuthSession } from './auth'
import { Locale } from './locale'
import { projectLanguage, projectLanguages } from './projects'
import type { ProjectLanguage } from './projects'
import { isProviderHealth, providerHealthCopy, providerHealthPath } from './providerHealth'
import type { ProviderHealth } from './providerHealth'
import { useWorkspaceApi } from './WorkspaceApi'
import { ProviderDrillPanel } from './ProviderDrillPanel'
import './providerSettings.css'

type CheckResult = ProviderHealth | 'network' | 'timeout'

export function ProviderSettings({ session, setSession }: {
  session: AuthSession, setSession: (session: AuthSession | null) => void
}) {
  const api = useWorkspaceApi({ session, setSession })
  const locale = useContext(Locale)
  const [language, setLanguage] = useState<ProjectLanguage>()
  const lang = language ?? (locale === 'zh' ? 'zh-CN' : 'en')
  const copy = providerHealthCopy[lang]
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<CheckResult>()

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      controller.abort()
      setResult('timeout')
    }, 8000)
    async function check() {
      if (signal.aborted) return
      try {
        const report = await api<unknown>(providerHealthPath, { signal })
        if (!signal.aborted) setResult(isProviderHealth(report) ? report : 'network')
      } catch {
        if (!signal.aborted) setResult('network')
      } finally {
        clearTimeout(timer)
      }
    }
    queueMicrotask(() => { void check() })
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, attempt])

  function recheck() {
    setResult(undefined)
    setAttempt(count => count + 1)
  }

  const report = typeof result === 'object' ? result : undefined
  const status = typeof result === 'string' ? result : report?.status
  const failed = status !== undefined && status !== 'connected'
  const retry = failed && (report?.retryable ?? true)

  return (
    <main className="provider-settings" lang={lang}>
      <div className="provider-settings-heading">
        <h1>{copy.title}</h1>
        <select aria-label={copy.language} value={lang} onChange={event => setLanguage(projectLanguage(event.target.value))}>
          {projectLanguages.map(code => <option key={code} value={code}>{providerHealthCopy[code].name}</option>)}
        </select>
      </div>
      <section aria-labelledby="provider-name" aria-busy={!result}>
        <div className="provider-settings-heading">
          <h2 id="provider-name">{copy.provider}</h2>
          <button type="button" className="secondary-button" disabled={!result} onClick={recheck}>
            {retry ? copy.retry : copy.refresh}
          </button>
        </div>
        <p>{copy.note}</p>
        <dl>
          <div>
            <dt>{copy.connection}</dt>
            <dd role={failed ? 'alert' : 'status'} data-status={status}>
              {status ? copy[status] : copy.checking}
            </dd>
          </div>
          <div>
            <dt>{copy.latency}</dt>
            <dd>{report ? (report.latency_ms === 0 ? '<1 ms' : report.latency_ms + ' ms') : '—'}</dd>
          </div>
          <div>
            <dt>{copy.checked}</dt>
            <dd>{report ? <time dateTime={report.checked_at}>
              {new Date(report.checked_at).toLocaleString(lang)}
            </time> : '—'}</dd>
          </div>
        </dl>
        {failed && !retry && <p>{copy.permanent}</p>}
      </section>
      <section aria-labelledby="provider-models" aria-busy={!result}>
        <h2 id="provider-models">{copy.catalog}</h2>
        {failed && <p>{copy.unavailable}</p>}
        {report?.status === 'connected' && (report.models.length === 0 ? <p role="status">{copy.empty}</p> :
          <ul>{report.models.map(model => (
            <li key={model.id}><strong>{copy[model.capability]}</strong><code>{model.id}</code></li>
          ))}</ul>)}
      </section>
      <ProviderDrillPanel api={api} lang={lang} />
    </main>
  )
}
