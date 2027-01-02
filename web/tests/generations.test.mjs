import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { applyProgress, previewProgress, readPreviewEvents, cancelGenerationPath, followGeneration, fusionGenerationLabel, generationHistoryCopy, generationHistoryStatus,
  generationHistoryText, generationLanguage, generationPayload, profileId, profileName, profileNameIssue, profileReference, readProfileCopies, trimProfileName, providerProfile, profileSeconds, withKnownProfile, isGenerationHistory, previewNotice, providerCopy,
  generationQueuePath, queuePausePath, isQueuePause, cancelAllQueuedPath, retryFailedPath, isGenerationQueue, isQueueCancellation, isQueueRetry,
  createQueueClock, localResumeTime, queueHint, replayGenerationPath, reorderGenerationPath,
  readDefaultProfileId, readProviderProfiles, resumeCountdown } from '../src/generations.ts'

const { AbortController, ReadableStream, TextEncoder } = globalThis

const id = '00000000-0000-4000-8000-000000000010'
const draft = { id: '00000000-0000-4000-8000-000000000011', revision: 2, sections: ['private sample'] }

test('generation targets only the saved revision, with explicit retries for failed jobs', () => {
  const body = { draft_id: draft.id, revision: 2, provider_profile: 'balanced' }
  assert.deepEqual(generationPayload(draft), body)
  for (const status of ['queued', 'running', 'succeeded']) {
    assert.deepEqual(generationPayload(draft, { id, status }), body)
  }
  assert.deepEqual(generationPayload(draft, { id, status: 'failed' }), { ...body, retry_of: id })
})

test('provider profiles snapshot fresh submissions and survive progress, retries and old receipts', () => {
  for (const [profile, seconds] of [['fast', 0.5], ['balanced', 1], ['high_quality', 2]]) {
    assert.equal(profileSeconds[profile], seconds)
    const payload = generationPayload(draft, undefined, true, profile)
    assert.deepEqual(payload, { draft_id: draft.id, revision: 2, provider_profile: profile, simulate_failure: true })
    const queued = { id, revision: 2, status: 'queued', attempts: 0, queue_version: 1, provider_profile: profile }
    const running = applyProgress(queued, { status: 'running', attempts: 1 })
    assert.equal(running.provider_profile, profile)
    const failed = applyProgress(running, { id, revision: 2, status: 'failed', attempts: 1, queue_version: 2 })
    assert.equal(failed.provider_profile, profile)
    for (const status of ['failed', 'cancelled']) {
      const next = profile === 'fast' ? 'high_quality' : 'fast'
      assert.deepEqual(generationPayload(draft, { ...failed, status }, true, next),
        { draft_id: draft.id, revision: 2, retry_of: id, provider_profile: profile })
      assert.equal(generationPayload(draft, undefined, false, next).provider_profile, next)
    }
  }
  for (const invalid of [undefined, null, 'live', 'constructor', 1]) assert.equal(providerProfile(invalid), 'balanced')
  assert.equal(generationPayload(draft, { id, status: 'failed' }, false, 'fast').provider_profile, 'balanced')
})

test('default profile accepts legacy lists and only resolves a valid tier or an exact listed copy', () => {
  const ref = { provider_profile: 'fast', provider_profile_copy: 1 }
  const copies = [{ ...ref, name: 'Fast (copy)' }]
  for (const list of [copies, { copies }, { copies, default_profile: null }]) {
    assert.deepEqual(readProviderProfiles(list), { copies: [ref], defaultId: undefined })
  }
  assert.equal(readProviderProfiles({ copies, default_profile: ref }).defaultId, 'fast:1')
  for (const tier of ['fast', 'balanced', 'high_quality']) {
    assert.equal(readProviderProfiles({ copies: [], default_profile: { provider_profile: tier } }).defaultId, tier)
  }
  for (const value of [undefined, null, {}, { provider_profile: 'live' }, { provider_profile_copy: 1 }]) {
    assert.throws(() => readDefaultProfileId(value), TypeError)
  }
  for (const number of [null, 0, -1, 1.5, '1', 2147483648]) {
    assert.throws(() => readDefaultProfileId({ ...ref, provider_profile_copy: number }), TypeError)
  }
  for (const missing of [{ ...ref, provider_profile: 'balanced' }, { ...ref, provider_profile_copy: 2 }]) {
    assert.throws(() => readProviderProfiles({ copies, default_profile: missing }), TypeError)
  }
})

test('profile copies use localized unique names and carry only the tier and ordinal', () => {
  const clean = { provider_profile: 'high_quality', provider_profile_copy: 2 }
  const row = { ...clean, name: 'High quality (copy 2)', api_key: null, headers: {}, simulate_failure: true }
  const [selection] = readProfileCopies([row])
  assert.deepEqual(selection, clean)
  assert.equal(profileId(selection), 'high_quality:2')
  assert.equal(profileName(selection), row.name)
  assert.equal(profileName(selection, 'zh'), '高质量（副本 2）')
  assert.equal(profileName(selection, 'zh-Hant'), '高品質（副本 2）')
  assert.equal(profileName(selection, 'zh-TW'), '高品質（副本 2）')
  assert.equal(generationHistoryText('zh-TW', 'duplicateProfile'), '複製設定')
  assert.equal(profileName({ ...selection, provider_profile_copy: 1 }), 'High quality (copy)')
  for (const bad of [null, {}, [null], [row, row], [{ ...row, name: 'custom' }], [{ ...row, provider_profile: 'live' }]]) {
    assert.throws(() => readProfileCopies(bad), TypeError)
  }
  for (const number of [undefined, null, 0, -1, 1.5, '2', 2147483648]) {
    const invalid = { ...row, provider_profile_copy: number }
    assert.throws(() => readProfileCopies([{ ...invalid, name: profileName(invalid) }]), TypeError)
  }
})

