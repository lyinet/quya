import assert from 'node:assert/strict'
import test from 'node:test'
import { sendJobSelection } from '../src/generationBatch.ts'

const quote = { action: 'retry', queue_version: 7, job_ids: ['one', 'two'] }
const accepted = { ...quote, confirmed_credits: [5, 0] }
const retried = { job_id: 'one', status: 'retried', credits: 5, replacement_id: 'new' }
const skipped = { job_id: 'two', status: 'insufficient', credits: 0 }
const receipt = { action: 'retry', queue_version: 8, preview: false, items: [retried, skipped] }
const send = (input, data) => sendJobSelection(async () => data, 'song', input,
  new Set(['one', 'two', 'other']), new AbortController().signal)

test('selected jobs reject ambiguous selection or approval before sending', async () => {
  for (const bad of [
    { job_ids: [] }, { job_ids: ['one', 'one'] }, { job_ids: ['missing'] }, { queue_version: -1 },
    { confirmed_credits: [] }, { confirmed_credits: [5] }, { confirmed_credits: [0, 0] },
    { confirmed_credits: [-1, 5] }, { confirmed_credits: [1.5, 5] },
  ]) {
    await assert.rejects(sendJobSelection(assert.fail, 'song', { ...quote, ...bad },
      new Set(quote.job_ids), new AbortController().signal), TypeError)
  }
})

test('selected jobs require one valid outcome per ID and only new, unique retry mappings', async () => {
  assert.deepEqual(await send(accepted, receipt), receipt)
  for (const bad of [
    { action: 'cancel' }, { queue_version: 7 }, { queue_version: 9 }, { preview: true },
    { items: [retried] }, { items: [skipped, retried] }, { items: [retried, retried] },
    { items: [retried, { ...skipped, credits: 5 }] }, { items: [retried, { ...skipped, status: 'ready' }] },
    { items: [{ ...retried, replacement_id: 'other' }, skipped] },
    { items: [{ ...retried, replacement_id: undefined }, skipped] },
    { items: [{ ...retried, credits: 6 }, skipped] }, { items: [{ ...retried, credits: 0 }, skipped] },
    { items: [retried, { ...retried, job_id: 'two', replacement_id: 'new2' }] },
  ]) await assert.rejects(send(accepted, { ...receipt, ...bad }), TypeError)
  await assert.rejects(send({ ...accepted, confirmed_credits: [5, 5] },
    { ...receipt, items: [retried, { ...retried, job_id: 'two' }] }), TypeError)
  const unchanged = { ...receipt, queue_version: 7, items: [{ job_id: 'one', status: 'failed', credits: 0 }, skipped] }
  assert.deepEqual(await send(accepted, unchanged), unchanged)
  await assert.rejects(send(quote, receipt), TypeError)
})

test('selected jobs preview cannot report execution, change queue version or claim invalid refunds', async () => {
  const cancel = { ...quote, action: 'cancel' }
  const plan = { action: 'cancel', queue_version: 7, preview: true,
    items: quote.job_ids.map(job_id => ({ job_id, status: 'ready', credits: 7 })) }
  assert.deepEqual(await send(cancel, plan), plan)
  for (const bad of [{ status: 'cancelled' }, { status: 'insufficient', credits: 0 }, { replacement_id: 'job' },
    { credits: -5 }, { credits: 0 }, { credits: 2.5 }, { credits: Number.MAX_SAFE_INTEGER }]) {
    await assert.rejects(send(cancel, { ...plan, items: [{ ...plan.items[0], ...bad }, plan.items[1]] }), TypeError)
  }
  await assert.rejects(send(cancel, { ...plan, queue_version: 8 }), TypeError)
})
