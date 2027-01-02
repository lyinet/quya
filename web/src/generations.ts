import type { RequestApi, ServerTimeSample } from './WorkspaceApi'
import type { Draft } from './drafts'
import type { DraftReuse } from './reuse'

export const providerProfiles = ['fast', 'balanced', 'high_quality'] as const
export type ProviderProfile = typeof providerProfiles[number]
export const profileSeconds = { fast: 0.5, balanced: 1, high_quality: 2 } as const

export function providerProfile(value: unknown): ProviderProfile {
  return providerProfiles.find(profile => profile === value) ?? 'balanced'
}

export const generationStatuses = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const

const previewStages = ['preparing', 'rendering', 'saving'] as const

const mockRoutes = ['mock_a', 'mock_b', 'mock_c'] as const
type MockRoute = typeof mockRoutes[number]
export const recoveryScenarios = ['retry_once', 'failover', 'exhaust'] as const
export type RecoveryScenario = typeof recoveryScenarios[number]

interface Recovery {
  provider: MockRoute
  next_provider: MockRoute | null
  retryable: boolean | null
  backoff_seconds: number
  max_attempts: number
}

export type Progress = {
  stage?: typeof previewStages[number]
  recovery?: Recovery
  status: typeof generationStatuses[number]
  attempts: number
  error_code: string | null
}

// Treat recovery metadata as optional on older servers. Only project public
// fields from a coherent decision, never arbitrary labels from an SSE frame.
export function previewRecovery(event: Progress): Recovery | undefined {
  if (!event.recovery || event.status === 'cancelled') return
  const { provider, next_provider, retryable, backoff_seconds, max_attempts } = event.recovery
  const current = mockRoutes.indexOf(provider)
  if (current < 0 || !Number.isSafeInteger(max_attempts) || max_attempts < 1 ||
      !Number.isSafeInteger(event.attempts) || event.attempts < 1 || event.attempts > max_attempts) return
  if (event.status === 'queued') {
    if (retryable !== true || !next_provider || event.attempts >= max_attempts ||
        !Number.isSafeInteger(backoff_seconds) || backoff_seconds < 1 ||
        !mockRoutes.includes(next_provider) ||
        (next_provider !== provider && mockRoutes.indexOf(next_provider) !== current + 1)) return
  } else {
    if (next_provider !== null || backoff_seconds !== 0) return
    if (event.status === 'failed' ? typeof retryable !== 'boolean' : retryable !== null) return
  }
  return { provider, next_provider, retryable, backoff_seconds, max_attempts }
}

export interface Generation extends Progress {
  id: string
  revision: number
  // Older preview servers omit the entire task projection.
  source_draft_id?: string
  snapshot_revision?: number | null
  attached_version_id?: string | null
  progress_percent?: number
  mock: boolean
  mock_reason: string | null
  provider_profile?: ProviderProfile
  provider_profile_copy?: number
  provider_profile_name?: string
  cost_credits: number
  queue_position: number | null
  estimated_wait_seconds: number | null
  queue_version: number
  version_id: string | null
  version_number: number | null
  audio_url: string | null
}

export interface GenerationHistory extends Generation {
  params: Record<string, unknown>
  created_at: string
}

type QueuedPreview = {
  id: string, song_title: string, revision: number, queue_position: number, estimated_wait_seconds: number | null,
}
export type GenerationQueue = {
  queued_count: number, queue_version: number,
  items?: QueuedPreview[],
  // Older servers omit pause support or supply cancellation counts only.
  paused?: boolean,
  // Missing on S29. Null means there is no scheduled resume.
  resume_at?: string | null,
  failed_count?: number, retryable_count?: number,
}
export type QueuePause = { paused: boolean, resume_at?: string | null }
export type QueueRetry = {
  retried_count: number, skipped_count: number, failed_count: number,
  queue_version: number, retries: Record<string, string>,
}
export type QueueCancellation = { cancelled_count: number, refunded_credits: number, queue_version: number }
export const generationQueuePath = '/api/generations/queue'
export const queuePausePath = `${generationQueuePath}/pause`
export const cancelAllQueuedPath = `${generationQueuePath}/cancel-all`
export const retryFailedPath = `${generationQueuePath}/retry-failed`

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

// Reject normalized invalid dates and nonexistent local times (e.g. a DST gap).
export function localResumeTime(input: string, now: number): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return
  const date = new Date(input)
  if (!Number.isFinite(date.getTime()) || date.getTime() <= now) return
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  if (local.toISOString().slice(0, 16) !== input) return
  const utc = date.toISOString()
  if (utc.length === 24) return utc
}

// PostgreSQL returns UTC with up to six fractional digits. A queue may remain
// paused past the deadline until a worker commits, regardless of the Web clock.
function isResumeTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19)
}

function sameResumeTime(a?: string | null, b?: string | null) {
  if (a == null || b == null) return a == null && b == null
  // RFC 3339 serialization may trim trailing fractional zeros.
  const trim = (time: string) => time.replace(/(\.\d*?)0+Z$/, '$1Z').replace('.Z', 'Z')
  return trim(a) === trim(b)
}

// Map UTC deadlines onto one monotonic timeline for this panel. Sample the
// device clock only once. A trusted first HTTP Date can correct either skew,
// then second-resolution headers must never extend an unchanged countdown.
export function createQueueClock() {
  let origin = Date.now() - performance.now()
  let synced = false
  return {
    sync({ utc, receivedAt }: ServerTimeSample) {
      const offset = utc - receivedAt
      if (!Number.isFinite(offset)) return
      origin = synced ? Math.max(origin, offset) : offset
      synced = true
    },
    now: () => origin + performance.now(),
    deadline: (resumeAt?: string | null) => resumeAt ? Date.parse(resumeAt) - origin : undefined,
  }
}

function validQueueItems(items: unknown, count: number, paused: unknown) {
  if (!Array.isArray(items) || items.length !== count || typeof paused !== 'boolean') return false
  const ids = new Set<string>()
  let previous = 0
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !/^[a-z0-9_-]+$/i.test(item.id) || ids.has(item.id) ||
      typeof item.song_title !== 'string' || !item.song_title.trim() ||
      !nonNegativeInteger(item.revision) || !item.revision ||
      !nonNegativeInteger(item.queue_position) || item.queue_position <= previous ||
      (paused ? item.estimated_wait_seconds !== null : !nonNegativeInteger(item.estimated_wait_seconds))) return false
    ids.add(item.id)
    previous = item.queue_position
  }
  return true
}

export function isGenerationQueue(value: unknown): value is GenerationQueue {
  return !!value && typeof value === 'object' &&
    'queued_count' in value && nonNegativeInteger(value.queued_count) &&
    (!('items' in value) || ('paused' in value && validQueueItems(value.items, value.queued_count, value.paused))) &&
    (!('paused' in value) || typeof value.paused === 'boolean') &&
    (!('resume_at' in value) || ('paused' in value &&
      (value.resume_at === null || (value.paused === true && isResumeTime(value.resume_at))))) &&
    'queue_version' in value && nonNegativeInteger(value.queue_version) &&
    // Only the pre-retry API can omit both counters. A pause receipt must
    // include them so we can prove the switch did not change eligibility.
    (!('paused' in value || 'failed_count' in value || 'retryable_count' in value) ||
      ('failed_count' in value && nonNegativeInteger(value.failed_count) &&
       'retryable_count' in value && nonNegativeInteger(value.retryable_count) &&
       value.retryable_count <= value.failed_count))
}

// A switch changes only the dispatch state. The response is the snapshot
// taken under the same queue lock, before the worker can claim another job.
export function isQueuePause(value: unknown, snapshot: GenerationQueue,
  change: QueuePause = { paused: !snapshot.paused }): value is GenerationQueue {
  const changed = change.paused !== snapshot.paused || !sameResumeTime(change.resume_at, snapshot.resume_at)
  return typeof snapshot.paused === 'boolean' && isGenerationQueue(value) &&
    value.paused === change.paused && sameResumeTime(value.resume_at, change.resume_at) &&
    (snapshot.resume_at === undefined || value.resume_at !== undefined) &&
    (!snapshot.items || snapshot.items.every((item, index) => item.id === value.items?.[index]?.id &&
      item.queue_position === value.items[index].queue_position)) &&
    value.queue_version === snapshot.queue_version + Number(changed) &&
    value.queued_count === snapshot.queued_count && value.failed_count === snapshot.failed_count &&
    value.retryable_count === snapshot.retryable_count
}

export function isQueueRetry(value: unknown, snapshot: GenerationQueue): value is QueueRetry {
  const { failed_count: total, retryable_count: eligible } = snapshot
  if (total === undefined || eligible === undefined || !value || typeof value !== 'object' ||
    !('retried_count' in value) || !nonNegativeInteger(value.retried_count) ||
    !('failed_count' in value) || !nonNegativeInteger(value.failed_count) ||
    !('skipped_count' in value) || value.skipped_count !== total - eligible ||
    value.retried_count + value.failed_count !== eligible ||
    !('queue_version' in value) || !nonNegativeInteger(value.queue_version) ||
    value.queue_version !== snapshot.queue_version + (value.retried_count > 0 ? 1 : 0) ||
    !('retries' in value) || !value.retries || typeof value.retries !== 'object' ||
    Array.isArray(value.retries)) return false
  const entries = Object.entries(value.retries)
  const ids = new Set<string>()
  for (const [source, next] of entries) {
    if (!/^[a-z0-9_-]+$/i.test(source) || typeof next !== 'string' || !/^[a-z0-9_-]+$/i.test(next) ||
      source === next || Object.hasOwn(value.retries, next) || ids.has(next)) return false
    ids.add(next)
  }
  return entries.length === value.retried_count
}

