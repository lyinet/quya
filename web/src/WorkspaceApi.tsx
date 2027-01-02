import { useText } from './locale'
import { providerStatusPath } from './providerStatus'
import { providerHealthPath } from './providerHealth'
import { providerDrillPath } from './providerDrill'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { apiError, clearSession, refreshSession } from './auth'
import type { AuthSession } from './auth'
import {
  cancelAllQueuedPath, defaultProfilePath, deleteProfilePath, duplicateProfilePath, profilesPath, queuePausePath,
  renameProfilePath, retryFailedPath,
} from './generations'

export type ServerTimeSample = { utc: number, receivedAt: number }
type ApiOptions = RequestInit & {
  responseType?: 'stream' | 'blob'
  onServerTime?: (sample: ServerTimeSample) => void
}
export type RequestApi = <T>(url: string, options?: ApiOptions) => Promise<T>

// A draft may still be open when the user switches languages after a failed save.
export class RequestError extends Error {
  readonly chinese: string
  readonly status?: number
  readonly code?: string

  constructor(english: string, chinese: string, status?: number, code?: string) {
    super(english)
    this.chinese = chinese
    this.status = status
    this.code = code
  }
}

function requestMessages(reason: unknown): [string, string] {
  if (reason instanceof RequestError) return [reason.message, reason.chinese]
  return [message(reason, 'Unable to connect. Please retry.'), message(reason)]
}