test('renamed profiles validate code points, trim whitespace and preserve literal names in every language', () => {
  const ref = { provider_profile: 'high_quality', provider_profile_copy: 1 }
  const name = '🎧'.repeat(40)
  assert.equal(trimProfileName(' \u0085' + name + '\u3000\ufeff'), name)
  assert.equal(profileNameIssue(name), undefined)
  for (const input of ['', 'x\0y', 'x\ny', 'x\u2028y', '\ud800', name + 'a']) {
    assert.equal(profileNameIssue(input), 'invalidProfileName')
  }
  for (const reserved of ['Fast', 'Fast (copy 15)', '均衡（副本）', '高质量（副本 2）', '高品質（副本）']) {
    assert.equal(profileNameIssue(reserved), 'profileNameTaken')
  }
  const row = { ...ref, renamed: true, name, headers: null, user_id: null, token: null }
  const [copy] = readProfileCopies([row])
  assert.deepEqual(copy, { ...ref, provider_profile_name: name })
  assert.deepEqual(profileReference(copy), ref)
  assert.deepEqual(generationPayload(draft, undefined, false, copy), { draft_id: draft.id, revision: 2, ...ref })
  for (const lang of ['en', 'zh', 'zh-TW', 'zh-Hant']) assert.equal(profileName(copy, lang), name)
  for (const bad of [{ name: '' }, { name: ' A' }, { name: null }, { renamed: 'true' }, { name: 'Fast' }]) {
    assert.throws(() => readProfileCopies([{ ...row, ...bad }]), TypeError)
  }
  assert.throws(() => readProfileCopies([row, { ...row, provider_profile: 'fast' }]), TypeError)
})

test('a frozen label follows only its original job, revision, tier and ordinal', () => {
  const ref = { provider_profile: 'fast', provider_profile_copy: 2 }
  const detail = { id, revision: 2, status: 'queued', attempts: 0, queue_version: 1, ...ref }
  const known = { ...detail, provider_profile_name: 'Orbit' }
  const poll = { ...detail, status: 'running', attempts: 1, queue_version: 2 }
  assert.deepEqual(applyProgress(known, poll), { ...poll, provider_profile_name: 'Orbit' })
  assert.deepEqual(withKnownProfile(detail, detail, known), known)
  assert.deepEqual(withKnownProfile({ ...poll, provider_profile_name: 'Later' }, known),
    { ...poll, provider_profile_name: 'Orbit' })
  for (const mismatch of [{ id: 'other' }, { revision: 3 }, { provider_profile: 'balanced' }, { provider_profile_copy: 3 }]) {
    assert.deepEqual(withKnownProfile(detail, detail, { ...known, ...mismatch }), detail)
  }
  const row = { ...known, params: {}, created_at: '2026-12-31T20:00:00Z' }
  assert.equal(isGenerationHistory([row]), true)
  for (const invalid of [{ provider_profile_copy: undefined }, { provider_profile_name: null }, { provider_profile_name: '' }]) {
    assert.equal(isGenerationHistory([{ ...row, ...invalid }]), false)
  }
})

test('profile copy stays with the exact job through legacy snapshots and retries', () => {
  const selected = { provider_profile: 'fast', provider_profile_copy: 2 }
  const body = { draft_id: draft.id, revision: 2, ...selected }
  assert.deepEqual(generationPayload(draft, undefined, false, selected), body)
  const known = { id, revision: 2, status: 'queued', attempts: 0, queue_version: 1, ...selected }
  const latest = { id, revision: 2, status: 'running', attempts: 1, queue_version: 2 }
  assert.deepEqual(applyProgress(known, latest), { ...latest, ...selected })
  const partial = { ...latest, provider_profile: 'fast' }
  assert.deepEqual(withKnownProfile(latest, partial, known), { ...latest, ...selected })
  assert.deepEqual(withKnownProfile(latest, partial, { ...known, provider_profile: 'balanced' }), partial)
  assert.deepEqual(withKnownProfile(latest, { ...known, provider_profile_copy: -2 }), partial)
  assert.equal(withKnownProfile(latest, { ...known, id: 'other' }, { ...known, revision: 1 }), latest)
  for (const status of ['failed', 'cancelled']) {
    assert.deepEqual(generationPayload(draft, { ...known, status }, false, { provider_profile: 'balanced', provider_profile_copy: 5 }), { ...body, retry_of: id })
    assert.deepEqual(generationPayload(draft, { ...latest, status }, false, selected),
      { draft_id: draft.id, revision: 2, provider_profile: 'balanced', retry_of: id })
  }
})

test('provider profile reconciliation only copies a valid profile for the same job and revision', () => {
  const latest = Object.freeze({ id, revision: 2, queue_version: 5, attempts: 2, status: 'running' })
  const known = Object.freeze({ id, revision: 2, queue_version: 1, attempts: 0, status: 'queued', provider_profile: 'fast' })
  const unrelated = [{ ...known, revision: 1 }, { ...known, id: 'other' }, { ...known, provider_profile: 'unknown' }]
  assert.equal(withKnownProfile(latest, ...unrelated), latest)
  assert.deepEqual(withKnownProfile(latest, ...unrelated, known), { ...latest, provider_profile: 'fast' })
  const progress = applyProgress(known, { ...latest, provider_profile: 'high_quality' })
  assert.deepEqual(progress, { ...latest, provider_profile: 'fast' })
  assert.equal(applyProgress(progress, known), progress)
})

