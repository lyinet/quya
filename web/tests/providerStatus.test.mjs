import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptProviderStatus, isProviderStatusResponse, providerStatusCopy } from '../src/providerStatus.ts'

const available = { id: 'mock', status: 'available', enabled: true }
const live = { id: 'live', status: 'unconfigured', enabled: false }

test('provider status accepts the safe registry shape in all three languages', () => {
  const snapshot = { revision: 1, providers: [available, live] }
  assert.equal(isProviderStatusResponse(snapshot), true)
  for (const lang of ['en', 'zh', 'zh-Hant']) {
    assert.ok(providerStatusCopy[lang].heading)
    assert.ok(providerStatusCopy[lang].refresh)
    assert.ok(providerStatusCopy[lang].checking)
    assert.ok(providerStatusCopy[lang].lastChecked)
    assert.ok(providerStatusCopy[lang].noCheck)
    assert.ok(providerStatusCopy[lang].stale)
    assert.ok(providerStatusCopy[lang].available)
    assert.ok(providerStatusCopy[lang].unconfigured)
    assert.ok(providerStatusCopy[lang].disabled)
    assert.ok(providerStatusCopy[lang].degraded)
  }
})

test('provider status rejects inconsistent flags, extra fields and incomplete registries', () => {
  for (const providers of [
    [available], [available, available], [available, live, live],
    [available, { ...live, id: 'unknown' }],
    [{ ...available, enabled: 'yes' }, live],
    [{ ...available, enabled: false }, live],
    [{ ...available, status: 'disabled' }, live],
    [available, { ...live, enabled: true }],
    [available, { ...live, status: 'available', enabled: true }],
    [available, { ...live, detail: 'synthetic' }],
  ]) assert.equal(isProviderStatusResponse({ revision: 1, providers }), false)
  for (const revision of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
    assert.equal(isProviderStatusResponse({ revision, providers: [available, live] }), false)
  }
  assert.equal(isProviderStatusResponse({ revision: 1, providers: [available, live], detail: 'synthetic' }), false)
})

test('an older provider status response cannot replace a newer snapshot', () => {
  const current = { revision: 2, providers: [available, live] }
  const old = { revision: 1, providers: [live, available] }
  assert.ok(isProviderStatusResponse(old))
  assert.equal(acceptProviderStatus(undefined, old), old)
  assert.equal(acceptProviderStatus(old, current), current)
  assert.equal(acceptProviderStatus(current, old), current)
  const unchanged = structuredClone(current)
  assert.equal(acceptProviderStatus(current, unchanged), unchanged)
})
