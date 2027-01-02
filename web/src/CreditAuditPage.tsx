import { useContext, useEffect, useEffectEvent, useState } from 'react'
import type { AuthSession } from './auth'
import { Locale } from './locale'
import { RequestError, useWorkspaceApi } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { allCredits, auditId, auditPageSize, auditPath, chargedCredits, isCreditReport, reconcile } from './creditAudit'
import type { AuditEntry, AuditFilter, CreditReport } from './creditAudit'
import { auditCopy } from './creditAuditCopy'
import { projectLanguage, projectLanguages } from './projects'
import type { ProjectLanguage } from './projects'
import './creditAudit.css'

export function CreditAuditPage({ session, setSession }: {
  session: AuthSession, setSession: (session: AuthSession | null) => void
}) {
  const api = useWorkspaceApi({ session, setSession })
  return <CreditAuditPanel key={session.user.id} api={api} />
}

type LoadState = CreditReport | 'denied' | 'failed'
type Show = (filter: AuditFilter) => void

function CreditAuditPanel({ api }: { api: RequestApi }) {
  const locale = useContext(Locale)
  const [language, setLanguage] = useState<ProjectLanguage>()
  const lang = language ?? (locale === 'zh' ? 'zh-CN' : 'en')
  const copy = auditCopy[lang]
  const [query, setQuery] = useState(allCredits)
  const [project, setProject] = useState('')
  const [job, setJob] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [projects, setProjects] = useState<CreditReport['projects']>([])
  const [result, setResult] = useState<LoadState>()
  const fetchReport = useEffectEvent((filter: AuditFilter, signal: AbortSignal) =>
    api<unknown>(auditPath(filter), { signal }))

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timeout = setTimeout(() => {
      controller.abort()
      setResult('failed')
    }, 15000)
    async function load() {
      if (signal.aborted) return
      try {
        const data = await fetchReport(query, signal)
        if (signal.aborted) return
        if (!isCreditReport(data, query)) throw new TypeError('Incomplete credit report')
        setProjects(data.projects)
        setResult(data)
      } catch (error) {
        if (signal.aborted) return
        const denied = error instanceof RequestError && (error.status === 401 || error.status === 403)
        if (denied) setProjects([])
        setResult(denied ? 'denied' : 'failed')
      } finally {
        clearTimeout(timeout)
      }
    }
    queueMicrotask(() => { void load() })
    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [query])

  // Refresh, retry and pagination read the applied scope without replacing edits.
  function readReport(filter: AuditFilter) {
    setResult(undefined)
    setQuery({ ...filter })
  }

  function applyFilter(filter: AuditFilter) {
    setInvalid(false)
    setJob(filter.job)
    setProject(filter.project)
    readReport(filter)
  }

  function apply() {
    const id = job.trim().toLowerCase()
    if (id && !auditId(id)) {
      setInvalid(true)
      return
    }
    applyFilter({ project, job: id, offset: 0 })
  }

  return (
    <main className="credit-audit" lang={lang}>
      <div className="audit-heading">
        <h1>{copy.title}</h1>
        <select aria-label={copy.language} value={lang} onChange={event => setLanguage(projectLanguage(event.target.value))}>
          {projectLanguages.map(code => <option key={code} value={code}>{auditCopy[code].name}</option>)}
        </select>
        <button type="button" className="secondary-button" onClick={() => readReport(query)}>{copy.refresh}</button>
      </div>
      <form aria-label={copy.filters} onSubmit={event => { event.preventDefault(); apply() }}>
        <label>{copy.project}
          <select value={project} onChange={event => setProject(event.target.value)}>
            <option value="">{copy.allProjects}</option>
            {project && !projects.some(item => item.id === project) && <option value={project}>{copy.unavailable}</option>}
            {projects.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id.slice(0, 8)}</option>)}
          </select>
        </label>
        <label>{copy.job}
          <input type="text" value={job} autoComplete="off" spellCheck={false} placeholder={copy.jobHint}
            aria-invalid={invalid} onChange={event => { setJob(event.target.value); setInvalid(false) }} />
        </label>
        <button type="submit" className="primary-button">{copy.apply}</button>
        <button type="button" className="secondary-button" onClick={() => applyFilter(allCredits)}>{copy.clear}</button>
        {invalid && <p role="alert">{copy.invalid}</p>}
      </form>
      {result === undefined ? <p role="status">{copy.loading}</p> : typeof result === 'string' ?
        <div className="workspace-state">
          <p role="alert">{copy[result]}</p>
          <button type="button" className="secondary-button" onClick={() => readReport(query)}>{copy.retry}</button>
        </div> : <Report report={result} lang={lang} query={query} readReport={readReport} applyFilter={applyFilter} />}
    </main>
  )
}