export function isQueueCancellation(value: unknown, snapshot: GenerationQueue): value is QueueCancellation {
  if (!value || typeof value !== 'object') return false
  const count = snapshot.queued_count
  return 'cancelled_count' in value && value.cancelled_count === count &&
    'refunded_credits' in value && nonNegativeInteger(value.refunded_credits) &&
    (count === 0 ? value.refunded_credits === 0 : value.refunded_credits > 0) &&
    'queue_version' in value && nonNegativeInteger(value.queue_version) &&
    value.queue_version === snapshot.queue_version + (count === 0 ? 0 : 1)
}

export const generationHistoryLanguages = ['en', 'zh', 'zh-TW'] as const
export type GenerationHistoryLanguage = keyof typeof historyTranslations

// The queue, audio player and version tree share the original zh and zh-Hant keys.
export function generationLanguage(value: string): GenerationHistoryLanguage {
  if (value === 'zh-TW' || value === 'zh-Hant') return 'zh-Hant'
  return value === 'zh' || value === 'zh-CN' ? 'zh' : 'en'
}

const historyTranslations = {
  en: {
    language: 'Queue and history language', name: 'English', title: 'Generation history',
    searchHistory: 'Search history by title or prompt', clearHistorySearch: 'Clear history search',
    sortHistory: 'Sort history', newestFirst: 'Newest first', oldestFirst: 'Oldest first', titleAZ: 'Title A–Z',
    copyJSON: 'Copy JSON', copyingJSON: 'Copying…', jsonCopied: 'JSON copied',
    copyCompactJSON: 'Copy compact JSON', copyingCompactJSON: 'Copying compact JSON…', compactJSONCopied: 'Compact JSON copied',
    copyPlainText: 'Copy plain text', copyingPlainText: 'Copying plain text…', plainTextCopied: 'Plain text copied',
    copyMarkdown: 'Copy Markdown', copyingMarkdown: 'Copying Markdown…', markdownCopied: 'Markdown copied',
    copyMarkdownTable: 'Copy Markdown table', copyingMarkdownTable: 'Copying Markdown table…',
    markdownTableCopied: 'Markdown table copied',
    copyHTMLTable: 'Copy HTML table', copyingHTMLTable: 'Copying HTML table…', htmlTableCopied: 'HTML table copied',
    copyTSV: 'Copy TSV', copyingTSV: 'Copying TSV…', tsvCopied: 'TSV copied',
    copyCSV: 'Copy CSV', copyingCSV: 'Copying CSV…', csvCopied: 'CSV copied',
    copyCSVRows: 'Copy CSV rows without header', copyingCSVRows: 'Copying CSV rows without header…', csvRowsCopied: 'CSV rows copied',
    downloadJSON: 'Download JSON', jsonDownloadStarted: 'JSON download started',
    downloadJSONFailed: 'Could not start the JSON download. Check browser permissions and try again.',
    downloadCompactJSON: 'Download compact JSON', compactJSONDownloadStarted: 'Compact JSON download started',
    downloadCompactJSONFailed: 'Could not start the compact JSON download. Check browser permissions and try again.',
    downloadPlainText: 'Download plain text', plainTextDownloadStarted: 'Plain text download started',
    downloadPlainTextFailed: 'Could not start the plain text download. Check browser permissions and try again.',
    downloadMarkdown: 'Download Markdown', markdownDownloadStarted: 'Markdown download started',
    markdownDownloadFailed: 'Could not start the Markdown download. Check browser permissions and try again.',
    downloadCSV: 'Download CSV', csvDownloadStarted: 'CSV download started',
    downloadCSVFailed: 'Could not start the CSV download. Check browser permissions and try again.',
    downloadTSV: 'Download TSV', tsvDownloadStarted: 'TSV download started',
    downloadTSVFailed: 'Could not start the TSV download. Check browser permissions and try again.',
    downloadMarkdownTable: 'Download Markdown table', markdownTableDownloadStarted: 'Markdown table download started',
    markdownTableDownloadFailed: 'Could not start the Markdown table download. Check browser permissions and try again.',
    downloadHTMLTable: 'Download HTML table', htmlTableDownloadStarted: 'HTML table download started',
    downloadHTMLTableFailed: 'Could not start the HTML table download. Check browser permissions and try again.',
    downloadEmpty: 'No history to download.', downloadNoMatches: 'No matching jobs to download.',
    nothingToCopy: 'Nothing to copy. Clipboard unchanged.',
    copyEmpty: 'No history to copy. Clipboard unchanged.',
    copyNoMatches: 'No matching jobs to copy. Clipboard unchanged.',
    copyJSONFailed: 'Could not copy JSON. Check clipboard access and try again.',
    copyCompactJSONFailed: 'Could not copy compact JSON. Check clipboard access and try again.',
    copyPlainTextFailed: 'Could not copy plain text. Check clipboard access and try again.',
    copyMarkdownFailed: 'Could not copy Markdown. Check clipboard access and try again.',
    copyMarkdownTableFailed: 'Could not copy Markdown table. Check clipboard access and try again.',
    copyHTMLTableFailed: 'Could not copy HTML table. Check clipboard access and try again.',
    copyTSVFailed: 'Could not copy TSV. Check clipboard access and try again.',
    copyCSVFailed: 'Could not copy CSV. Check clipboard access and try again.',
    copyCSVRowsFailed: 'Could not copy CSV rows without header. Check clipboard access and try again.',
    matchingJobs: 'Matching jobs', noHistoryMatches: 'No jobs match your search.',
    noMatchesInStatus: 'No matching jobs have this status. Choose “All” to see the search results.',
    filterStatus: 'Filter this song’s jobs by status', allStatuses: 'All',
    filterDate: 'Creation date (local time)', allDates: 'All dates', today: 'Today',
    last7Days: 'Last 7 days', last30Days: 'Last 30 days', older: 'Older',
    noDateMatches: 'No jobs match this date range and the other filters. Choose “All dates” or clear the history filters.',
    filterProvider: 'Provider', allProviders: 'All providers', filterModel: 'Model', allModels: 'All models',
    clearHistoryFilters: 'Clear history filters', noFilterMatches: 'No jobs match these filters.',
    noMatches: 'No jobs match this status. Choose “All” to see every job for this song.',
    empty: 'No saved generations for this song yet.',
    loading: 'Loading generation history…',
    failed: 'Generation history could not be loaded.',
    checkOlder: 'Use “Retry history” to check older records.',
    retry: 'Retry history',
    retryNeedsHistory: 'Batch retry is unavailable. “Retry history” only reloads records and never submits jobs.',
    revision: 'Revision',
    profileChoice: 'Provider profile for new previews', taskProfile: 'Task profile',
    searchCopies: 'Search copies by name', clearCopySearch: 'Clear search', matchingCopies: 'Matching copies',
    filterCopies: 'Filter copies by status', defaultOnly: 'Default only', selectedOnly: 'Selected only',
    sortCopies: 'Sort copies', originalOrder: 'Original order', nameAZ: 'Name A–Z',
    defaultAndSelectedFirst: 'Default and selected first',
    clearCopyFilters: 'Clear filters', outsideCopyFilters: 'Outside filtered results',
    noFilteredCopies: 'No copies match these filters. Clear filters to see all copies.',
    noSavedCopies: 'No saved copies yet.', noMatchingCopies: 'No copies match your search.',
    outsideCopySearch: 'Outside search results',
    defaultProfile: 'Default', setDefaultProfile: 'Set as default', settingDefaultProfile: 'Setting default…',
    defaultProfileSaved: 'New previews will use “{name}” unless you choose another profile.',
    defaultProfileFailed: 'Could not confirm the default. Reload copies to check which profile is marked as default.',
    deleteDefaultNotice: 'Deleting this copy will leave your account without a default profile.',
    duplicateProfile: 'Duplicate profile', duplicatingProfile: 'Duplicating…',
    renameProfile: 'Rename copy', profileLabel: 'Copy name', saveProfile: 'Save name', cancelRename: 'Cancel',
    renamingProfile: 'Saving name…', profileRenamed: 'Renamed to {name}.',
    profileNameHint: 'Use 1–40 characters. Names are case-sensitive and must be unique across your copies.',
    invalidProfileName: 'Enter 1–40 characters on one line after trimming spaces.',
    profileNameTaken: 'This name is taken or reserved. Choose a different name.',
    renameFailed: 'Could not confirm the new name. Reload copies to check what was saved.',
    deleteProfile: 'Delete copy', confirmDeleteProfile: 'Confirm deletion', cancelDeleteProfile: 'Cancel',
    deleteProfilePrompt: 'Permanently delete “{name}”? Submitted previews and their history will keep this profile.',
    deletingProfile: 'Deleting…', profileDeleted: 'Deleted “{name}”.',
    deleteProfileFailed: 'Could not confirm deletion. Reload copies to check whether the copy is still available.',
    profileCopyMissing: 'This copy was not found in your account. Reload copies to update the list.',
    copySuffix: ' (copy)', numberedCopySuffix: ' (copy {number})',
    profileCreated: 'Created {name}.', duplicateFailed: 'Could not confirm the copy. Reload copies before trying again.',
    loadingCopies: 'Loading saved copies…',
    copiesFailed: 'Saved copies are unavailable. You can still use a built-in profile.',
    reloadCopies: 'Reload copies',
    reloadCopiesFailed: 'Could not reload copies. Results and counts use the last confirmed list.',
    fast: 'Fast', balanced: 'Balanced', high_quality: 'High quality',
    profileHint: 'Simulated processing takes {seconds} s. Retries and replays keep the original profile.',
    simulation: 'Simulated provider', preview: 'Music preview', generate: 'Generate preview',
    testTone: 'One-second test tone · 5 credits', simulateFailure: 'Simulate one failure',
    saveEdits: 'Save your edits to preview the new revision.', submitting: 'Submitting…',
    loadingAudio: 'Loading audio…', reloadAudio: 'Reload audio',
    missingVersion: 'The saved version could not be confirmed. Reopen this draft to check.',
    deletedVersion: 'This preview version was deleted. The generation record is still available.',
    preparing: 'Preparing the saved revision', rendering: 'Generating the test tone', saving: 'Saving the WAV preview',
    cancelPreview: 'Cancel this preview', showEvents: 'Show progress events', hideEvents: 'Hide progress events',
    loadingEvents: 'Loading progress events…', eventsFailed: 'Unable to load progress events.', reloadEvents: 'Reload events',
    attempt: 'Attempt {number}',
    progress: 'Preview progress', saved: 'V{version} saved · {credits} credits charged',
    parameters: 'Captured parameters',
    replay: 'Replay parameters',
    replaying: 'Replaying…',
    queuePosition: 'Queue position', estimatedWait: 'Estimated wait', seconds: 's',
    positionPending: 'Waiting for an updated queue position…',
    lastConfirmed: 'Last confirmed',
    moveUp: 'Move up', moveDown: 'Move down', moveTop: 'Move to top', moving: 'Moving…',
    priorityConflict: 'The queue changed. Refreshing the list before you try again.',
    pauseSwitch: 'Queue pause', pauseQueue: 'Pause my queue', resumeQueue: 'Resume my queue',
    resumeChoice: 'Resume', resumeManual: 'Manually', resumeHour: 'In 1 hour', resumeCustom: 'Choose date and time',
    resumeLocal: 'Local date and time', resumeScheduled: 'As scheduled', resumeAt: 'Scheduled to resume at',
    resumeRemaining: '{minutes} min {seconds} s left', resumeSoon: 'Less than 1 minute left',
    resumeDue: 'Waiting for the server to confirm resumption…',
    queueOverview: 'My queue', queueCount: '{count} queued',
    queuePriority: 'Queue priority', raisePriority: 'Raise priority', lowerPriority: 'Lower priority',
    priorityHint: 'Swap places with your previous or next job across songs. Waits use the average duration of up to 20 recent successful previews.',
    priorityMissing: 'This job is unavailable in your queue. Refreshing the list.',
    setResume: 'Set resume time', clearResume: 'Remove timer and stay paused',
    invalidResume: 'Choose a future date and time in your local time zone.',
    queueActive: 'My queue is active across all songs.',
    queuePaused: 'My queue is paused across all songs. New jobs will wait. Running jobs will continue.',
    pausedJob: 'Queued · Paused', changingQueue: 'Updating queue…',
    pauseFailed: 'Could not confirm the change. Check the queue status before trying again.',
    queueScope: 'Across all my songs · {count} queued. Running jobs will continue.',
    cancelAll: 'Cancel all my queued jobs', cancellingAll: 'Cancelling queued jobs…',
    bulkResult: 'Cancelled {count} · Refunded {credits} credits',
    bulkFailed: 'Could not confirm cancellation. Check your queue and credit history before trying again.',
    retryScope: 'Across all my songs · {total} failed · {count} to retry. Each new job reserves 5 credits.',
    retryAll: 'Retry all my failed jobs', retryingAll: 'Retrying failed jobs…',
    retryResult: 'Queued {count} · Skipped {skipped} · Failed to queue {failed}.',
    retryFailed: 'Could not confirm retries. Check your queue and credit history before trying again.',
    retryUnavailable: 'All failed previews already have a newer attempt.',
    retryAdvice: 'Check your available credits and credit history before trying again.',
    awaitingRetry: 'Waiting for the new preview in generation history.',
    queueFailed: 'Could not load your queue.', refreshQueue: 'Refresh queue',
    queueEmpty: 'No queued jobs across your songs.',
    cancel: 'Cancel queued job', cancelRunning: 'Cancel running job', cancelling: 'Cancelling…', cancelled: 'Cancelled',
    waitingRetry: 'Waiting to retry…', reconnect: 'Reconnect to progress',
    failureRefund: 'Generation failed. Your credits were returned.',
    refunded: 'Cancelled. Your 5 credits were returned.',
    retryGeneration: 'Retry generation', retrying: 'Retrying…', resubmit: 'Generate again',
    notQueued: 'This job has already left the queue. Check its latest status.',
    actionFailed: 'Could not confirm the change. Check the job status before trying again.',
    insufficient: 'You need 5 available credits to generate a preview.',
    queued: 'Queued',
    running: 'Generating',
    succeeded: 'Completed',
    failedStatus: 'Failed',
    unavailable: 'Unavailable',
  },
  zh: {
    language: '队列与生成历史语言', name: '简体中文', title: '生成历史',
    searchHistory: '按标题或提示词搜索历史', clearHistorySearch: '清空历史搜索',
    sortHistory: '历史排序', newestFirst: '最新优先', oldestFirst: '最早优先', titleAZ: '标题 A–Z',
    copyJSON: '复制 JSON', copyingJSON: '正在复制…', jsonCopied: '已复制 JSON',
    copyCompactJSON: '复制紧凑 JSON', copyingCompactJSON: '正在复制紧凑 JSON…', compactJSONCopied: '已复制紧凑 JSON',
    copyPlainText: '复制纯文本', copyingPlainText: '正在复制纯文本…', plainTextCopied: '已复制纯文本',
    copyMarkdown: '复制 Markdown', copyingMarkdown: '正在复制 Markdown…', markdownCopied: '已复制 Markdown',
    copyMarkdownTable: '复制 Markdown 表格', copyingMarkdownTable: '正在复制 Markdown 表格…',
    markdownTableCopied: '已复制 Markdown 表格',
    copyHTMLTable: '复制 HTML 表格', copyingHTMLTable: '正在复制 HTML 表格…', htmlTableCopied: '已复制 HTML 表格',
    copyTSV: '复制 TSV', copyingTSV: '正在复制 TSV…', tsvCopied: '已复制 TSV',
    copyCSV: '复制 CSV', copyingCSV: '正在复制 CSV…', csvCopied: '已复制 CSV',
    copyCSVRows: '复制无表头 CSV 行', copyingCSVRows: '正在复制无表头 CSV 行…', csvRowsCopied: '已复制 CSV 行',
    downloadJSON: '下载 JSON', jsonDownloadStarted: '已开始下载 JSON',
    downloadJSONFailed: '无法开始下载 JSON，请检查浏览器权限后重试。',
    downloadCompactJSON: '下载紧凑 JSON', compactJSONDownloadStarted: '已开始下载紧凑 JSON',
    downloadCompactJSONFailed: '无法开始下载紧凑 JSON，请检查浏览器权限后重试。',
    downloadPlainText: '下载纯文本', plainTextDownloadStarted: '已开始下载纯文本',
    downloadPlainTextFailed: '无法开始下载纯文本，请检查浏览器权限后重试。',
    downloadMarkdown: '下载 Markdown', markdownDownloadStarted: '已开始下载 Markdown',
    markdownDownloadFailed: '无法开始下载 Markdown，请检查浏览器权限后重试。',
    downloadCSV: '下载 CSV', csvDownloadStarted: '已开始下载 CSV',
    downloadCSVFailed: '无法开始下载 CSV，请检查浏览器权限后重试。',
    downloadTSV: '下载 TSV', tsvDownloadStarted: '已开始下载 TSV',
    downloadTSVFailed: '无法开始下载 TSV，请检查浏览器权限后重试。',
    downloadMarkdownTable: '下载 Markdown 表格', markdownTableDownloadStarted: '已开始下载 Markdown 表格',
    markdownTableDownloadFailed: '无法开始下载 Markdown 表格，请检查浏览器权限后重试。',
    downloadHTMLTable: '下载 HTML 表格', htmlTableDownloadStarted: '已开始下载 HTML 表格',
    downloadHTMLTableFailed: '无法开始下载 HTML 表格，请检查浏览器权限后重试。',
    downloadEmpty: '没有可下载的生成历史。', downloadNoMatches: '没有符合条件的任务可下载。',
    nothingToCopy: '没有可复制的记录，剪贴板未更改。',
    copyEmpty: '没有可复制的生成历史，剪贴板未更改。',
    copyNoMatches: '没有符合条件的任务可复制，剪贴板未更改。',
    copyJSONFailed: '无法复制 JSON，请检查剪贴板权限后重试。',
    copyCompactJSONFailed: '无法复制紧凑 JSON，请检查剪贴板权限后重试。',
    copyPlainTextFailed: '无法复制纯文本，请检查剪贴板权限后重试。',
    copyMarkdownFailed: '无法复制 Markdown，请检查剪贴板权限后重试。',
    copyMarkdownTableFailed: '无法复制 Markdown 表格，请检查剪贴板权限后重试。',
    copyHTMLTableFailed: '无法复制 HTML 表格，请检查剪贴板权限后重试。',
    copyTSVFailed: '无法复制 TSV，请检查剪贴板权限后重试。',
    copyCSVFailed: '无法复制 CSV，请检查剪贴板权限后重试。',
    copyCSVRowsFailed: '无法复制无表头 CSV 行，请检查剪贴板权限后重试。',
    matchingJobs: '匹配任务', noHistoryMatches: '没有匹配搜索词的任务。',
    noMatchesInStatus: '此状态下没有匹配的任务。选择「全部」可查看所有搜索结果。',
    filterStatus: '按状态筛选这首歌的任务', allStatuses: '全部',
    filterDate: '创建时间（本地日期）', allDates: '全部日期', today: '今天',
    last7Days: '近 7 天', last30Days: '近 30 天', older: '更早',
    noDateMatches: '没有同时符合此日期范围和其他条件的任务。请选择「全部日期」或清除历史筛选。',
    filterProvider: '供应商', allProviders: '全部供应商', filterModel: '模型', allModels: '全部模型',
    clearHistoryFilters: '清除历史筛选', noFilterMatches: '没有符合这些筛选条件的任务。',
    noMatches: '没有符合此状态的任务。选择「全部」可查看这首歌的所有任务。',
    empty: '这首歌还没有保存的生成任务。',
    loading: '正在读取生成历史…',
    failed: '生成历史读取失败。',
    checkOlder: '可点击「重试读取历史」核对较旧记录。',
    retry: '重试读取历史',
    retryNeedsHistory: '批量重试暂不可用。「重试读取历史」只会重新读取记录，不会提交任务。',
    revision: '修订',
    profileChoice: '新试听的供应商档位', taskProfile: '任务档位',
    searchCopies: '按名称搜索副本', clearCopySearch: '清空搜索', matchingCopies: '匹配副本',
    filterCopies: '按状态筛选副本', defaultOnly: '仅默认', selectedOnly: '仅当前已选',
    sortCopies: '副本排序', originalOrder: '原顺序', nameAZ: '名称 A–Z', defaultAndSelectedFirst: '默认与已选优先',
    clearCopyFilters: '清空筛选', outsideCopyFilters: '筛选结果外保留的副本',
    noFilteredCopies: '没有符合筛选条件的副本。清空筛选可查看全部副本。',
    noSavedCopies: '还没有保存的副本。', noMatchingCopies: '没有匹配的副本。',
    outsideCopySearch: '未匹配但保留的副本',
    defaultProfile: '默认', setDefaultProfile: '设为默认档位', settingDefaultProfile: '正在设置默认档位…',
    defaultProfileSaved: '已将「{name}」设为默认档位。新试听时仍可手动选择其他档位。',
    defaultProfileFailed: '无法确认默认档位。请重新加载副本，查看默认标记。',
    deleteDefaultNotice: '删除此副本后，当前账号将没有默认档位。',
    duplicateProfile: '复制配置', duplicatingProfile: '正在复制…',
    renameProfile: '重命名副本', profileLabel: '副本名称', saveProfile: '保存名称', cancelRename: '取消',
    renamingProfile: '正在保存名称…', profileRenamed: '已重命名为「{name}」。',
    profileNameHint: '请输入 1～40 个字符。名称区分大小写，同一账户的副本不能重名。',
    invalidProfileName: '去除首尾空白后请输入 1～40 个字符，限单行。',
    profileNameTaken: '此名称已被使用或为保留名称，请换一个名称。',
    renameFailed: '无法确认新名称。请重新加载副本，查看保存结果。',
    deleteProfile: '删除副本', confirmDeleteProfile: '确认删除', cancelDeleteProfile: '取消',
    deleteProfilePrompt: '确定要永久删除「{name}」吗？已提交的试听任务和历史记录会保留原档位。',
    deletingProfile: '正在删除…', profileDeleted: '已删除「{name}」。',
    deleteProfileFailed: '无法确认是否已删除。请重新加载副本，查看该副本是否仍在列表中。',
    profileCopyMissing: '当前账户下找不到此副本。请重新加载副本以更新列表。',
    copySuffix: '（副本）', numberedCopySuffix: '（副本 {number}）',
    profileCreated: '已创建「{name}」。', duplicateFailed: '无法确认是否已复制。请先重新加载副本，再决定是否重试。',
    loadingCopies: '正在加载副本…',
    copiesFailed: '暂时无法加载副本，仍可使用内置档位。', reloadCopies: '重新加载副本',
    reloadCopiesFailed: '暂时无法加载副本，搜索结果和计数沿用上次确认的列表。',
    fast: '快速', balanced: '均衡', high_quality: '高质量',
    profileHint: '模拟处理耗时 {seconds} 秒。重试与复刻沿用原档位。',
    simulation: '模拟供应商', preview: '音乐试听', generate: '生成试听',
    testTone: '一秒测试音 · 5 积分', simulateFailure: '模拟失败一次',
    saveEdits: '请先保存修改，再为新修订生成试听。', submitting: '正在提交…',
    loadingAudio: '正在加载音频…', reloadAudio: '重新加载音频',
    missingVersion: '无法确认保存的版本。请重新打开草稿核对。',
    deletedVersion: '此试听版本已删除，生成记录仍然保留。',
    preparing: '正在准备已保存的修订', rendering: '正在生成测试音', saving: '正在保存 WAV 试听',
    cancelPreview: '取消本次试听', showEvents: '查看进度事件', hideEvents: '收起进度事件',
    loadingEvents: '正在加载进度事件…', eventsFailed: '无法加载进度事件。', reloadEvents: '重新加载事件',
    attempt: '第 {number} 次尝试',
    progress: '试听生成进度', saved: '已保存 V{version} · 已扣 {credits} 积分',
    parameters: '已保存参数',
    replay: '按参数复刻',
    replaying: '正在复刻…',
    queuePosition: '排队位置', estimatedWait: '预计等待', seconds: '秒',
    positionPending: '正在等待排队位置更新…',
    lastConfirmed: '上次确认',
    moveUp: '上移', moveDown: '下移', moveTop: '置顶', moving: '正在调整…',
    priorityConflict: '队列已变化，正在刷新列表，请重试。',
    pauseSwitch: '暂停队列', pauseQueue: '暂停我的队列', resumeQueue: '恢复我的队列',
    resumeChoice: '恢复方式', resumeManual: '手动恢复', resumeHour: '1 小时后', resumeCustom: '指定日期和时间',
    resumeLocal: '本地日期和时间', resumeScheduled: '按原定时间', resumeAt: '计划恢复时间',
    resumeRemaining: '剩余 {minutes} 分 {seconds} 秒', resumeSoon: '剩余不足 1 分钟',
    resumeDue: '已到恢复时间，等待服务端确认…',
    queueOverview: '我的队列', queueCount: '{count} 个任务排队中',
    queuePriority: '队列优先级', raisePriority: '提升优先级', lowerPriority: '降低优先级',
    priorityHint: '与本账号所有歌曲中的上一个或下一个任务交换位置。等待时间按最近最多 20 次成功试听的平均耗时估算。',
    priorityMissing: '我的队列中没有可调整的这项任务，正在刷新列表。',
    setResume: '设置恢复时间', clearResume: '取消定时并保持暂停',
    invalidResume: '请按本地时区选择未来的日期和时间。',
    queueActive: '我的所有歌曲均已开启队列调度。',
    queuePaused: '我的所有歌曲均已暂停调度。新任务仍可入队，运行中的任务会继续。',
    pausedJob: '排队中 · 已暂停', changingQueue: '正在更新队列…',
    pauseFailed: '无法确认更改，请先核对队列状态再试。',
    queueScope: '我的所有歌曲共 {count} 个任务排队中。运行中的任务将继续。',
    cancelAll: '取消我的全部排队任务', cancellingAll: '正在批量取消…',
    bulkResult: '已取消 {count} 个任务，已退回 {credits} 积分。',
    bulkFailed: '无法确认批量取消结果，请先核对队列和积分流水再试。',
    retryScope: '我的所有歌曲共 {total} 个失败任务，其中 {count} 个待重试。每个新任务冻结 5 积分。',
    retryAll: '重试我的全部失败任务', retryingAll: '正在批量重试…',
    retryResult: '已入队 {count} 个，跳过 {skipped} 个，入队失败 {failed} 个。',
    retryFailed: '无法确认批量重试结果，请先核对队列和积分流水再试。',
    retryUnavailable: '所有失败的试听任务都已有后续尝试。',
    retryAdvice: '请先核对可用积分和积分流水再试。',
    awaitingRetry: '正在等待生成历史显示新试听。',
    queueFailed: '无法读取我的队列。', refreshQueue: '刷新队列',
    queueEmpty: '我的所有歌曲都没有排队中的任务。',
    cancel: '取消排队', cancelRunning: '取消生成中任务', cancelling: '正在取消…', cancelled: '已取消',
    waitingRetry: '等待自动重试…', reconnect: '重新连接进度',
    failureRefund: '生成失败，积分已退回。',
    refunded: '已取消，5 积分已退回。',
    retryGeneration: '重试生成', retrying: '正在重试…', resubmit: '重新生成',
    notQueued: '任务已离开队列，请查看最新状态。',
    actionFailed: '无法确认操作结果，请先查看任务状态再重试。',
    insufficient: '生成试听需要 5 个可用积分。',
    queued: '排队中',
    running: '生成中',
    succeeded: '已完成',
    failedStatus: '失败',
    unavailable: '不可用',
  },
  'zh-Hant': {
    language: '佇列與生成歷史語言', name: '繁體中文', title: '生成歷史',
    searchHistory: '依標題或提示詞搜尋歷史', clearHistorySearch: '清除歷史搜尋',
    sortHistory: '歷史排序', newestFirst: '最新優先', oldestFirst: '最早優先', titleAZ: '標題 A–Z',
    copyJSON: '複製 JSON', copyingJSON: '正在複製…', jsonCopied: '已複製 JSON',
    copyCompactJSON: '複製精簡 JSON', copyingCompactJSON: '正在複製精簡 JSON…', compactJSONCopied: '已複製精簡 JSON',
    copyPlainText: '複製純文字', copyingPlainText: '正在複製純文字…', plainTextCopied: '已複製純文字',
    copyMarkdown: '複製 Markdown', copyingMarkdown: '正在複製 Markdown…', markdownCopied: '已複製 Markdown',
    copyMarkdownTable: '複製 Markdown 表格', copyingMarkdownTable: '正在複製 Markdown 表格…',
    markdownTableCopied: '已複製 Markdown 表格',
    copyHTMLTable: '複製 HTML 表格', copyingHTMLTable: '正在複製 HTML 表格…', htmlTableCopied: '已複製 HTML 表格',
    copyTSV: '複製 TSV', copyingTSV: '正在複製 TSV…', tsvCopied: '已複製 TSV',
    copyCSV: '複製 CSV', copyingCSV: '正在複製 CSV…', csvCopied: '已複製 CSV',
    copyCSVRows: '複製無表頭 CSV 行', copyingCSVRows: '正在複製無表頭 CSV 行…', csvRowsCopied: '已複製 CSV 行',
    downloadJSON: '下載 JSON', jsonDownloadStarted: '已開始下載 JSON',
    downloadJSONFailed: '無法開始下載 JSON，請檢查瀏覽器權限後重試。',
    downloadCompactJSON: '下載精簡 JSON', compactJSONDownloadStarted: '已開始下載精簡 JSON',
    downloadCompactJSONFailed: '無法開始下載精簡 JSON，請檢查瀏覽器權限後重試。',
    downloadPlainText: '下載純文字', plainTextDownloadStarted: '已開始下載純文字',
    downloadPlainTextFailed: '無法開始下載純文字，請檢查瀏覽器權限後重試。',
    downloadMarkdown: '下載 Markdown', markdownDownloadStarted: '已開始下載 Markdown',
    markdownDownloadFailed: '無法開始下載 Markdown，請檢查瀏覽器權限後重試。',
    downloadCSV: '下載 CSV', csvDownloadStarted: '已開始下載 CSV',
    downloadCSVFailed: '無法開始下載 CSV，請檢查瀏覽器權限後重試。',
    downloadTSV: '下載 TSV', tsvDownloadStarted: '已開始下載 TSV',
    downloadTSVFailed: '無法開始下載 TSV，請檢查瀏覽器權限後重試。',
    downloadMarkdownTable: '下載 Markdown 表格', markdownTableDownloadStarted: '已開始下載 Markdown 表格',
    markdownTableDownloadFailed: '無法開始下載 Markdown 表格，請檢查瀏覽器權限後重試。',
    downloadHTMLTable: '下載 HTML 表格', htmlTableDownloadStarted: '已開始下載 HTML 表格',
    downloadHTMLTableFailed: '無法開始下載 HTML 表格，請檢查瀏覽器權限後重試。',
    downloadEmpty: '沒有可下載的生成歷史。', downloadNoMatches: '沒有符合條件的任務可下載。',
    nothingToCopy: '沒有可複製的紀錄，剪貼簿未變更。',
    copyEmpty: '沒有可複製的生成歷史，剪貼簿未變更。',
    copyNoMatches: '沒有符合條件的任務可複製，剪貼簿未變更。',
    copyJSONFailed: '無法複製 JSON，請檢查剪貼簿權限後重試。',
    copyCompactJSONFailed: '無法複製精簡 JSON，請檢查剪貼簿權限後重試。',
    copyPlainTextFailed: '無法複製純文字，請檢查剪貼簿權限後重試。',
    copyMarkdownFailed: '無法複製 Markdown，請檢查剪貼簿權限後重試。',
    copyMarkdownTableFailed: '無法複製 Markdown 表格，請檢查剪貼簿權限後重試。',
    copyHTMLTableFailed: '無法複製 HTML 表格，請檢查剪貼簿權限後重試。',
    copyTSVFailed: '無法複製 TSV，請檢查剪貼簿權限後重試。',
    copyCSVFailed: '無法複製 CSV，請檢查剪貼簿權限後重試。',
    copyCSVRowsFailed: '無法複製無表頭 CSV 行，請檢查剪貼簿權限後重試。',
    matchingJobs: '符合的任務', noHistoryMatches: '沒有符合搜尋詞的任務。',
    noMatchesInStatus: '此狀態下沒有符合的任務。選取「全部」可查看所有搜尋結果。',
    filterStatus: '依狀態篩選這首歌的任務', allStatuses: '全部',
    filterDate: '建立時間（本機日期）', allDates: '全部日期', today: '今天',
    last7Days: '近 7 天', last30Days: '近 30 天', older: '更早',
    noDateMatches: '沒有同時符合此日期範圍和其他條件的任務。請選取「全部日期」或清除歷史篩選。',
    filterProvider: '供應商', allProviders: '全部供應商', filterModel: '模型', allModels: '全部模型',
    clearHistoryFilters: '清除歷史篩選', noFilterMatches: '沒有符合這些篩選條件的任務。',
    noMatches: '沒有符合此狀態的任務。選取「全部」可查看這首歌的所有任務。',
    empty: '這首歌還沒有保存的生成任務。',
    loading: '正在讀取生成歷史…',
    failed: '生成歷史讀取失敗。',
    checkOlder: '可點選「重試讀取歷史」核對較舊紀錄。',
    retry: '重試讀取歷史',
    retryNeedsHistory: '批次重試暫不可用。「重試讀取歷史」只會重新讀取紀錄，不會提交任務。',
    revision: '修訂',
    profileChoice: '新試聽的供應商檔位', taskProfile: '任務檔位',
    searchCopies: '依名稱搜尋副本', clearCopySearch: '清除搜尋', matchingCopies: '符合的副本',
    filterCopies: '依狀態篩選副本', defaultOnly: '僅預設', selectedOnly: '僅目前所選',
    sortCopies: '副本排序', originalOrder: '原順序', nameAZ: '名稱 A–Z', defaultAndSelectedFirst: '預設與所選優先',
    clearCopyFilters: '清除篩選', outsideCopyFilters: '篩選結果外保留的副本',
    noFilteredCopies: '沒有符合篩選條件的副本。清除篩選可查看全部副本。',
    noSavedCopies: '尚未儲存任何副本。', noMatchingCopies: '沒有符合的副本。',
    outsideCopySearch: '未符合但保留的副本',
    defaultProfile: '預設', setDefaultProfile: '設為預設檔位', settingDefaultProfile: '正在設定預設檔位…',
    defaultProfileSaved: '已將「{name}」設為預設檔位。新試聽時仍可手動選擇其他檔位。',
    defaultProfileFailed: '無法確認預設檔位。請重新載入副本，查看預設標記。',
    deleteDefaultNotice: '刪除此副本後，目前帳號將沒有預設檔位。',
    duplicateProfile: '複製設定', duplicatingProfile: '正在複製…',
    renameProfile: '重新命名副本', profileLabel: '副本名稱', saveProfile: '儲存名稱', cancelRename: '取消',
    renamingProfile: '正在儲存名稱…', profileRenamed: '已重新命名為「{name}」。',
    profileNameHint: '請輸入 1～40 個字元。名稱區分大小寫，同一帳號的副本不能同名。',
    invalidProfileName: '去除首尾空白後請輸入 1～40 個字元，限單行。',
    profileNameTaken: '此名稱已被使用或為保留名稱，請換個名稱。',
    renameFailed: '無法確認新名稱。請重新載入副本，查看儲存結果。',
    deleteProfile: '刪除副本', confirmDeleteProfile: '確認刪除', cancelDeleteProfile: '取消',
    deleteProfilePrompt: '確定要永久刪除「{name}」嗎？已提交的試聽任務和歷史紀錄會保留原檔位。',
    deletingProfile: '正在刪除…', profileDeleted: '已刪除「{name}」。',
    deleteProfileFailed: '無法確認是否已刪除。請重新載入副本，查看該副本是否仍在清單中。',
    profileCopyMissing: '目前帳號下找不到此副本。請重新載入副本以更新清單。',
    copySuffix: '（副本）', numberedCopySuffix: '（副本 {number}）',
    profileCreated: '已建立「{name}」。', duplicateFailed: '無法確認是否已複製。請先重新載入副本，再決定是否重試。',
    loadingCopies: '正在載入副本…',
    copiesFailed: '暫時無法載入副本，仍可使用內建檔位。', reloadCopies: '重新載入副本',
    reloadCopiesFailed: '暫時無法載入副本，搜尋結果和計數沿用上次確認的清單。',
    fast: '快速', balanced: '均衡', high_quality: '高品質',
    profileHint: '模擬處理耗時 {seconds} 秒。重試與復刻沿用原檔位。',
    simulation: '模擬供應商', preview: '音樂試聽', generate: '生成試聽',
    testTone: '一秒測試音 · 5 點積分', simulateFailure: '模擬失敗一次',
    saveEdits: '請先儲存修改，再為新修訂生成試聽。', submitting: '正在提交…',
    loadingAudio: '正在載入音訊…', reloadAudio: '重新載入音訊',
    missingVersion: '無法確認儲存的版本。請重新開啟草稿核對。',
    deletedVersion: '此試聽版本已刪除，生成記錄仍然保留。',
    preparing: '正在準備已儲存的修訂', rendering: '正在產生測試音', saving: '正在儲存 WAV 試聽',
    cancelPreview: '取消本次試聽', showEvents: '查看進度事件', hideEvents: '收合進度事件',
    loadingEvents: '正在載入進度事件…', eventsFailed: '無法載入進度事件。', reloadEvents: '重新載入事件',
    attempt: '第 {number} 次嘗試',
    progress: '試聽生成進度', saved: '已儲存 V{version} · 已扣 {credits} 點積分',
    parameters: '已保存參數',
    replay: '按參數復刻',
    replaying: '正在復刻…',
    queuePosition: '排隊位置', estimatedWait: '預計等待', seconds: '秒',
    positionPending: '正在等待排隊位置更新…',
    lastConfirmed: '上次確認',
    moveUp: '上移', moveDown: '下移', moveTop: '置頂', moving: '正在調整…',
    priorityConflict: '佇列已變更，正在重新整理列表，請重試。',
    pauseSwitch: '暫停佇列', pauseQueue: '暫停我的佇列', resumeQueue: '恢復我的佇列',
    resumeChoice: '恢復方式', resumeManual: '手動恢復', resumeHour: '1 小時後', resumeCustom: '指定日期和時間',
    resumeLocal: '本機日期和時間', resumeScheduled: '按原定時間', resumeAt: '預定恢復時間',
    resumeRemaining: '剩餘 {minutes} 分 {seconds} 秒', resumeSoon: '剩餘不足 1 分鐘',
    resumeDue: '已到恢復時間，等待伺服器確認…',
    queueOverview: '我的佇列', queueCount: '{count} 個任務排隊中',
    queuePriority: '佇列優先順序', raisePriority: '提高優先順序', lowerPriority: '降低優先順序',
    priorityHint: '與本帳號所有歌曲中的上一個或下一個任務交換位置。等待時間依最近最多 20 次成功試聽的平均耗時估算。',
    priorityMissing: '我的佇列中沒有可調整的這項任務，正在重新整理清單。',
    setResume: '設定恢復時間', clearResume: '取消定時並保持暫停',
    invalidResume: '請依本機時區選擇未來的日期和時間。',
    queueActive: '我的所有歌曲均已啟用佇列排程。',
    queuePaused: '我的所有歌曲均已暫停排程。新任務仍可排隊，執行中的任務會繼續。',
    pausedJob: '排隊中 · 已暫停', changingQueue: '正在更新佇列…',
    pauseFailed: '無法確認變更，請先核對佇列狀態再試。',
    queueScope: '我的所有歌曲共有 {count} 個任務排隊中。執行中的任務將繼續。',
    cancelAll: '取消我的全部排隊任務', cancellingAll: '正在批次取消…',
    bulkResult: '已取消 {count} 個任務，已退回 {credits} 積分。',
    bulkFailed: '無法確認批次取消結果，請先核對佇列和積分明細再試。',
    retryScope: '我的所有歌曲共有 {total} 個失敗任務，其中 {count} 個待重試。每個新任務凍結 5 積分。',
    retryAll: '重試我的全部失敗任務', retryingAll: '正在批次重試…',
    retryResult: '已排隊 {count} 個，略過 {skipped} 個，排隊失敗 {failed} 個。',
    retryFailed: '無法確認批次重試結果，請先核對佇列和積分明細再試。',
    retryUnavailable: '所有失敗的試聽任務都已有後續嘗試。',
    retryAdvice: '請先核對可用積分和積分明細再試。',
    awaitingRetry: '正在等候生成歷史顯示新試聽。',
    queueFailed: '無法讀取我的佇列。', refreshQueue: '重新整理佇列',
    queueEmpty: '我的所有歌曲都沒有排隊中的任務。',
    cancel: '取消排隊', cancelRunning: '取消生成中的任務', cancelling: '正在取消…', cancelled: '已取消',
    waitingRetry: '等待自動重試…', reconnect: '重新連線以查看進度',
    failureRefund: '生成失敗，積分已退回。',
    refunded: '已取消，5 積分已退回。',
    retryGeneration: '重試生成', retrying: '正在重試…', resubmit: '重新生成',
    notQueued: '任務已離開佇列，請查看最新狀態。',
    actionFailed: '無法確認操作結果，請先查看任務狀態再重試。',
    insufficient: '產生試聽需要 5 個可用積分。',
    queued: '排隊中',
    running: '生成中',
    succeeded: '已完成',
    failedStatus: '失敗',
    unavailable: '不可用',
  },
} as const