test('generation history preserves a safe parameter snapshot and replays by job ID', () => {
  const history = [{
    id, status: 'succeeded', attempts: 1, error_code: null, revision: 2, queue_version: 5,
    cost_credits: 5, version_id: 'version', version_number: 4, audio_url: '/audio',
    mock: true, mock_reason: 'missing_key', params: { direction: { genre: 'indie' } },
    created_at: '2026-12-31T20:00:00Z',
  }]
  assert.equal(isGenerationHistory(history), true)
  assert.equal(isGenerationHistory([{ ...history[0], provider_profile_copy: 2 }]), false)
  assert.equal(isGenerationHistory([{ ...history[0], provider_profile: 'fast', provider_profile_copy: '2' }]), false)
  assert.equal(isGenerationHistory([{ ...history[0], provider_profile: 'fast', provider_profile_copy: 2 }]), true)
  assert.equal(isGenerationHistory([]), true)
  assert.equal(isGenerationHistory([...history, { ...history[0], revision: 3 }]), false)
  assert.equal(isGenerationHistory([...history, ...history]), false)
  assert.equal(isGenerationHistory([{ ...history[0], status: 'unknown' }]), false)
  assert.equal(generationHistoryStatus('succeeded'), 'Completed')
  assert.equal(generationHistoryStatus('failed', 'zh'), '失败')
  assert.equal(generationHistoryText('zh', 'replay'), '按参数复刻')
  assert.equal(generationHistoryText('zh-Hant', 'replay'), '按參數復刻')
  assert.equal(generationHistoryCopy['zh-Hant'].title, '生成歷史')
  assert.equal(replayGenerationPath(id), `/api/generations/${id}/replay`)
  assert.equal(reorderGenerationPath(id), `/api/generations/${id}/priority`)
  assert.equal(generationHistoryText('en', 'moveTop'), 'Move to top')
  assert.equal(generationHistoryText('zh', 'moveUp'), '上移')
  assert.equal(generationHistoryText('zh-Hant', 'moveDown'), '下移')
})

test('a saved fusion draft labels its preview with both immutable source versions', () => {
  const reuse = {
    base_draft_id: 'base', genes: { version_id: 'v3', version_number: 3 }, chorus: null,
    fusion: { source: { version_id: 'v2', version_number: 2 }, fields: {
      genre: 'first', mood: 'second', instruments: 'merge', vocals: 'first', perspective: 'second',
    } },
  }
  assert.equal(fusionGenerationLabel(reuse), 'Fusion draft · Sources V3 + V2')
  assert.equal(fusionGenerationLabel(reuse, 'zh'), '融合草稿 · 来源 V3 + V2')
  assert.equal(fusionGenerationLabel(reuse, 'zh-Hant'), '融合草稿 · 來源 V3 + V2')
  assert.equal(fusionGenerationLabel({ ...reuse, fusion: undefined }), '')
  assert.equal(fusionGenerationLabel({ ...reuse, genes: null }), '')
})

function frame(status, attempts, job = id, errorCode = null) {
  return 'event: job\r\ndata: ' + JSON.stringify({ job_id: job, status, attempts, error_code: errorCode }) + '\r\n\r\n'
}

function bytes(data, size) {
  const encoded = new TextEncoder().encode(data)
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < encoded.length; i += size) controller.enqueue(encoded.slice(i, i + size))
      controller.close()
    },
  })
}

test('SSE handles fragmented frames, heartbeat, automatic retries and terminal replay', async () => {
  const signal = new AbortController().signal
  for (const size of [1, 17, 4096]) {
    const progress = []
    const calls = []
    const api = async (path, opts) => {
      assert.equal(opts.signal, signal)
      calls.push(path)
      if (opts.responseType === 'stream') {
        return bytes(': heartbeat\n\n' + frame('succeeded', 1, draft.id) +
          frame('queued', 0) + frame('running', 1) + frame('queued', 1) + frame('running', 2) +
          frame('succeeded', 2).replaceAll('\r', ''), size)
      }
      return { id, status: 'succeeded', attempts: 2, version_number: 4 }
    }
    const job = await followGeneration(api, id, signal, event => progress.push([event.status, event.attempts]))
    assert.equal(job.version_number, 4)
    assert.deepEqual(progress, [['queued', 0], ['running', 1], ['queued', 1], ['running', 2]])
    assert.deepEqual(calls, [`/api/jobs/${id}/events`, `/api/generations/${id}`])
  }
})

test('a dropped stream can reconnect and retrieve a failure without another submission', async () => {
  let tries = 0
  const api = async (path, opts) => {
    assert.equal(opts.method, undefined)
    if (path.endsWith('/events')) return bytes(++tries === 1 ? 'event: job\n' : frame('failed', 3), 3)
    return { id, status: 'failed', attempts: 3 }
  }
  const watch = () => followGeneration(api, id, new AbortController().signal, assert.fail)
  await assert.rejects(watch, TypeError)
  assert.equal((await watch()).status, 'failed')
  assert.equal(tries, 2)
})

// Read the production arms, excluding Rust fixtures. Fail on unrecognised
// mappings so changing the implementation cannot silently shrink coverage.
function rustSource(file) {
  const candidates = [
    new URL(`../../server/src/${file}.rs`, import.meta.url),
    new URL(`../../../server/src/${file}.rs`, import.meta.url),
  ]
  const source = candidates.find(candidate => existsSync(candidate))
  assert.ok(source, `missing server source for ${file}`)
  return readFileSync(source, 'utf8').split('#[cfg(test)]')[0]
}

function errorCodes(source, name) {
  const body = source.split(`impl ${name} {`)[1].split('fn code(')[1].split('fn retryable(')[0]
  const codes = [...body.matchAll(/=>\s*"([a-z_]+)"/g)].map(match => match[1])
  const delegated = name === 'Failure' ? 1 : 0
  if (delegated) assert.match(body, /Self::Provider\(error\)\s*=>\s*error\.code\(\)/)
  assert.ok(codes.length)
  assert.equal(codes.length + delegated, body.match(/=>/g).length, name)
  return codes
}

