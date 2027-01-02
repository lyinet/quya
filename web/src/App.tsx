import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { DraftLeaveGuard, DraftSpace } from './DraftSpace'
import { SharedPage } from './SharedPage'
import { draftHistoryCorrection, isDraftRoute } from './drafts'
import type { DraftRoute } from './drafts'
import { language } from './language'
import { Locale, useText } from './locale'
import { ProfileAccount } from './ProviderProfiles'
import { ProviderSettings } from './ProviderSettings'
import { providerHealthCopy } from './providerHealth'
import { CreditAuditPage } from './CreditAuditPage'
import { auditCopy } from './creditAuditCopy'
import { ServiceStatus } from './ServiceStatus'
import { ProducerSpace } from './ProducerSpace'
import { isProducerRoute } from './producers'
import type { ProducerRoute } from './producers'
import { InspirationSpace } from './InspirationSpace'
import { isInboxRoute } from './inspirations'
import type { InboxRoute } from './inspirations'
import { apiError, clearSession, isUser, readSession, refreshSession, saveSession } from './auth'
import type { AuthSession, User } from './auth'

type WorkspaceRoute = '/credits' | '/settings/providers' | InboxRoute | ProducerRoute | DraftRoute
type Route = '/' | '/login' | '/register' | '/me' | WorkspaceRoute

function isWorkspaceRoute(value: unknown): value is WorkspaceRoute {
  return value === '/credits' || value === '/settings/providers' ||
    isInboxRoute(value) || isProducerRoute(value) || isDraftRoute(value)
}

type Navigate = (path: Route, replace?: boolean) => void

function currentRoute(): Route {
  const path = window.location.pathname
  return path === '/login' || path === '/register' || path === '/me' || isWorkspaceRoute(path) ? path : '/'
}

function Album() {
  return (
    <div className="album" aria-hidden="true">
      <div className="record">
        <div className="label"><img src="/quya.svg" alt="" /></div>
      </div>
      <div className="sleeve">
        <svg viewBox="0 0 340 340" fill="none">
          <text x="22" y="88" fill="currentColor" fontFamily="Arial, sans-serif" fontSize="86" fontWeight="bold" letterSpacing="-7">Quya</text>
          <path fill="currentColor" d="M290 24q1 23 24 24-23 1-24 24-1-23-24-24 23-1 24-24Z"/>
          {Array.from({ length: 26 }, (_, i) => (
            <path key={i} stroke="currentColor" strokeWidth="1.6"
              d={`M-20 ${147+i*6} C100 ${8+i*13} 200 ${410-i*10} 360 ${138+i*3.9}`} />
          ))}
          <g fill="currentColor" fontFamily="monospace" fontSize="10" letterSpacing="1">
            <text x="23" y="315">QUYA STUDIO</text>
            <text x="317" y="315" textAnchor="end">VOL. 01</text>
          </g>
        </svg>
      </div>
    </div>
  )
}

function Features() {
  const t = useText()
  return (
    <section aria-label={t('Product preview', '产品预览')} className="grid gap-4 md:grid-cols-2 lg:gap-6">
      <details>
        <summary>
          <svg className="assistant" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M8 25l-4 3 1.5-7A12 12 0 1 1 8 25Z" />
            <path d="M10 14v4m4-8v12m4-10v8m4-6v4" />
          </svg>
          <span><strong>{t('Banju', '半句')}</strong>{t('An AI producer to help shape your ideas into songs', '陪你把零散的灵感写成歌的 AI 音乐制作人')}</span>
        </summary>
        <p>{t('Bring a line or a melody. Explore genres, voices and perspectives with Banju to find your chorus.', '只记得一句歌词，或一段模糊的旋律？半句将从你的故事出发，和你一起推敲歌词、探索曲风，找到想听的那段副歌。')}</p>
      </details>
      <details>
        <summary>
          <svg className="studio" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M6 4v4m0 6v14M16 4v14m0 6v4M26 4v7m0 6v11" />
            <circle cx="6" cy="11" r="3" /><circle cx="16" cy="21" r="3" /><circle cx="26" cy="14" r="3" />
          </svg>
          <span><strong>Quya Studio</strong>{t('Arrange, mix and polish your music', '从编曲到混音，细细打磨作品的专业工作室')}</span>
        </summary>
        <p>{t('The planned studio will let you compare directions, adjust rhythm and vocals, and revisit each version.', '在规划中的工作台里，你可以对比不同编曲，调整节奏、乐器和人声。每次修改都会留下一个可回听的版本。')}</p>
      </details>
    </section>
  )
}

