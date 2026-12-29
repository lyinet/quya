export interface User {
  id: string
  email: string
  display_name: string
}

export interface AuthSession {
  accessToken: string
  refreshToken: string
  user: User
}

const STORAGE_KEY = 'quya.auth.session'

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

export function isUser(value: unknown): value is User {
  if (typeof value !== 'object' || value === null) return false
  const user = value as Record<string, unknown>
  return isNonEmptyString(user.id) && isNonEmptyString(user.email) && isNonEmptyString(user.display_name)
}

export function readSession(): AuthSession | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (typeof value !== 'object' || value === null) return null
    const session = value as Record<string, unknown>
    if (!isNonEmptyString(session.accessToken) || !isNonEmptyString(session.refreshToken) || !isUser(session.user)) {
      return null
    }
    return {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      user: session.user,
    }
  } catch {
    return null
  }
}

export function saveSession(session: AuthSession): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session))
}

export function clearSession(): void {
  window.localStorage.removeItem(STORAGE_KEY)
}

export async function apiError(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json()
    if (typeof data === 'object' && data !== null && 'error' in data) {
      const detail = data.error
      if (typeof detail === 'object' && detail !== null && 'message' in detail && typeof detail.message === 'string') {
        return detail.message
      }
    }
  } catch {
    // 返回统一错误文本时仍使用状态码兜底。
  }
  return `请求失败（${response.status}）`
}

export async function refreshSession(session: AuthSession, signal?: AbortSignal | null): Promise<AuthSession | null> {
  const response = await fetch('/api/auth/refresh', {
    signal,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  })
  // A temporary outage should let the user retry without losing an open editor.
  if (response.status === 401) return null
  if (!response.ok) throw new Error(await apiError(response))
  const data = await response.json() as {
    access_token?: unknown
    refresh_token?: unknown
    user?: unknown
  }
  if (!isNonEmptyString(data.access_token) || !isNonEmptyString(data.refresh_token) || !isUser(data.user)) {
    throw new Error('服务器返回的登录信息无效，请重试。')
  }
  const next = { accessToken: data.access_token, refreshToken: data.refresh_token, user: data.user }
  signal?.throwIfAborted()
  saveSession(next)
  return next
}