test('every backend fallback and provider or queue failure maps to exactly one localized field', () => {
  const contract = rustSource('providers/contract')
  const plan = contract.split('fn offline(')[1].split(/\}\s*;/)[0]
  const reasons = [...plan.matchAll(/"([a-z_]+)"/g)].map(match => match[1])
  assert.ok(reasons.length)
  assert.equal(reasons.length, plan.match(/=>/g).length)
  const errors = [...errorCodes(contract, 'ProviderError'), ...errorCodes(rustSource('jobs'), 'Failure')]
  assert.deepEqual(Object.keys(providerCopy).sort(), ['en', 'zh', 'zh-Hant'])
  assert.equal(previewNotice().mode, 'Simulated provider')
  assert.equal(previewNotice({ error_code: 'invalid_input' }).error, 'The generation request is invalid.')
  for (const [lang, copy] of Object.entries(providerCopy)) {
    assert.deepEqual(Object.keys(copy).sort(), ['simulation', ...reasons, ...errors].sort())
    for (const value of Object.values(copy)) assert.match(value, lang === 'en' ? /[a-z]/i : /\p{Script=Han}/u)
    for (const code of [...reasons, ...errors]) {
      const job = { mock: true, mock_reason: code, error_code: code }
      assert.deepEqual(previewNotice(job, lang), {
        mode: reasons.includes(code) ? `${copy.simulation} · ${copy[code]}` : copy.simulation,
        error: errors.includes(code) ? copy[code] : '',
      }, `${lang} ${code}`)
    }
  }
})

test('simulation labels explain fallback, survive reload and never echo provider text', () => {
  const job = { mock: true, mock_reason: 'missing_key', error_code: 'provider_auth' }
  assert.equal(previewNotice(job).mode, 'Simulated provider · No provider key is configured.')
  assert.deepEqual(previewNotice(job, 'zh'), { mode: '模拟供应商 · 未配置供应商密钥。', error: '供应商鉴权失败。' })
  assert.equal(previewNotice({ ...job, mock: false }).mode, '')
  assert.equal(previewNotice({ mock: true, mock_reason: null }).mode, 'Simulated provider')
  for (const value of ['unknown', 'constructor', '__proto__']) {
    assert.deepEqual(previewNotice({ mock: true, mock_reason: value, error_code: value }),
      { mode: 'Simulated provider', error: '' })
  }
})

test('automatic retry clears the old error and final detail retains the simulation reason', async () => {
  const errors = []
  const api = async path => path.endsWith('/events')
    ? bytes(frame('queued', 1, id, 'provider_rate_limited')
      + frame('running', 2) + frame('succeeded', 2), 11)
    : { id, mock: true, mock_reason: 'offline', status: 'succeeded', attempts: 2 }
  const job = await followGeneration(api, id, new AbortController().signal, event => errors.push(previewNotice(event).error))
  assert.deepEqual(errors, [providerCopy.en.provider_rate_limited, ''])
  assert.equal(previewNotice(job, 'zh').mode, '模拟供应商 · 当前未启用真实生成。')
})

test('queue pause receipts confirm only the requested transition at the next shared version', () => {
  assert.equal(queuePausePath, '/api/generations/queue/pause')
  const before = { paused: false, queued_count: 2, failed_count: 3, retryable_count: 1, queue_version: 9 }
  const after = { ...before, paused: true, queue_version: 10 }
  assert.ok(isGenerationQueue(before))
  assert.ok(isQueuePause(after, before))
  assert.ok(isQueuePause({ ...before, queue_version: 11 }, after))
  const legacy = { queued_count: 2, queue_version: 9 }
  assert.ok(isGenerationQueue(legacy))
  assert.equal(isQueuePause(after, legacy), false)
  assert.equal(isGenerationQueue({ ...legacy, paused: false }), false)
  for (const paused of [null, 0, 1, 'false', [], {}]) {
    assert.equal(isGenerationQueue({ ...before, paused }), false)
  }
  for (const bad of [null, {}, before, { ...after, paused: false }, { ...after, queue_version: 9 },
    { ...after, queue_version: 11 }, { ...after, queued_count: 1 }, { ...after, failed_count: 4 },
    { ...after, retryable_count: 0 }, { paused: true, queued_count: 2, queue_version: 10 }]) {
    assert.equal(isQueuePause(bad, before), false)
  }
})

test('resume countdown uses whole seconds, an explicit final minute and a non-negative due state', () => {
  assert.equal(resumeCountdown(3_601_001), '60 min 02 s left')
  assert.equal(resumeCountdown(60_000), '1 min 00 s left')
  assert.equal(resumeCountdown(59_999), 'Less than 1 minute left')
  for (const [lang, remaining, soon, due] of [
    ['en', '2 min 05 s left', 'Less than 1 minute left', 'Waiting for the server to confirm resumption…'],
    ['zh', '剩余 2 分 05 秒', '剩余不足 1 分钟', '已到恢复时间，等待服务端确认…'],
    ['zh-Hant', '剩餘 2 分 05 秒', '剩餘不足 1 分鐘', '已到恢復時間，等待伺服器確認…'],
  ]) {
    assert.equal(resumeCountdown(125_000, lang), remaining)
    assert.equal(resumeCountdown(1, lang), soon)
    assert.equal(resumeCountdown(0, lang), due)
    assert.equal(resumeCountdown(-86_400_000, lang), due)
  }
})

test('queue clock corrects initial device skew and ignores wall-clock jumps and late server samples', t => {
  const start = Date.parse('2030-01-01T00:00:00Z')
  let wall = start + 3_600_000
  let elapsed = 25
  t.mock.method(Date, 'now', () => wall)
  t.mock.method(performance, 'now', () => elapsed)
  const clock = createQueueClock()
  const resume = '2030-01-01T00:02:05Z'
  clock.sync({ utc: start, receivedAt: elapsed })
  assert.equal(clock.deadline(null), undefined)
  assert.equal(clock.deadline(resume), 125_025)
  wall -= 86_400_000
  elapsed += 30_000
  clock.sync({ utc: start - 5000, receivedAt: elapsed })
  assert.equal(clock.deadline(resume) - elapsed, 95_000)
  wall += 172_800_000
  assert.equal(clock.now(), start + 30_000)
  assert.equal(clock.deadline(resume) - elapsed, 95_000)
  clock.sync({ utc: start + 120_000, receivedAt: elapsed })
  assert.equal(clock.deadline(resume) - elapsed, 5000)
  clock.sync({ utc: NaN, receivedAt: elapsed })
  assert.equal(clock.deadline(resume) - elapsed, 5000)
  assert.equal(clock.deadline(undefined), undefined)
})