function Header({ dark, setDark, session, navigate, toggleLanguage }: {
  toggleLanguage: () => void
  dark: boolean
  setDark: (dark: boolean) => void
  session: AuthSession | null
  navigate: Navigate
}) {
  const t = useText()
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 py-6 sm:py-8">
      <button className="brand-mark" onClick={() => navigate('/')} aria-label={t('Quya home', '回到曲芽音乐首页')}>
        <img className="w-8 sm:w-10" src="/quya.svg" alt="" />
        {t('Quya Music', '曲芽音乐 · Quya')}
      </button>
      <div className="flex flex-wrap items-center gap-2 whitespace-nowrap sm:gap-5">
        <div className={session ? 'hidden sm:block' : undefined}><ServiceStatus /></div>
        {session && <button className="account-link" onClick={() => navigate('/producers')}>{t('Banju', '半句')}</button>}
        {session && <button className="account-link" onClick={() => navigate('/inspirations')}>{t('Ideas', '灵感箱')}</button>}
        {session && <button className="account-link" onClick={() => navigate('/credits')}>
          {t(auditCopy.en.link, auditCopy['zh-CN'].link)}
        </button>}
        {session && <button className="account-link" onClick={() => navigate('/settings/providers')}>
          {t(providerHealthCopy.en.link, providerHealthCopy['zh-CN'].link)}
        </button>}
        {session ? (
          <button className="account-link" onClick={() => navigate('/me')}>{t('Account', '我的')}</button>
        ) : (
          <button className="account-link" onClick={() => navigate('/login')}>{t('Sign in', '登录')}</button>
        )}
        <button className="account-link" onClick={toggleLanguage} aria-label={t('Switch to Chinese', '切换到英文')}>
          {t('中文', 'EN')}
        </button>
        <button className="theme-switch" onClick={() => setDark(!dark)}
          aria-label={dark ? t('Switch to light mode', '切换至浅色模式') : t('Switch to dark mode', '切换至深色模式')}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            {dark
              ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>
              : <path d="M21 13A9 9 0 1 1 11 3a9 9 0 0 0 10 10Z" />}
          </svg>
        </button>
      </div>
    </header>
  )
}

function Home({ navigate, session }: { navigate: Navigate, session: AuthSession | null }) {
  const t = useText()
  return (
    <main className="pb-14">
      <section className="hero grid items-center md:grid-cols-2">
        <div>
          <div className="eyebrow flex items-center gap-3 text-sm font-semibold tracking-widest">
            <svg width="28" height="24" viewBox="0 0 28 24" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
              <path d="M2 10v4m6-9v14M14 2v20m6-15v10m6-7v4" />
            </svg>
            {t('AI music studio', 'AI 原生音乐创作工作室')}
          </div>
          <h1>{t('Turn an idea', '让每一个灵感，')}<br />{t('into ', '生长成')}<em>{t('music.', '音乐。')}</em></h1>
          <p className="intro">{t('Start with a line or a hum. Explore new sounds with AI and make a song of your own.', '从半句歌词、一段哼唱开始，和 AI 一起探索声音的可能，创作真正属于你的音乐。')}</p>
          <div className="hero-actions">
            <button className="primary-button" onClick={() => navigate(session ? '/me' : '/register')}>
              {session ? t('My workspace', '进入我的空间') : t('Start creating', '开始创作')}
            </button>
            {!session && <button className="secondary-button" onClick={() => navigate('/login')}>{t('Sign in', '已有账号，登录')}</button>}
          </div>
        </div>
        <Album />
      </section>
      <Features />
    </main>
  )
}