export const generationHistoryCopy = {
  ...historyTranslations, 'zh-CN': historyTranslations.zh, 'zh-TW': historyTranslations['zh-Hant'],
}

export interface ProfileSelection {
  provider_profile: ProviderProfile
  provider_profile_copy?: number
  provider_profile_name?: string
}

function validCopyNumber(value: unknown): value is number {
  return nonNegativeInteger(value) && value > 0 && value <= 2147483647
}

export function trimProfileName(name: string) {
  return name.replace(/^[\p{White_Space}\uFEFF]+|[\p{White_Space}\uFEFF]+$/gu, '')
}

export function profileNameIssue(name: string): 'invalidProfileName' | 'profileNameTaken' | undefined {
  if (!name || [...name].length > 40 || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(name)) return 'invalidProfileName'
  if (/^(Fast|Balanced|High quality)( \(copy( [0-9]+)?\))?$/u.test(name) ||
    /^(快速|均衡|高质量|高品質)(（副本( [0-9]+)?）)?$/u.test(name)) return 'profileNameTaken'
}

function validCustomName(value: unknown): value is string {
  return typeof value === 'string' && trimProfileName(value) === value && !profileNameIssue(value)
}

export function profileName(item: Partial<ProfileSelection>, lang: keyof typeof generationHistoryCopy = 'en') {
  const copy = generationHistoryCopy[lang]
  const base = copy[providerProfile(item.provider_profile)]
  const number = item.provider_profile_copy
  if (!validCopyNumber(number)) return base
  if (validCustomName(item.provider_profile_name)) return item.provider_profile_name
  return base + (number === 1 ? copy.copySuffix : copy.numberedCopySuffix.replace('{number}', String(number)))
}

