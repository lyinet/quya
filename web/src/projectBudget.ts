import type { ProjectLanguage } from './projects'

export type ProjectBudgetEntry = {
  id: string
  job_id: string
  kind: 'freeze' | 'settle' | 'refund'
  balance_delta: number
  frozen_delta: number
  created_at: string
}

export type ProjectBudget = {
  project_id: string
  budget_credits: number
  used_credits: number
  reserved_credits: number
  remaining_credits: number
  entries: ProjectBudgetEntry[]
}

export function budgetPath(projectId: string) {
  return `/api/projects/${encodeURIComponent(projectId)}/budget`
}

export function validProjectBudget(value: unknown, projectId: string): value is ProjectBudget {
  const budget = value as Partial<ProjectBudget> | null
  return !!budget && budget.project_id === projectId &&
    [budget.budget_credits, budget.used_credits, budget.reserved_credits, budget.remaining_credits]
      .every(number => Number.isSafeInteger(number) && (number as number) >= 0) &&
    Array.isArray(budget.entries) && budget.entries.every(entry => {
      const row = entry as Partial<ProjectBudgetEntry>
      return typeof row.id === 'string' && typeof row.job_id === 'string' &&
        ['freeze', 'settle', 'refund'].includes(row.kind ?? '') &&
        Number.isSafeInteger(row.balance_delta) && Number.isSafeInteger(row.frozen_delta) &&
        typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at))
    })
}

export type BudgetLanguage = ProjectLanguage
