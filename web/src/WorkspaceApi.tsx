import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { apiError, clearSession, refreshSession } from './auth'
import type { AuthSession } from './auth'

export type RequestApi = <T>(url: string, options?: RequestInit) => Promise<T>

export function useWorkspaceApi({ session, setSession }: {
  session: AuthSession
  setSession: (session: AuthSession | null) => void
}): RequestApi {
  return useCallback(async <T,>(url: string, options: RequestInit = {}) => {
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
        response = await send(next)
      }
      if (response.status === 401) {
        clearSession()
        setSession(null)
      }
    }
    if (!response.ok) throw new Error(await apiError(response))
    return (response.status === 204 ? undefined : await response.json()) as T
  }, [session, setSession])
}

export function message(reason: unknown) {
  return reason instanceof Error && !(reason instanceof TypeError)
    ? reason.message : '暂时无法连接服务，请稍后重试。'
}

// Each list query or detail route mounts its own load, so a late result cannot replace a newer one.
export function Load<T>({ api, url, loading, children }: {
  loading: string
  api: RequestApi
  url: string
  children: (value: T, replace: (value: T) => void) => ReactNode
}) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // Refreshing credentials during a PATCH must not start a GET that can overwrite its result.
  const load = useEffectEvent((path: string, signal: AbortSignal) => api<T>(path, { signal }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    load(url, signal).then(result => {
      if (!signal.aborted) setValue(result)
    }).catch(reason => {
      if (!signal.aborted) setError(message(reason))
    })
    return () => controller.abort()
  }, [url, attempt])

  if (error) return (
    <div className="workspace-state">
      <p role="alert">{error}</p>
      <button className="secondary-button" onClick={() => { setError(''); setAttempt(attempt + 1) }}>重试</button>
    </div>
  )
  if (value === undefined) return <p className="workspace-state" role="status">{loading}</p>
  return children(value, setValue)
}

export function useAction() {
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => pending.current?.abort(), [])

  async function run<T>(action: (signal: AbortSignal) => Promise<T>, done: (result: T) => void) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await action(controller.signal)
      if (!controller.signal.aborted) done(result)
    } catch (reason) {
      if (!controller.signal.aborted) setError(message(reason))
    } finally {
      pending.current = null
      setBusy(false)
    }
  }
  return { run, busy, error }
}
