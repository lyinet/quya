import { useState } from 'react'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { budgetPath, validProjectBudget } from './projectBudget'
import type { ProjectBudget } from './projectBudget'
import type { Project, ProjectLanguage, projectCopy } from './projects'

type Copy = typeof projectCopy[ProjectLanguage]

function amount(value: number, lang: ProjectLanguage) {
  return new Intl.NumberFormat(lang).format(value)
}

function BudgetForm({ api, project, budget, copy, lang, close }: {
  api: RequestApi, project: Project, budget: ProjectBudget, copy: Copy, lang: ProjectLanguage, close: () => void
}) {
  const [draft, setDraft] = useState(String(budget.budget_credits))
  const [current, setCurrent] = useState(budget)
  const [notice, setNotice] = useState(false)
  const { run, busy, error, errorStatus, clearError } = useAction()
  const failure = errorStatus === 409 ? copy.budgetConflict : error
  const value = Number(draft)
  const invalid = draft.trim() === '' || !Number.isSafeInteger(value) || value < 0

  function save() {
    if (busy || invalid) return
    void run(signal => api<ProjectBudget>(budgetPath(project.id), {
      method: 'PUT', signal, body: JSON.stringify({ budget_credits: value }),
    }), next => { setCurrent(next); setDraft(String(next.budget_credits)); setNotice(true) })
  }

  return <>
    <form className="budget-form" onSubmit={event => { event.preventDefault(); save() }}>
      <label>{copy.budgetCredits}
        <input type="number" min="0" step="1" inputMode="numeric" value={draft} disabled={busy}
          required aria-invalid={invalid}
          onChange={event => { setDraft(event.target.value); setNotice(false); clearError() }} />
      </label>
      <button type="submit" className="secondary-button" disabled={busy || invalid}>
        {busy ? copy.budgetSaving : copy.budgetSave}
      </button>
    </form>
    {invalid && <p role="alert" className="form-error">{copy.budgetInvalid}</p>}
    {notice && <p role="status">{copy.budgetSaved}</p>}
    {failure && <p role="alert" className="form-error">{failure}</p>}
    <dl className="project-totals budget-totals">
      <div><dt>{copy.budgetCredits}</dt><dd>{amount(current.budget_credits, lang)}</dd></div>
      <div><dt>{copy.budgetUsed}</dt><dd>{amount(current.used_credits, lang)}</dd></div>
      <div><dt>{copy.budgetReserved}</dt><dd>{amount(current.reserved_credits, lang)}</dd></div>
      <div><dt>{copy.budgetRemaining}</dt><dd>{amount(current.remaining_credits, lang)}</dd></div>
    </dl>
    <h5>{copy.budgetLedger}</h5>
    {!current.entries.length && <p role="status">{copy.budgetEmpty}</p>}
    {!!current.entries.length && <ul className="budget-ledger">
      {current.entries.map(entry => <li key={entry.id}>
        <span>{entry.kind === 'freeze' ? copy.budgetFreeze : entry.kind === 'settle' ? copy.budgetSettle : copy.budgetRefund}</span>
        <span>{new Intl.NumberFormat(lang, { signDisplay: 'always' }).format(entry.balance_delta + entry.frozen_delta)}</span>
        <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString(lang)}</time>
      </li>)}
    </ul>}
    <button type="button" className="text-button" onClick={close}>{copy.cancel}</button>
  </>
}

export function ProjectBudgetPanel({ api, project, lang, copy, close }: {
  api: RequestApi, project: Project, lang: ProjectLanguage, copy: Copy, close: () => void
}) {
  const path = budgetPath(project.id)
  return <section className="project-budget" aria-label={`${copy.budgetTitle} · ${project.name}`}>
    <div className="draft-head">
      <h4>{copy.budgetTitle} · {project.name}</h4>
      <button type="button" className="text-button" onClick={close}>{copy.cancel}</button>
    </div>
    <Load<ProjectBudget> api={api} url={path} key={path} loading={copy.budgetLoading}
      validate={value => validProjectBudget(value, project.id)}
      errorCopy={{ failed: copy.budgetFailed, retry: copy.budgetRetry }}>
      {budget => <BudgetForm api={api} project={project} budget={budget} copy={copy} lang={lang} close={close} />}
    </Load>
  </section>
}