export function profileId(item: ProfileSelection) {
  return item.provider_profile_copy ? `${item.provider_profile}:${item.provider_profile_copy}` : item.provider_profile
}

export const profilesPath = '/api/provider-profiles'
export const defaultProfilePath = '/api/provider-profiles/default'
export const deleteProfilePath = '/api/provider-profiles/delete'
export const duplicateProfilePath = '/api/provider-profiles/duplicate'
export const renameProfilePath = '/api/provider-profiles/rename'

// Names are display data. Copy operations and submissions use the stable reference.
export function profileReference({ provider_profile, provider_profile_copy }: ProfileSelection) {
  return { provider_profile, provider_profile_copy }
}

export function readProfileCopies(value: unknown): ProfileSelection[] {
  if (!Array.isArray(value)) throw new TypeError('Invalid profile list')
  const ids = new Set<string>()
  const names = new Set<string>()
  return value.map(item => {
    if (!item || !providerProfiles.includes(item.provider_profile) ||
      !validCopyNumber(item.provider_profile_copy) || ids.has(profileId(item)) || names.has(item.name)) {
      throw new TypeError('Invalid profile copy')
    }
    ids.add(profileId(item))
    names.add(item.name)
    const reference = profileReference(item)
    if (item.renamed === true && validCustomName(item.name)) return { ...reference, provider_profile_name: item.name }
    if (item.renamed !== undefined || item.name !== profileName(reference)) throw new TypeError('Invalid copy name')
    return reference
  })
}

