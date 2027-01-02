export const auditPageSize = 20
export type AuditFilter = { project: string, job: string, offset: number }
export const allCredits: AuditFilter = { project: '', job: '', offset: 0 }

const kinds = ['top_up', 'freeze', 'settle', 'refund', 'other'] as const
export type AuditEntry = {
  id: string, kind: typeof kinds[number], created_at: string,
  balance_delta: string, frozen_delta: string, hold_id: string | null,
  project_id: string | null, job_id: string | null, song_title: string | null,
}
export type CreditReport = {
  account: { balance: string, frozen: string, ledger_balance: string, ledger_frozen: string },
  totals: { entries: number, reserved: string, charged: string, returned: string, added: string },
  projects: { id: string, name: string }[],
  entries: AuditEntry[],
}

export function auditId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)
}

export function auditPath(filter: AuditFilter) {
  const query = new URLSearchParams({ limit: String(auditPageSize), offset: String(filter.offset) })
  if (filter.project) query.set('project_id', filter.project)
  if (filter.job) query.set('job_id', filter.job)
  return '/api/credits/audit?' + query
}

// Exact integer strings prevent silent rounding of 64-bit balances in JSON.
function amount(value: unknown) {
  return typeof value === 'string' && /^(?:0|-?[1-9]\d*)$/.test(value)
}

export function isCreditReport(value: unknown, scope: AuditFilter): value is CreditReport {
  const report = value as Partial<CreditReport> | null
  if (!report?.account || !report.totals || !Array.isArray(report.projects) || !Array.isArray(report.entries)) return false
  const { account, totals, projects, entries } = report
  if (![account.balance, account.frozen, account.ledger_balance, account.ledger_frozen,
    totals.added, totals.reserved, totals.charged, totals.returned].every(amount) ||
    !Number.isSafeInteger(totals.entries) || totals.entries < 0 ||
    entries.length !== Math.min(auditPageSize, Math.max(0, totals.entries - scope.offset))) return false
  const ids = new Set<string>()
  for (const project of projects) {
    if (!auditId(project?.id) || ids.has(project.id) || typeof project.name !== 'string') return false
    ids.add(project.id)
  }
  const seen = new Set<string>()
  for (const row of entries) {
    if (!auditId(row?.id) || seen.has(row.id) || !kinds.includes(row.kind) ||
      !amount(row.balance_delta) || !amount(row.frozen_delta) ||
      typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at)) ||
      (row.hold_id !== null && !auditId(row.hold_id)) ||
      (scope.job && row.job_id !== scope.job) || (scope.project && row.project_id !== scope.project)) return false
    if (row.job_id === null) {
      if (row.project_id !== null || row.song_title !== null) return false
    } else if (!auditId(row.job_id) || !row.project_id || !ids.has(row.project_id) || typeof row.song_title !== 'string') {
      return false
    }
    seen.add(row.id)
  }
  return true
}

export function reconcile(account: CreditReport['account']) {
  const balance = BigInt(account.balance) - BigInt(account.ledger_balance)
  const frozen = BigInt(account.frozen) - BigInt(account.ledger_frozen)
  return { balance, frozen, matches: balance === 0n && frozen === 0n }
}

export function chargedCredits(row: AuditEntry) {
  return row.kind === 'settle' ? -BigInt(row.frozen_delta) - BigInt(row.balance_delta) : 0n
}