export function useWorkspaceApi({ session, setSession }: {
  session: AuthSession
  setSession: (session: AuthSession | null) => void
}): RequestApi {
  return useCallback(async <T,>(url: string, { responseType, onServerTime, ...options }: ApiOptions = {}) => {
    // Public metadata must never send credentials or trigger a session refresh on failure.
    if (url === providerStatusPath || url === providerHealthPath) {
      const response = await fetch(url, { signal: options.signal, cache: 'no-store', credentials: 'omit' })
      if (!response.ok) throw new TypeError('Provider status unavailable')
      return await response.json() as T
    }
    const send = (current: AuthSession) => fetch(url, {
      ...options,
      cache: 'no-store',
      headers: {
        authorization: `Bearer ${current.accessToken}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
      },
    })
    let response = await send(session)
    if (response.status === 401) {
      const next = await refreshSession(session, options.signal)
      if (next) {
        setSession(next)
        if (url.endsWith('/generations/batch') && typeof options.body === 'string' &&
          JSON.parse(options.body).confirmed_credits) {
          throw new RequestError('Preview the selected jobs again.', '请重新预览所选任务。', 401)
        }
        // A deletion always needs fresh user confirmation, even after session renewal.
        if (url === deleteProfilePath) {
          throw new RequestError('Reload copies to check the list.', '请重新加载副本以核对列表。', 401)
        }
        if ((options.method === 'DELETE' && (url.startsWith('/api/project-templates/') || url.startsWith('/api/projects/'))) ||
          (url.endsWith('/discussion') && typeof options.body === 'string' && JSON.parse(options.body).change?.kind === 'delete') ||
          (url.endsWith('/versions/batch') && typeof options.body === 'string' && JSON.parse(options.body).action === 'delete')) {
          throw new RequestError('Confirm deletion again.', '请再次确认删除。', 401)
        }
        response = await send(next)
      }
      if (response.status === 401) {
        clearSession()
        setSession(null)
      }
    }
    if (!response.ok) {
      if (response.status === 409 && url.startsWith('/api/projects/')) {
        const conflict = await response.json().catch(() => null)
        throw new RequestError('Project changed.', '项目已变更。', response.status, conflict?.error?.code)
      }
      if (url.startsWith('/api/generations') && response.status === 402) {
        const detail = await response.json().catch(() => null)
        if (detail?.error?.code === 'project_budget_exceeded') {
          throw new RequestError('This project budget would be exceeded. Open Budget & usage to review it.',
            '此项目预算将超出，请打开预算与用量查看。', response.status, detail.error.code)
        }
        throw new RequestError('You need 5 available credits to generate a preview.', '生成试听需要 5 个可用积分。', response.status)
      }
      if (response.status === 409 && (url === cancelAllQueuedPath || url === retryFailedPath || url === queuePausePath ||
        (url.startsWith('/api/generations/') && url.endsWith('/priority')))) {
        const conflict = await response.json().catch(() => null)
        throw new RequestError('The queue changed.', '队列已变化。', response.status, conflict?.error?.code)
      }
      if (url === '/api/generations' && response.status === 409) {
        throw new RequestError('Reopen the latest draft before generating.', '请重新打开最新草稿后再生成。')
      }
      if (response.status === 409 && url.endsWith('/provider-comparison')) {
        throw new RequestError('Comparison changed.', '盲评已变更。', 409)
      }
      if (response.status === 409 && url.endsWith('/section-review')) {
        throw new RequestError('Review changed.', '段落批注已变更。', 409)
      }
      if (response.status === 409 && url.startsWith('/api/drafts/')) {
        throw new RequestError('The draft, direction or source has changed. Copy your edits before reopening the draft or choosing the source again.',
          '草稿、方向或来源已更新。请先复制修改内容，再重新打开草稿或重新选择来源。')
      }
      if (response.status === 404) {
        const detail = url === deleteProfilePath || url === defaultProfilePath
          ? await response.json().catch(() => null) : undefined
        throw new RequestError('This item is unavailable.', '该内容不存在或无法访问。', response.status, detail?.error?.code)
      }
      throw new RequestError('Request failed. Check your input and try again.', await apiError(response), response.status)
    }
    if (url.startsWith('/api/shares/') &&
      response.status !== (options.method === 'POST' ? 201 : options.method === 'DELETE' ? 204 : 200)) {
      throw new TypeError('Unconfirmed sharing change')
    }
    if (url === providerDrillPath && response.status !== 200) throw new TypeError('Incomplete drill response')
    if (url.endsWith('/provider-comparison') && response.status !== 200) throw new TypeError('Incomplete comparison')
    if (url.endsWith('/section-review') && response.status !== 200) throw new TypeError('Incomplete section review')
    if (url.endsWith('/discussion') && response.status !== 200) throw new TypeError('Incomplete discussion')
    if (url.startsWith('/api/credits/audit?') && response.status !== 200) {
      throw new TypeError('Incomplete credit audit')
    }
    // Only a full song snapshot can establish the history counts, including zero.
    if (url.startsWith('/api/projects/') && (options.method === 'DELETE' || url.endsWith('/restore')) &&
      response.status !== 204) throw new TypeError('Unconfirmed project change')
    if (response.status !== 200 && /^\/api\/songs\/[^/]+\/generations(\/batch)?$/.test(url)) {
      throw new TypeError('Incomplete generation history')
    }
    // Only confirmed writes and complete lists can change the displayed copies and their counts.
    if ((url === duplicateProfilePath && response.status !== 201) ||
      ([profilesPath, defaultProfilePath, deleteProfilePath, renameProfilePath].includes(url) && response.status !== 200)) {
      throw new TypeError('Incomplete profile response')
    }
    if (onServerTime) {
      // The body may arrive much later than the response headers.
      const receivedAt = performance.now()
      const date = response.headers.get('Date')
      if (date && new Date(date).toUTCString() === date) onServerTime({ utc: Date.parse(date), receivedAt })
    }
    if (responseType === 'stream') return response.body as T
    if (url.startsWith('/api/projects/') && (url.endsWith('/export') || url.endsWith('/backup')) &&
      (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== 'application/x-tar')) {
      throw new TypeError('Incomplete project archive')
    }
    if (responseType === 'blob') return await response.blob() as T
    return (response.status === 204 ? undefined : await response.json()) as T
  }, [session, setSession])
}

export function message(reason: unknown, fallback = '暂时无法连接服务，请稍后重试。') {
  return reason instanceof Error && !(reason instanceof TypeError)
    ? reason.message : fallback
}

// Each list query or detail route mounts its own load, so a late result cannot replace a newer one.
export function Load<T>({ api, url, loading, errorCopy, validate, children }: {
  loading: string
  errorCopy?: { failed: string, retry: string, byStatus?: Partial<Record<number, string>> }
  validate?: (value: unknown) => value is T
  api: RequestApi
  url: string
  children: (value: T, replace: (value: T) => void) => ReactNode
}) {
  const t = useText()
  const [value, setValue] = useState<T>()
  const [error, setError] = useState<{ messages: [string, string], status?: number } | null>(null)
  const [attempt, setAttempt] = useState(0)
  // Refreshing credentials during a PATCH must not start a GET that can overwrite its result.
  const load = useEffectEvent((path: string, signal: AbortSignal) => api<T>(path, { signal }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(url, signal).then(result => {
      if (signal.aborted) return
      if (validate && !validate(result)) throw new TypeError('Invalid response shape')
      setValue(result)
    }).catch(reason => {
      if (!signal.aborted) setError({ messages: requestMessages(reason),
        status: reason instanceof RequestError ? reason.status : undefined })
    })
    return () => controller.abort()
  }, [url, attempt, validate])

  if (error) return (
    <div className="workspace-state">
      <p role="alert">{errorCopy?.byStatus?.[error.status ?? 0] ?? errorCopy?.failed ?? t(...error.messages)}</p>
      <button type="button" className="secondary-button" onClick={() => { setError(null); setAttempt(attempt + 1) }}>
        {errorCopy?.retry ?? t('Retry', '重试')}
      </button>
    </div>
  )
  if (value === undefined) return <p className="workspace-state" role="status">{loading}</p>
  return children(value, setValue)
}

export function useAction() {
  const t = useText()
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ messages: [string, string], status?: number, code?: string } | null>(null)
  const clearError = useCallback(() => setError(null), [])
  useEffect(() => () => pending.current?.abort(), [])

  async function run<T>(action: (signal: AbortSignal) => Promise<T>, done: (result: T) => void) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    clearError()
    try {
      const result = await action(controller.signal)
      if (!controller.signal.aborted) done(result)
    } catch (reason) {
      if (!controller.signal.aborted) {
        const request = reason instanceof RequestError ? reason : undefined
        setError({ messages: requestMessages(reason), status: request?.status, code: request?.code })
      }
    } finally {
      pending.current = null
      setBusy(false)
    }
  }
  return { run, busy, clearError, error: error ? t(...error.messages) : '', errorStatus: error?.status, errorCode: error?.code }
}