export function readDefaultProfileId(value: unknown): string {
  if (!value || typeof value !== 'object' || !('provider_profile' in value)) {
    throw new TypeError('Invalid default profile')
  }
  const tier = providerProfiles.find(tier => tier === value.provider_profile)
  if (!tier) throw new TypeError('Invalid default tier')
  if (!('provider_profile_copy' in value)) return tier
  if (!validCopyNumber(value.provider_profile_copy)) throw new TypeError('Invalid default copy')
  return profileId({ provider_profile: tier, provider_profile_copy: value.provider_profile_copy })
}

export function readProviderProfiles(value: unknown) {
  // Older lists have only copies. Never infer a default from list order or a name.
  if (Array.isArray(value)) return { copies: readProfileCopies(value), defaultId: undefined }
  if (!value || typeof value !== 'object' || !('copies' in value)) throw new TypeError('Invalid profile list')
  const copies = readProfileCopies(value.copies)
  const defaultId = 'default_profile' in value && value.default_profile != null
    ? readDefaultProfileId(value.default_profile) : undefined
  if (defaultId?.includes(':') && !copies.some(item => profileId(item) === defaultId)) {
    throw new TypeError('Missing default profile copy')
  }
  return { copies, defaultId }
}

export function generationHistoryText(lang: keyof typeof generationHistoryCopy, key: keyof typeof generationHistoryCopy.en) {
  return generationHistoryCopy[lang][key]
}