test('queue clock counts body download time from the monotonic header sample', t => {
  const utc = Date.parse('2030-01-01T00:00:00Z')
  let elapsed = 5200
  t.mock.method(performance, 'now', () => elapsed)
  const clock = createQueueClock()
  const headers = { utc, receivedAt: elapsed }
  elapsed += 75_000
  clock.sync(headers)
  assert.equal(clock.now(), utc + 75_000)
  assert.equal(clock.deadline('2030-01-01T00:02:00Z') - elapsed, 45_000)
})

test('local resume choices are future calendar times and convert to a UTC instant', () => {
  const now = new Date(2030, 0, 1, 17, 0).getTime()
  assert.equal(localResumeTime('2030-01-01T21:30', now), new Date(2030, 0, 1, 21, 30).toISOString())
  for (const invalid of ['', '2030-01-01T16:00', '2030-01-01T17:00', '2030-01-01T24:00',
    '2030-02-30T20:00', '2030-01-01T21:30Z', '2030-01-01']) {
    assert.equal(localResumeTime(invalid, now), undefined)
  }
})

test('queue receipts bind the exact deadline, counts and version, including a manual override', () => {
  const before = { paused: false, resume_at: null, queued_count: 2, failed_count: 1, retryable_count: 0, queue_version: 9 }
  const requested = { paused: true, resume_at: '2030-01-01T20:00:00.000Z' }
  const timed = { ...before, paused: true, resume_at: '2030-01-01T20:00:00Z', queue_version: 10 }
  assert.ok(isQueuePause(timed, before, requested))
  assert.ok(isQueuePause(timed, timed, requested))
  assert.ok(isQueuePause({ ...timed, resume_at: null, queue_version: 11 }, timed, { paused: true }))
  assert.ok(isQueuePause({ ...before, queue_version: 11 }, timed, { paused: false }))
  assert.equal(isQueuePause({ ...timed, resume_at: null }, timed, { paused: true }), false)
  assert.equal(isGenerationQueue({ ...before, resume_at: timed.resume_at }), false)
  assert.equal(isGenerationQueue({ queued_count: 0, queue_version: 1, resume_at: null }), false)
  for (const resume_at of [false, undefined, 0, '', '2030-02-31T00:00:00Z', '2030-01-01T20:00:00', '20:00']) {
    assert.equal(isGenerationQueue({ ...timed, resume_at }), false)
  }
  for (const invalid of [{ ...timed, resume_at: null }, { ...timed, queue_version: 11 },
    { ...timed, failed_count: 2 }, { ...timed, resume_at: '2030-01-01T20:00:00.000001Z' }]) {
    assert.equal(isQueuePause(invalid, before, requested), false)
  }
  const legacy = { ...before, queue_version: 11 }
  delete legacy.resume_at
  assert.equal(isQueuePause(legacy, timed, { paused: false }), false)
})

test('paused previews retain a valid shared position and never promise a dispatch time', () => {
  const row = { status: 'queued', queue_position: 3, estimated_wait_seconds: null }
  assert.equal(queueHint(row, 'en', true), 'Queue position 3')
  assert.equal(queueHint(row, 'zh', true), '排队位置 3')
  assert.equal(queueHint({ ...row, estimated_wait_seconds: 9 }, 'zh-Hant', true), '排隊位置 3')
  assert.equal(queueHint({ ...row, queue_position: 0 }, 'en', true), '')
  assert.equal(queueHint({ ...row, status: 'running' }, 'en', true), '')
})

test('account queue snapshots and cancellation totals require safe, matching counts and versions', () => {
  assert.equal(generationQueuePath, '/api/generations/queue')
  assert.equal(cancelAllQueuedPath, '/api/generations/queue/cancel-all')
  const snapshot = { queued_count: 2, queue_version: 14 }
  const result = { cancelled_count: 2, refunded_credits: 12, queue_version: 15 }
  assert.ok(isGenerationQueue(snapshot))
  assert.ok(isQueueCancellation(result, snapshot))
  const empty = { queued_count: 0, queue_version: 0 }
  assert.ok(isGenerationQueue(empty))
  assert.ok(isQueueCancellation({ cancelled_count: 0, refunded_credits: 0, queue_version: 0 }, empty))
  for (const invalid of [undefined, null, -1, 1.5, Infinity, NaN, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isGenerationQueue({ ...snapshot, queue_version: invalid }), false)
    assert.equal(isGenerationQueue({ ...snapshot, queued_count: invalid }), false)
    assert.equal(isQueueCancellation({ ...result, refunded_credits: invalid }, snapshot), false)
  }
  for (const invalid of [null, {}, { ...result, cancelled_count: 1 }, { ...result, refunded_credits: 0 },
    { ...result, queue_version: 14 }, { ...result, queue_version: 16 }]) {
    assert.equal(isQueueCancellation(invalid, snapshot), false)
  }
})