function AuthForm({ mode, navigate, onAuthenticated }: {
  mode: 'login' | 'register'
  navigate: Navigate
  onAuthenticated: (session: AuthSession) => void
}) {
  const t = useText()
  const isRegister = mode === 'register'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(isRegister
          ? { email, password, display_name: displayName || undefined }
          : { email, password }),
      })
      if (!response.ok) throw new Error(await apiError(response))
      const data = await response.json() as {
        access_token?: unknown
        refresh_token?: unknown
        user?: User
      }
      if (typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string' || !isUser(data.user)) {
        throw new Error(t('Invalid sign-in response', '服务器返回的登录信息无效'))
      }
      const session = { accessToken: data.access_token, refreshToken: data.refresh_token, user: data.user }
      saveSession(session)
      onAuthenticated(session)
      const from = window.history.state?.from
      navigate(isWorkspaceRoute(from) ? from : '/me', true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Connection failed. Please retry.', '网络连接失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="auth-main">
      <div className="auth-card">
        <div className="auth-heading">
          <span className="eyebrow">{t('Quya Music', '曲芽音乐 · Quya')}</span>
          <h1>{isRegister ? t('Create an account', '种下你的第一颗芽') : t('Welcome back', '欢迎回来')}</h1>
          <p>{isRegister ? t('Save your ideas, lyrics and songs.', '注册后保存你的创作灵感与音乐作品。') : t('Sign in to keep writing.', '登录后继续你的音乐创作。')}</p>
        </div>
        <form onSubmit={submit} className="auth-form">
          {isRegister && <label>{t('Display name', '昵称')}<input value={displayName} onChange={event => setDisplayName(event.target.value)} placeholder={t('What should we call you?', '你希望别人怎样称呼你')} maxLength={80} /></label>}
          <label>{t('Email', '邮箱')}<input type="email" required autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" /></label>
          <label>{t('Password', '密码')}<input type="password" required minLength={8} maxLength={128} autoComplete={isRegister ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} placeholder={t('At least 8 characters', '至少 8 个字符')} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button auth-submit" disabled={submitting}>{submitting ? t('Working…', '处理中…') : isRegister ? t('Create account', '注册并开始') : t('Sign in', '登录')}</button>
        </form>
        <p className="auth-switch">{isRegister ? t('Already have an account?', '已经有账号？') : t('New to Quya?', '还没有账号？')} <button onClick={() => navigate(isRegister ? '/login' : '/register')}>{isRegister ? t('Sign in', '去登录') : t('Register', '注册一个')}</button></p>
      </div>
    </main>
  )
}

function MyPage({ session, setSession, navigate }: {
  session: AuthSession | null
  setSession: (session: AuthSession | null) => void
  navigate: Navigate
}) {
  const t = useText()
  const [user, setUser] = useState<User | null>(session?.user ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    async function load() {
      if (!session) {
        navigate('/login')
        return
      }
      setLoading(true)
      setError('')
      let current = session
      let response = await fetch('/api/auth/me', { headers: { authorization: `Bearer ${current.accessToken}` } })
      if (response.status === 401) {
        const refreshed = await refreshSession(current)
        if (refreshed) {
          current = refreshed
          setSession(refreshed)
          response = await fetch('/api/auth/me', { headers: { authorization: `Bearer ${current.accessToken}` } })
        }
      }
      if (!active) return
      if (response.ok) {
        const next = await response.json() as User
        setUser(next)
        setLoading(false)
      } else {
        clearSession()
        setSession(null)
        setLoading(false)
        setError(response.status === 401 ? t('Session expired. Please sign in again.', '登录已失效，请重新登录。') : await apiError(response))
      }
    }
    void load().catch(() => {
      if (active) {
        setLoading(false)
        setError(t('Unable to connect. Please retry.', '暂时无法连接服务，请稍后重试。'))
      }
    })
    return () => { active = false }
  }, [navigate, setSession, session, t])

  function logout() {
    clearSession()
    setSession(null)
    navigate('/')
  }

  return (
    <main className="auth-main">
      <div className="account-card">
        <span className="eyebrow">{t('My workspace', '我的空间')}</span>
        <h1>{loading ? t('Opening…', '正在打开…') : t('Hello, ', '你好，') + (user?.display_name ?? t('creator', '创作者'))}</h1>
        {user && <p className="account-email">{user.email}</p>}
        <div className="placeholder-panel">
          <strong>{t('Banju · AI producer', '半句 · AI 音乐制作人')}</strong>
          <p>{t('Share a story and explore three directions.', '聊聊你的故事，试试三种不同的曲风和视角。')}</p>
          <button className="primary-button mt-4" onClick={() => navigate('/producers')}>{t('Chat with Banju', '和半句聊聊')}</button>
        </div>
        <div className="placeholder-panel">
          <strong>{t('Lyric drafts', '歌词草稿')}</strong>
          <p>{t('Reopen a song with its saved direction and lyrics.', '恢复已保存的创作方向与歌词段落。')}</p>
          <button className="primary-button mt-4" onClick={() => navigate('/drafts')}>{t('Open drafts', '打开草稿')}</button>
        </div>
        <div className="placeholder-panel">
          <strong>{t('Idea inbox', '灵感收集箱')}</strong>
          <p>{t('Save a lyric, a story or a sound you heard.', '记下半句歌词、一个故事，或刚刚听见的声音。')}</p>
          <button className="primary-button mt-4" onClick={() => navigate('/inspirations')}>{t('Open inbox', '打开灵感箱')}</button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="account-actions">
          <button className="secondary-button" onClick={() => navigate('/')}>{t('Home', '回到首页')}</button>
          <button className="text-button" onClick={logout}>{t('Sign out', '退出登录')}</button>
        </div>
      </div>
    </main>
  )
}