export function resumeCountdown(remainingMs: number, lang: GenerationHistoryLanguage = 'en') {
  const copy = generationHistoryCopy[lang]
  if (remainingMs <= 0) return copy.resumeDue
  if (remainingMs < 60_000) return copy.resumeSoon
  const seconds = Math.ceil(remainingMs / 1000)
  return copy.resumeRemaining.replace('{minutes}', String(Math.floor(seconds / 60)))
    .replace('{seconds}', String(seconds % 60).padStart(2, '0'))
}

export function generationHistoryStatus(status: Generation['status'], lang: GenerationHistoryLanguage = 'en') {
  const copy = generationHistoryCopy[lang]
  return copy[status === 'succeeded' ? 'succeeded' : status === 'failed' ? 'failedStatus' : status]
}

export function replayGenerationPath(id: string) {
  return `/api/generations/${id}/replay`
}

export function cancelGenerationPath(id: string) {
  return `/api/generations/${id}/cancel`
}

export function reorderGenerationPath(id: string) {
  return `/api/generations/${id}/priority`
}

export function hasQueuePosition(job: Pick<Generation, 'status' | 'queue_position'>) {
  const position = job.queue_position
  return job.status === 'queued' && position !== null && Number.isSafeInteger(position) && position > 0
}

export function queueHint(
  job: Pick<Generation, 'status' | 'queue_position' | 'estimated_wait_seconds'>,
  lang: GenerationHistoryLanguage = 'en',
  paused = false,
) {
  const { queue_position: position, estimated_wait_seconds: wait } = job
  if (!hasQueuePosition(job)) return ''
  const copy = generationHistoryCopy[lang]
  if (paused) return `${copy.queuePosition} ${position}`
  if (wait == null || !Number.isSafeInteger(wait) || wait < 0) return ''
  return `${copy.queuePosition} ${position} · ${copy.estimatedWait} ${wait} ${copy.seconds}`
}