test('batch retry validates account totals, unique replacements and exactly one version change', () => {
  assert.equal(retryFailedPath, '/api/generations/queue/retry-failed')
  const snapshot = { queue_version: 10, queued_count: 1, failed_count: 5, retryable_count: 3 }
  const result = { retried_count: 2, skipped_count: 2, failed_count: 1, queue_version: 11,
    retries: { a: 'a1', b: 'b1' } }
  assert.ok(isGenerationQueue(snapshot))
  assert.ok(isQueueRetry(result, snapshot))
  const none = { retried_count: 0, skipped_count: 2, failed_count: 3, queue_version: 10, retries: {} }
  assert.ok(isQueueRetry(none, snapshot))
  assert.equal(isQueueRetry({ ...none, queue_version: 11 }, snapshot), false)
  assert.equal(isQueueRetry(result, { queued_count: 1, queue_version: 10 }), false)
  assert.equal(isGenerationQueue({ ...snapshot, retryable_count: 6 }), false)
  assert.equal(isGenerationQueue({ queued_count: 1, queue_version: 10, failed_count: 2 }), false)
  assert.equal(isGenerationQueue({ queued_count: 1, queue_version: 10, retryable_count: 2 }), false)
  for (const invalid of [undefined, null, -1, 1.5, Infinity, NaN, '2', Number.MAX_SAFE_INTEGER + 1]) {
    for (const field of ['failed_count', 'retryable_count']) {
      assert.equal(isGenerationQueue({ ...snapshot, [field]: invalid }), false)
    }
    for (const field of ['retried_count', 'skipped_count', 'failed_count', 'queue_version']) {
      assert.equal(isQueueRetry({ ...result, [field]: invalid }, snapshot), false)
    }
  }
  for (const invalid of [null, {}, { ...result, skipped_count: 1 }, { ...result, failed_count: 2 },
    { ...result, queue_version: 10 }, { ...result, queue_version: 12 },
    { ...result, skipped_count: 1, failed_count: 2 }]) {
    assert.equal(isQueueRetry(invalid, snapshot), false)
  }
  for (const retries of [null, [], {}, { a: 'a1' }, { a: 'a1', b: 'a1' }, { a: 'b', b: 'b1' },
    { a: 'a', b: 'b1' }, { a: 'a1', b: 'a1' }, { a: null, b: 'b1' }, { 'a/': 'a1', b: 'b1' }, { a: 'a1', b: '../b1' }]) {
    assert.equal(isQueueRetry({ ...result, retries }, snapshot), false)
  }
  for (const lang of ['zh', 'zh-Hant']) {
    const fields = value => value.match(/[{][a-z]+[}]/g)?.sort() ?? []
    for (const [key, english] of Object.entries(generationHistoryCopy.en)) {
      assert.deepEqual(fields(generationHistoryCopy[lang][key]), fields(english), lang + ' ' + key)
    }
  }
})

test('priority requests need a non-negative safe queue version from history', () => {
  const row = { id, status: 'queued', revision: 1, attempts: 0,
    created_at: '2026-12-31T20:00:00Z', params: {}, queue_version: 0 }
  assert.equal(isGenerationHistory([row]), true)
  for (const queue_version of [null, undefined, NaN, Infinity, -1, 2.1, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isGenerationHistory([{ ...row, queue_version }]), false)
  }
})