function Report({ report, lang, query, readReport, applyFilter }: {
  report: CreditReport, lang: ProjectLanguage, query: AuditFilter, readReport: Show, applyFilter: Show
}) {
  const copy = auditCopy[lang]
  const { account, totals, entries, projects } = report
  const delta = reconcile(account)
  const format = (value: string | bigint) => BigInt(value).toLocaleString(lang)
  const labels = new Map(projects.map(item => [item.id, item.name]))
  const end = query.offset + entries.length
  const scoped = !!(query.job || query.project)
  return <>
    <section className="audit-balance">
      <div className="audit-heading">
        <h2>{copy.account}</h2>
        <span role={delta.matches ? 'status' : 'alert'}>{delta.matches ? copy.matches : copy.mismatch}</span>
      </div>
      <p>{copy.global}</p>
      <table>
        <thead><tr>
          <th scope="col">{copy.bucket}</th><th scope="col">{copy.recorded}</th>
          <th scope="col">{copy.expected}</th><th scope="col">{copy.difference}</th>
        </tr></thead>
        <tbody>
          <tr><th scope="row">{copy.available}</th><td>{format(account.balance)}</td>
            <td>{format(account.ledger_balance)}</td><td>{format(delta.balance)}</td></tr>
          <tr><th scope="row">{copy.frozen}</th><td>{format(account.frozen)}</td>
            <td>{format(account.ledger_frozen)}</td><td>{format(delta.frozen)}</td></tr>
        </tbody>
      </table>
    </section>
    <section className="audit-results">
      <h2>{copy.results} · {totals.entries.toLocaleString(lang)}</h2>
      {query.project && <p>{copy.project} · {labels.get(query.project) ?? copy.unavailable} · {query.project}</p>}
      {query.job && <p>{copy.job} · {query.job}</p>}
      <dl className="audit-totals">
        {(['added', 'reserved', 'charged', 'returned'] as const).map(key =>
          <div key={key}><dt>{copy[key]}</dt><dd>{format(totals[key])}</dd></div>)}
      </dl>
      <p>{copy.explanation}</p>
      {!entries.length && (query.offset ? <div>
        <p role="status">{copy.moved}</p>
        <button type="button" className="secondary-button" onClick={() => readReport({ ...query, offset: 0 })}>{copy.first}</button>
      </div> : <p role="status">{scoped ? copy.noMatch : copy.empty}</p>)}
      {entries.map(row => <Posting key={row.id} row={row} lang={lang}
        project={row.project_id ? labels.get(row.project_id) : undefined}
        choose={row.job_id && !query.job ? () => applyFilter({ ...query, job: row.job_id!, offset: 0 }) : undefined} />)}
      {entries.length > 0 && <nav aria-label={copy.results}>
        <button type="button" className="secondary-button" disabled={!query.offset}
          onClick={() => readReport({ ...query, offset: query.offset - auditPageSize })}>{copy.previous}</button>
        <span role="status">{copy.range.replace('{start}', String(query.offset + 1)).replace('{end}', String(end))
          .replace('{count}', String(totals.entries))}</span>
        <button type="button" className="secondary-button" disabled={end >= totals.entries}
          onClick={() => readReport({ ...query, offset: end })}>{copy.next}</button>
      </nav>}
    </section>
  </>
}

function Posting({ row, lang, project, choose }: {
  row: AuditEntry, lang: ProjectLanguage, project?: string, choose?: () => void
}) {
  const copy = auditCopy[lang]
  const signed = (value: string) => new Intl.NumberFormat(lang, { signDisplay: 'exceptZero' }).format(BigInt(value))
  return (
    <article>
      <div>
        <h3>{copy[row.kind]}</h3>
        <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString(lang)}</time>
      </div>
      <div>
        {row.job_id ? <>
          <p>{project} · {copy.song} · {row.song_title}</p>
          <p>{copy.job} · {row.job_id}</p>
          {choose && <button type="button" className="text-button" onClick={choose}>{copy.byJob}</button>}
        </> : row.kind !== 'top_up' && <p>{copy.unlinked}</p>}
        <details>
          <summary>{copy.identifiers}</summary>
          <p>{copy.entryId} · {row.id}</p>
          {row.hold_id && <p>{copy.hold} · {row.hold_id}</p>}
        </details>
      </div>
      <dl>
        <div><dt>{copy.available}</dt><dd>{signed(row.balance_delta)}</dd></div>
        <div><dt>{copy.frozen}</dt><dd>{signed(row.frozen_delta)}</dd></div>
        {row.kind === 'settle' && <div><dt>{copy.charged}</dt><dd>{chargedCredits(row).toLocaleString(lang)}</dd></div>}
      </dl>
    </article>
  )
}