export function isActive(job?: Progress) {
  return job?.status === 'queued' || job?.status === 'running'
}

export function savedVersion(job?: Generation) {
  return job?.status === 'succeeded' && nonNegativeInteger(job.version_number) && job.version_number > 0
    ? job.version_number : null
}

// Merge only the immutable field. Progress, version and queue position must come
// from the winning snapshot, even if that response predates the profile field.
export function withKnownProfile<T extends Generation>(snapshot: T, ...known: (Generation | undefined)[]): T {
  const matches = known.filter(item => item?.id === snapshot.id && item.revision === snapshot.revision)
  const tier = matches.find(item => item?.provider_profile && providerProfiles.includes(item.provider_profile))?.provider_profile
  if (!tier) return snapshot
  // A partial detail may know the tier while only history knows the copy number.
  const number = [...matches, snapshot].find(item =>
    item?.provider_profile === tier && validCopyNumber(item.provider_profile_copy))?.provider_profile_copy
  const name = number && [...matches, snapshot].find(item => item?.provider_profile === tier &&
    item.provider_profile_copy === number && validCustomName(item.provider_profile_name))?.provider_profile_name
  if (tier === snapshot.provider_profile && number === snapshot.provider_profile_copy &&
    name === snapshot.provider_profile_name) return snapshot
  const result = { ...snapshot, provider_profile: tier }
  if (number) result.provider_profile_copy = number
  else delete result.provider_profile_copy
  if (name) result.provider_profile_name = name
  else delete result.provider_profile_name
  return result
}

// Reconnecting replays earlier attempts. A queued retry follows the running
// event with the same attempt count. Only a new claim increases that count.
export function isStaleAttempt(current: Progress, event: Progress) {
  return !nonNegativeInteger(event.attempts) || event.attempts < current.attempts ||
    (event.attempts === current.attempts && current.status === 'queued' && current.attempts > 0 &&
      event.status === 'running')
}

function previewStep(event: Progress) {
  return event.status === 'running' && event.attempts > 0
    ? previewStages.find(stage => stage === event.stage) : undefined
}

export function previewProgress(job: Generation) {
  if (job.status !== 'running') return job.status === 'queued' ? 1 : 3
  const stage = previewStep(job)
  // Preserve the existing three-step scale for servers without checkpoints.
  return stage ? 2 + previewStages.indexOf(stage) / 3 : 2
}

// SSE carries only the public stage. Mirror the durable generation_tasks view
// until the next detail/history read, resetting at each retry.
export function taskPercent(event: Progress) {
  if (event.status === 'succeeded') return 100
  if (event.status !== 'running') return 0
  const stage = previewStep(event)
  return stage ? { preparing: 25, rendering: 60, saving: 90 }[stage] : 10
}

export function applyProgress(current: Generation, event: Progress | Generation): Generation {
  if (!isActive(current) || isStaleAttempt(current, event)) return current
  const same = current.status === event.status && current.attempts === event.attempts
  const stage = previewStep(event)
  // A reconnect can replay a claim or a poll can lag the latest checkpoint.
  const keep = same && current.stage && (!stage || previewStages.indexOf(stage) <= previewStages.indexOf(current.stage))
  if ('id' in event) {
    // A poll that started before a move can arrive after its response.
    if (event.id !== current.id || event.revision !== current.revision ||
      event.queue_version < current.queue_version || (event.status === 'succeeded' && !savedVersion(event))) return current
    const snapshot = withKnownProfile(event, current)
    // Older history responses can omit the route confirmed by SSE. Keep it
    // only for the same attempt and decision while accepting new queue data.
    const confirmed = same && current.mock && snapshot.mock && snapshot.recovery === undefined &&
      current.error_code === snapshot.error_code && previewRecovery(current)
    if (!keep && !confirmed) return snapshot
    return {
      ...snapshot,
      ...(keep && { stage: current.stage }),
      ...(keep && snapshot.progress_percent !== undefined && { progress_percent: taskPercent(current) }),
      ...(confirmed && { recovery: confirmed }),
    }
  }
  const recovery = previewRecovery(event)
  if (same && (!stage || keep)) {
    return recovery && !current.recovery ? { ...current, recovery } : current
  }
  const { status, attempts, error_code } = event
  const next = { ...current, status, attempts, error_code, queue_position: null, estimated_wait_seconds: null }
  if (recovery) next.recovery = recovery
  else if (!same) delete next.recovery
  if (stage) next.stage = stage
  else delete next.stage
  if (next.progress_percent !== undefined) next.progress_percent = taskPercent(next)
  return next
}

function validTaskFields(item: Partial<Generation>) {
  const { source_draft_id: draft, snapshot_revision: snapshot, attached_version_id: attached, progress_percent } = item
  if (draft === undefined && snapshot === undefined && attached === undefined && progress_percent === undefined) return true
  return typeof draft === 'string' && /^[a-z0-9_-]+$/i.test(draft) &&
    (snapshot === null ? attached === null : nonNegativeInteger(snapshot) && snapshot > 0 &&
      snapshot <= (item.revision ?? 0) && (attached === null || (typeof attached === 'string' && /^[a-z0-9_-]+$/i.test(attached)))) &&
    progress_percent === taskPercent(item as Generation)
}

// Check identity and ordering fields before a snapshot can advance the queue.
export function isGenerationSnapshot(value: unknown): value is Generation {
  const item = value as Partial<Generation> | null
  return !!item && typeof item.id === 'string' && /^[a-z0-9_-]+$/i.test(item.id) &&
    (item.stage === undefined || previewStep(item as Generation) !== undefined) &&
    nonNegativeInteger(item.revision) && item.revision > 0 &&
    (item.provider_profile_copy === undefined || (validCopyNumber(item.provider_profile_copy) &&
      !!item.provider_profile && providerProfiles.includes(item.provider_profile))) &&
    (item.provider_profile_name === undefined ||
      (validCopyNumber(item.provider_profile_copy) && validCustomName(item.provider_profile_name))) &&
    nonNegativeInteger(item.attempts) && nonNegativeInteger(item.queue_version) &&
    generationStatuses.some(status => status === item.status) && validTaskFields(item)
}