test('queue hints are one-based, localized, and hidden for invalid or stale data', () => {
  const queued = { status: 'queued', queue_position: 3, estimated_wait_seconds: 7 }
  assert.equal(queueHint(queued), 'Queue position 3 · Estimated wait 7 s')
  assert.equal(queueHint(queued, 'zh'), '排队位置 3 · 预计等待 7 秒')
  assert.equal(queueHint(queued, 'zh-Hant'), '排隊位置 3 · 預計等待 7 秒')
  for (const status of ['running', 'succeeded', 'failed', 'cancelled']) {
    assert.equal(queueHint({ ...queued, status }), '')
  }
  for (const invalid of [null, undefined, NaN, Infinity, -1, 2.1, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(queueHint({ ...queued, queue_position: invalid }), '')
    assert.equal(queueHint({ ...queued, estimated_wait_seconds: invalid }), '')
  }
  assert.equal(queueHint({ ...queued, queue_position: 0 }), '')
  assert.ok(queueHint({ ...queued, estimated_wait_seconds: 0 }))
  for (const lang of ['en', 'zh', 'zh-Hant']) {
    assert.deepEqual(Object.keys(generationHistoryCopy[lang]), Object.keys(generationHistoryCopy.en))
    assert.ok(Object.values(generationHistoryCopy[lang]).every(text => text.trim()))
  }
})

test('history plain text defaults to English and resolves both Chinese locale tags', () => {
  assert.equal(generationHistoryCopy[generationLanguage('')].copyPlainText, 'Copy plain text')
  assert.equal(generationHistoryCopy[generationLanguage('')].downloadPlainText, 'Download plain text')
  for (const [tag, label, download] of [
    ['en', 'Copy plain text', 'Download plain text'],
    ['zh-CN', '复制纯文本', '下载纯文本'],
    ['zh-TW', '複製純文字', '下載純文字'],
  ]) {
    const copy = generationHistoryCopy[generationLanguage(tag)]
    assert.equal(copy.copyPlainText, label)
    assert.equal(copy.downloadPlainText, download)
  }
})

test('history HTML table defaults to English and resolves both Chinese locale tags', () => {
  assert.equal(generationHistoryCopy[generationLanguage('')].copyHTMLTable, 'Copy HTML table')
  assert.equal(generationHistoryCopy[generationLanguage('')].downloadHTMLTable, 'Download HTML table')
  for (const [tag, label, download] of [
    ['en', 'Copy HTML table', 'Download HTML table'],
    ['zh-CN', '复制 HTML 表格', '下载 HTML 表格'],
    ['zh-TW', '複製 HTML 表格', '下載 HTML 表格'],
  ]) {
    const copy = generationHistoryCopy[generationLanguage(tag)]
    assert.equal(copy.copyHTMLTable, label)
    assert.equal(copy.downloadHTMLTable, download)
  }
})

test('history compact JSON defaults to English and resolves both Chinese locale tags', () => {
  for (const [tag, label] of [
    ['', 'Copy compact JSON'], ['unknown', 'Copy compact JSON'], ['en', 'Copy compact JSON'],
    ['zh-CN', '复制紧凑 JSON'], ['zh-TW', '複製精簡 JSON'],
  ]) {
    assert.equal(generationHistoryCopy[generationLanguage(tag)].copyCompactJSON, label)
  }
})

test('history compact JSON download defaults to English and resolves both Chinese locale tags', () => {
  for (const [tag, label] of [
    ['', 'Download compact JSON'], ['unknown', 'Download compact JSON'], ['en', 'Download compact JSON'],
    ['zh-CN', '下载紧凑 JSON'], ['zh-TW', '下載精簡 JSON'],
  ]) {
    assert.equal(generationHistoryCopy[generationLanguage(tag)].downloadCompactJSON, label)
  }
})

test('headerless CSV rows copy defaults to English and resolves both Chinese locale tags', () => {
  for (const [tag, label] of [
    ['', 'Copy CSV rows without header'], ['unknown', 'Copy CSV rows without header'], ['en', 'Copy CSV rows without header'],
    ['zh-CN', '复制无表头 CSV 行'], ['zh-TW', '複製無表頭 CSV 行'],
  ]) {
    assert.equal(generationHistoryCopy[generationLanguage(tag)].copyCSVRows, label)
  }
})

test('history downloads use English by default and resolve both Chinese locale tags', () => {
  assert.equal(generationHistoryCopy[generationLanguage('')].downloadJSON, 'Download JSON')
  assert.equal(generationHistoryCopy[generationLanguage('')].downloadMarkdown, 'Download Markdown')
  for (const [tag, label] of [['zh-CN', '下载 JSON'], ['zh-TW', '下載 JSON']]) {
    assert.equal(generationHistoryCopy[tag], generationHistoryCopy[generationLanguage(tag)])
    assert.equal(generationHistoryCopy[tag].downloadJSON, label)
  }
  assert.equal(generationHistoryCopy[generationLanguage('zh-CN')].downloadMarkdown, '下载 Markdown')
  assert.equal(generationHistoryCopy[generationLanguage('zh-TW')].downloadMarkdown, '下載 Markdown')
})

test('cancelled snapshots support explicit resubmission and stay terminal across SSE reconnects', async () => {
  const cancelled = { id, status: 'cancelled', revision: 2, attempts: 1, error_code: null, queue_version: 3,
    params: {}, created_at: '2026-12-31T20:00:00Z', queue_position: null, estimated_wait_seconds: null }
  assert.equal(cancelGenerationPath(id), `/api/generations/${id}/cancel`)
  assert.equal(generationHistoryStatus('cancelled'), 'Cancelled')
  assert.equal(generationHistoryStatus('cancelled', 'zh-Hant'), '已取消')
  assert.deepEqual(generationPayload(draft, cancelled), { draft_id: draft.id, revision: 2, provider_profile: 'balanced', retry_of: id })
  assert.equal(isGenerationHistory([cancelled]), true)
  for (const bad of [{ attempts: -1 }, { revision: 0 }, { id: '../other' }, { params: null },
    { params: { sections: [] } }, { created_at: 'not-a-date' }]) {
    assert.equal(isGenerationHistory([{ ...cancelled, ...bad }]), false)
  }
  const seen = []
  const stream = frame('cancelled', 0, 'other') + frame('queued', 1) + frame('cancelled', 1)
  const final = await followGeneration(async path => {
    if (path.endsWith('/events')) return bytes(stream, 3)
    assert.equal(path, `/api/generations/${id}`)
    return cancelled
  }, id, new AbortController().signal, event => seen.push(event.status))
  assert.deepEqual(seen, ['queued'])
  assert.equal(final, cancelled)
  assert.equal(applyProgress(cancelled, { status: 'running', attempts: 2 }), cancelled)
})

test('a delayed snapshot cannot reverse a confirmed move, but a new estimate can use the same version', () => {
  const before = { id, status: 'queued', attempts: 0, queue_position: 3, estimated_wait_seconds: 4, queue_version: 8 }
  const moved = { ...before, queue_position: 1, estimated_wait_seconds: 2, queue_version: 9 }
  const refreshed = { ...moved, estimated_wait_seconds: 1 }
  assert.equal(applyProgress(before, moved), moved)
  assert.equal(applyProgress(moved, before), moved)
  assert.equal(applyProgress(moved, refreshed), refreshed)
})

test('older stream frames and unrelated history rows cannot rewind a claim or queued retry', () => {
  const first = { id, status: 'queued', attempts: 0, queue_position: 4, estimated_wait_seconds: 4 }
  const claim = applyProgress(first, { status: 'running', attempts: 1, error_code: null })
  assert.equal(claim.status, 'running')
  assert.equal(claim.queue_position, null)
  assert.equal(claim.estimated_wait_seconds, null)
  assert.equal(applyProgress(claim, first), claim)
  const backoff = { ...first, attempts: 1, queue_position: 2, error_code: 'provider_timeout' }
  assert.equal(applyProgress(claim, backoff), backoff)
  assert.equal(applyProgress(backoff, claim), backoff)
  assert.equal(applyProgress(backoff, { ...backoff, id: 'other', status: 'succeeded' }), backoff)
  const next = applyProgress(backoff, { status: 'running', attempts: 2, error_code: null })
  assert.equal(next.error_code, null)
  assert.equal(next.status, 'running')
  assert.equal(applyProgress(next, backoff), next)
})

test('simulated provider failure flag only applies to a fresh submission and errors use known translations', () => {
  const body = { draft_id: draft.id, revision: 2, provider_profile: 'balanced' }
  assert.deepEqual(generationPayload(draft, undefined, true), { ...body, simulate_failure: true })
  for (const status of ['failed', 'cancelled']) {
    assert.deepEqual(generationPayload(draft, { id, status }, true), { ...body, retry_of: id })
  }
  for (const [lang, label] of [['en', 'Simulated failure'], ['zh', '模拟失败'], ['zh-Hant', '模擬失敗']]) {
    assert.ok(previewNotice({ mock: true, error_code: 'simulated_failure' }, lang).error.includes(label))
    assert.equal(previewNotice({ mock: true, error_code: 'unknown' }, lang).error, '')
  }
})

test('simulated provider rejects invalid attempts and mismatched revision progress', () => {
  const current = { id, status: 'running', attempts: 1, revision: 2, queue_version: 6 }
  for (const attempts of [undefined, '2', NaN, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(applyProgress(current, { status: 'queued', attempts }), current)
  }
  const completed = { ...current, status: 'succeeded', version_number: 9 }
  assert.equal(applyProgress(current, { ...completed, revision: 3 }), current)
  for (const version_number of [undefined, null, 0, -1, '1', 1.5, Infinity]) {
    assert.equal(applyProgress(current, { ...completed, version_number }), current)
  }
  assert.equal(applyProgress(current, completed), completed)
})

test('simulated provider rejects contradictory job, status or attempt details after an event', async () => {
  const done = { id, status: 'succeeded', attempts: 2, version_number: 5 }
  for (const mismatch of [{ id: 'unrelated' }, { status: 'failed' }, { attempts: 1 }, { attempts: 3 }, { attempts: undefined }]) {
    const api = async path => path.endsWith('/events') ? bytes(frame('succeeded', 2), 8) : { ...done, ...mismatch }
    await assert.rejects(followGeneration(api, id, new AbortController().signal, assert.fail),
      /does not match the terminal event/)
  }
})

test('preview stages survive stale SSE, snapshots and reconnect but reset on the next attempt', () => {
  const claim = { id, revision: 1, mock: true, status: 'running', attempts: 1, queue_version: 1 }
  const step = stage => ({ status: 'running', attempts: 1, stage })
  const preparing = applyProgress(claim, step('preparing'))
  const rendering = applyProgress(preparing, step('rendering'))
  const saving = applyProgress(rendering, step('saving'))
  assert.equal(preparing.stage, 'preparing')
  assert.ok(previewProgress(preparing) < previewProgress(rendering))
  assert.ok(previewProgress(rendering) < previewProgress(saving))
  assert.equal(applyProgress(saving, step('unrecognized')), saving)
  assert.equal(applyProgress(saving, step('preparing')), saving)
  assert.equal(applyProgress(saving, claim).stage, 'saving')
  assert.equal(applyProgress(saving, { ...claim, queue_version: 2 }).queue_version, 2)
  const backoff = applyProgress(saving, { status: 'queued', attempts: 1, error_code: 'timeout' })
  assert.equal(backoff.stage, undefined)
  assert.equal(applyProgress(backoff, step('saving')), backoff)
  assert.equal(applyProgress(saving, { status: 'running', attempts: 2 }).stage, undefined)
  assert.equal(applyProgress(saving, { status: 'running', attempts: 2, stage: 'preparing' }).stage, 'preparing')
  for (const status of ['failed', 'cancelled']) {
    const done = applyProgress(saving, { ...claim, status })
    assert.equal(done.stage, undefined)
    assert.equal(applyProgress(done, step('saving')), done)
  }
})

test('preview stages replay only matching terminal events, with contiguous cursors and public fields', async () => {
  const job = { id, revision: 1, mock: true, status: 'failed', attempts: 1, queue_version: 1 }
  const wire = (sequence, status, stage, job_id = id) => 'event: job\r\ndata: ' + JSON.stringify({
    job_id, sequence, status, stage, attempts: status === 'queued' ? 0 : 1, params: { title: 'omit' }, id: 'other',
  }) + '\r\n\r\n'
  const read = (frames, item = job) => readPreviewEvents(async (url, options) => {
    assert.equal(url, '/api/jobs/' + id + '/events')
    assert.equal(options.method, undefined)
    return bytes(frames, 2)
  }, item, new AbortController().signal)
  const start = wire(1, 'queued') + wire(2, 'running')
  const frames = start + wire(3, 'running', 'preparing') + wire(4, 'failed')
  const events = await read(wire(1, 'running', 'saving', 'foreign') + frames)
  assert.deepEqual(events[2], { status: 'running', attempts: 1, stage: 'preparing', error_code: null })
  assert.equal((await read(start + wire(3, 'failed'))).length, 3)
  for (const bad of [start, start + wire(4, 'failed'), start + wire(2, 'failed'), start + wire(3, 'cancelled')]) {
    await assert.rejects(read(bad), TypeError)
  }
  await assert.rejects(read(frames, { ...job, mock: false }), TypeError)
  await assert.rejects(read(frames, { ...job, status: 'running' }), TypeError)
})

test('automatic recovery survives a same-attempt history poll without route metadata', () => {
  const initial = {
    id: 'simulated', revision: 2, mock: true, status: 'running', attempts: 1,
    error_code: null, queue_version: 4, queue_position: null, estimated_wait_seconds: null,
  }
  const decision = {
    provider: 'mock_a', next_provider: 'mock_b', retryable: true, backoff_seconds: 1, max_attempts: 3,
  }
  const retry = applyProgress(initial, {
    status: 'queued', attempts: 1, error_code: 'provider_unavailable', recovery: decision,
  })
  assert.deepEqual(retry.recovery, decision)
  // A compatible history response can update position and omit the optional
  // recovery field while the event stream is still waiting for the next claim.
  const poll = {
    ...initial, status: 'queued', error_code: 'provider_unavailable',
    queue_version: 5, queue_position: 4, estimated_wait_seconds: 7,
  }
  const refreshed = applyProgress(retry, poll)
  assert.equal(refreshed.queue_position, 4)
  assert.equal(refreshed.estimated_wait_seconds, 7)
  assert.deepEqual(refreshed.recovery, decision, 'The confirmed A → B switch should stay visible during backoff')
  assert.equal(poll.recovery, undefined)
  assert.equal(applyProgress(retry, { ...poll, error_code: 'provider_pending' }).recovery, undefined)
  const updated = { ...decision, next_provider: 'mock_a' }
  assert.deepEqual(applyProgress(retry, { ...poll, recovery: updated }).recovery, updated)
  const second = { ...initial, attempts: 2, queue_version: 6 }
  assert.equal(applyProgress(refreshed, second).recovery, undefined)
  const active = { ...decision, provider: 'mock_b', next_provider: null, retryable: null, backoff_seconds: 0 }
  const rendering = applyProgress(second, { status: 'running', attempts: 2, stage: 'rendering', error_code: null, recovery: active })
  const snapshot = applyProgress(rendering, second)
  assert.equal(snapshot.stage, 'rendering')
  assert.deepEqual(snapshot.recovery, active)
  assert.equal(applyProgress(snapshot, { ...second, status: 'cancelled' }).recovery, undefined)
  assert.equal(applyProgress(snapshot, { ...second, status: 'queued', error_code: 'provider_pending' }).recovery, undefined)
})
