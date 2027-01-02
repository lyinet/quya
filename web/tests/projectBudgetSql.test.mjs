import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../../server/src/project_budget.rs', import.meta.url), 'utf8')
const generations = readFileSync(new URL('../../server/src/generations.rs', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../../server/migrations/0029_project_budgets.sql', import.meta.url), 'utf8')

test('project budget schema and generation guard use the project ledger link', () => {
  assert.match(migration, /budget_credits BIGINT NOT NULL DEFAULT 100/) 
  assert.match(migration, /CHECK \(budget_credits >= 0\)/)
  assert.match(source, /JOIN generation_jobs j ON j\.freeze_id=l\.freeze_id/)
  assert.match(source, /l\.kind='settle'/)
  assert.match(source, /j\.status IN \('queued', 'running'\)/)
  assert.match(source, /FOR UPDATE/)
  assert.match(source, /ProjectBudgetError::Exceeded/)
  assert.match(generations, /check_before_generation\(/)
  assert.match(generations, /source\.project_id/)
})

test('project budget contract keeps empty usage and lowering conflicts explicit', () => {
  assert.match(source, /pub entries: Vec<ProjectBudgetEntry>/)
  assert.match(source, /pub used_credits: i64/)
  assert.match(source, /pub reserved_credits: i64/)
  assert.match(source, /budget_credits < used_and_reserved/)
  assert.match(source, /ProjectBudgetError::Conflict/)
})