export function isHistoryTimestamp(value: unknown) {
  // The API sends RFC 3339. Date.parse alone accepts bare numbers, 24:00 and
  // impossible days such as February 30. Check the written day before applying the offset.
  if (typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return false
  return Number.isFinite(Date.parse(value)) && new Date(value.slice(0, 10)).getUTCDate() === Number(value.slice(8, 10))
}

export function isGenerationHistory(value: unknown): value is GenerationHistory[] {
  return Array.isArray(value) && value.every((item: GenerationHistory) => isGenerationSnapshot(item) &&
    isHistoryTimestamp(item.created_at) &&
    item.params && typeof item.params === 'object' && !Array.isArray(item.params) &&
    !Object.hasOwn(item.params, 'sections')) &&
    new Set(value.map(item => item.id)).size === value.length
}

export const providerCopy = {
  en: {
    simulation: generationHistoryCopy.en.simulation,
    simulated_failure: 'Simulated failure. Retry to generate a test tone.',
    no_route: 'No music channel is available.',
    missing_key: 'No provider key is configured.',
    invalid_config: 'The music channel configuration is invalid.',
    offline: 'Live generation is disabled.',
    provider_auth: 'Provider authentication failed.',
    provider_rate_limited: 'The provider’s request limit was reached.',
    provider_timeout: 'The provider timed out.',
    provider_unavailable: 'The provider is unavailable.',
    provider_pending: 'The provider has not finished yet.',
    invalid_input: 'The generation request is invalid.',
    unsupported_kind: 'This job type is unsupported.',
    lease_expired: 'The worker timed out.',
    attempts_exhausted: 'No retry attempts remain.',
    artifact_unavailable: 'The preview could not be saved.',
    cost_overflow: 'The generation cost exceeds the supported limit.',
    invalid_output: 'The provider returned an invalid preview.',
  },
  zh: {
    simulation: generationHistoryCopy.zh.simulation,
    simulated_failure: '模拟失败。可重试生成测试音。',
    no_route: '暂无可用的音乐渠道。',
    missing_key: '未配置供应商密钥。',
    invalid_config: '音乐渠道配置无效。',
    offline: '当前未启用真实生成。',
    provider_auth: '供应商鉴权失败。',
    provider_rate_limited: '已达到供应商请求频率上限。',
    provider_timeout: '供应商响应超时。',
    provider_unavailable: '供应商服务暂不可用。',
    provider_pending: '供应商尚未完成生成。',
    invalid_input: '生成请求参数无效。',
    unsupported_kind: '暂不支持此任务类型。',
    lease_expired: '任务执行超时。',
    attempts_exhausted: '已达到重试次数上限。',
    artifact_unavailable: '无法保存试听音频。',
    cost_overflow: '生成费用超出支持范围。',
    invalid_output: '供应商返回的试听结果无效。',
  },
  'zh-Hant': {
    simulation: generationHistoryCopy['zh-Hant'].simulation,
    simulated_failure: '模擬失敗。可重試生成測試音。',
    no_route: '目前沒有可用的音樂渠道。',
    missing_key: '未設定供應商金鑰。',
    invalid_config: '音樂渠道設定無效。',
    offline: '目前未啟用真實生成。',
    provider_auth: '供應商驗證失敗。',
    provider_rate_limited: '已達供應商請求頻率上限。',
    provider_timeout: '供應商回應逾時。',
    provider_unavailable: '供應商服務暫時無法使用。',
    provider_pending: '供應商尚未完成生成。',
    invalid_input: '生成請求參數無效。',
    unsupported_kind: '暫不支援此任務類型。',
    lease_expired: '任務執行逾時。',
    attempts_exhausted: '已達重試次數上限。',
    artifact_unavailable: '無法儲存試聽音訊。',
    cost_overflow: '生成費用超出支援範圍。',
    invalid_output: '供應商傳回的試聽結果無效。',
  },
} as const

export const generationCopy = {
  en: {
    fusion: 'Fusion draft',
    sources: 'Sources',
  },
  zh: {
    fusion: '融合草稿',
    sources: '来源',
  },
  'zh-Hant': {
    fusion: '融合草稿',
    sources: '來源',
  },
} as const

export function fusionGenerationLabel(reuse: DraftReuse | null | undefined, lang: GenerationHistoryLanguage = 'en') {
  if (!reuse?.genes || !reuse.fusion) return ''
  const copy = generationCopy[lang]
  return `${copy.fusion} · ${copy.sources} V${reuse.genes.version_number} + V${reuse.fusion.source.version_number}`
}

const fallbackReasons = ['no_route', 'missing_key', 'invalid_config', 'offline'] as const
type FallbackReason = typeof fallbackReasons[number]

function isReason(code: string): code is FallbackReason {
  return fallbackReasons.some(reason => reason === code)
}

function isJobError(code: string): code is Exclude<keyof typeof providerCopy.en, FallbackReason | 'simulation'> {
  return code !== 'simulation' && !isReason(code) && Object.hasOwn(providerCopy.en, code)
}

// Only render known codes. Old S10a jobs have no reason and are simulations.
export function previewNotice(job?: Pick<Generation, 'mock' | 'mock_reason' | 'error_code'>, lang: GenerationHistoryLanguage = 'en') {
  const copy = providerCopy[lang]
  const reason = job?.mock_reason
  const error = job?.error_code
  const detail = reason && isReason(reason) ? copy[reason] : ''
  return {
    mode: job?.mock === false ? '' : [copy.simulation, detail].filter(Boolean).join(' · '),
    error: typeof error === 'string' && isJobError(error) ? copy[error] : '',
  }
}

export function generationPayload(
  draft: Pick<Draft, 'id' | 'revision'>, previous?: Generation, simulation: boolean | RecoveryScenario = false,
  profile: ProviderProfile | ProfileSelection = 'balanced',
) {
  const retry = previous?.status === 'failed' || previous?.status === 'cancelled'
  const selected = retry ? previous : typeof profile === 'string' ? { provider_profile: profile } : profile
  const number = selected.provider_profile_copy
  return {
    draft_id: draft.id,
    revision: draft.revision,
    provider_profile: providerProfile(selected.provider_profile),
    ...(validCopyNumber(number) ? { provider_profile_copy: number } : {}),
    ...(!previous && simulation === true ? { simulate_failure: true } : {}),
    ...(!previous && typeof simulation === 'string' && recoveryScenarios.includes(simulation)
      ? { simulate_recovery: simulation } : {}),
    ...(retry ? { retry_of: previous.id } : {}),
  }
}

// Live progress and on-demand history share the authenticated, owner-scoped stream.
// Project only public progress fields. An SSE frame is never a generation snapshot.
async function readEvents(
  api: RequestApi, id: string, signal: AbortSignal, receive: (event: Progress, sequence: number) => void,
): Promise<Progress> {
  const stream = await api<ReadableStream<BufferSource>>(`/api/jobs/${id}/events`, {
    signal, responseType: 'stream',
  })
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new TypeError('Incomplete job stream')
      pending += value
      const frames = pending.split(/\r?\n\r?\n/)
      pending = frames.pop()!
      for (const frame of frames) {
        if (!/^event: *job\r?$/m.test(frame)) continue
        const line = frame.split(/\r?\n/).find(l => l.startsWith('data:'))
        if (!line) continue
        const data = JSON.parse(line.slice(5))
        if (data?.job_id !== id || !generationStatuses.includes(data.status)) continue
        if (!nonNegativeInteger(data.attempts)) {
          if (isActive(data)) continue
          throw new TypeError('Invalid terminal attempt')
        }
        const event: Progress = {
          status: data.status, attempts: data.attempts,
          error_code: typeof data.error_code === 'string' ? data.error_code : null,
        }
        const stage = previewStep(data)
        if (stage) event.stage = stage
        const recovery = previewRecovery(data)
        if (recovery) event.recovery = recovery
        receive(event, data.sequence)
        if (!isActive(event)) return event
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function followGeneration(
  api: RequestApi, id: string, signal: AbortSignal, progress: (event: Progress) => void,
) {
  const event = await readEvents(api, id, signal, update => {
    if (isActive(update)) progress(update)
  })
  signal.throwIfAborted()
  const detail = await api<Generation>(`/api/generations/${id}`, { signal })
  if (detail.id !== id || detail.status !== event.status || detail.attempts !== event.attempts ||
      !validTaskFields(detail)) {
    throw new TypeError('Generation detail does not match the terminal event')
  }
  return detail
}

export async function readPreviewEvents(api: RequestApi, job: Generation, signal: AbortSignal) {
  if (isActive(job) || !job.mock || !isGenerationSnapshot(job)) throw new TypeError('Invalid preview')
  const events: Progress[] = []
  const final = await readEvents(api, job.id, signal, (event, sequence) => {
    if (sequence !== events.length + 1 || event.attempts > job.attempts) {
      throw new TypeError('Invalid preview event sequence')
    }
    events.push(event)
  })
  if (final.status !== job.status || final.attempts !== job.attempts) {
    throw new TypeError('Unconfirmed preview events')
  }
  return events
}