export function App() {
  // A public link must never initialize the signed-in workspace or read storage.
  if (/^\/share(?:\/|$)/.test(window.location.pathname)) return <SharedPage />
  return <WorkspaceApp />
}

function WorkspaceApp() {
  const [locale, setLocale] = useState(() => language(localStorage.getItem('quya.language')))
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'
    document.title = locale === 'zh' ? '曲芽音乐 · Quya' : 'Quya Music'
    localStorage.setItem('quya.language', locale)
  }, [locale])
  const [dark, setDark] = useState(false)
  const [path, setRoute] = useState<Route>(currentRoute)
  const [session, setSession] = useState<AuthSession | null>(() => readSession())
  const route = !session && isWorkspaceRoute(path) ? '/login' : path
  const draftGuard = useRef<(() => boolean) | null>(null)
  const position = useRef(0)

  useEffect(() => {
    const history = window.history
    position.current = history.state?.position ?? 0
    history.replaceState({ ...history.state, position: position.current }, '')
    const onPopState = () => {
      const next = history.state?.position ?? position.current - 1
      const correction = draftHistoryCorrection(position.current, next, draftGuard.current)
      if (correction) {
        history.go(correction)
        return
      }
      position.current = next
      setRoute(currentRoute())
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = useCallback((path: Route, replace = false) => {
    const from = window.history.state?.from
    const state = (path === '/login' || path === '/register') && isWorkspaceRoute(from) ? { from } : {}
    if (replace) window.history.replaceState({ ...state, position: position.current }, '', path)
    else if (window.location.pathname !== path) {
      position.current += 1
      window.history.pushState({ ...state, position: position.current }, '', path)
    }
    setRoute(path)
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    if (route === '/login' && isWorkspaceRoute(path)) {
      window.history.replaceState({ from: path, position: position.current }, '', route)
    }
  }, [route, path])

  let content
  if (route === '/login' || route === '/register') {
    content = <AuthForm mode={route.slice(1) as 'login' | 'register'} navigate={navigate} onAuthenticated={setSession} />
  } else if (route === '/me') {
    content = <MyPage session={session} setSession={setSession} navigate={navigate} />
  } else if (route === '/credits') {
    content = session && <CreditAuditPage session={session} setSession={setSession} />
  } else if (route === '/settings/providers') {
    content = session && <ProviderSettings key={session.user.id} session={session} setSession={setSession} />
  } else if (isDraftRoute(route)) {
    content = session && <DraftSpace key={session.user.id} route={route} navigate={navigate} session={session} setSession={setSession} />
  } else if (isProducerRoute(route)) {
    content = session && <ProducerSpace key={session.user.id} route={route} navigate={navigate} session={session} setSession={setSession} />
  } else if (isInboxRoute(route)) {
    content = session && <InspirationSpace key={session.user.id} route={route} navigate={navigate} session={session} setSession={setSession} />
  } else {
    content = <Home navigate={navigate} session={session} />
  }

  function navigateFromHeader(next: Route) {
    if (next === path || draftGuard.current?.() !== false) navigate(next)
  }

  return (
    <Locale.Provider value={locale}>
      <DraftLeaveGuard.Provider value={draftGuard}>
        <div className="page min-h-svh" data-theme={dark ? 'dark' : 'light'}>
          <div className="mx-auto max-w-[1240px] px-5 sm:px-10 lg:px-14">
            <Header toggleLanguage={() => setLocale(locale === 'zh' ? 'en' : 'zh')} dark={dark}
              setDark={setDark} session={session} navigate={navigateFromHeader} />
            <ProfileAccount.Provider value={session?.user.id}>{content}</ProfileAccount.Provider>
          </div>
        </div>
      </DraftLeaveGuard.Provider>
    </Locale.Provider>
  )
}
