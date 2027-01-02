import { useEffect, useState } from 'react'
import { kinds, validSections } from './drafts'
import type { Section } from './drafts'
import { shareCopy, shareLanguages, validShareToken } from './shareCopy'
import type { ShareLanguage } from './shareCopy'
import './shares.css'

type Page = {
  project_name: string
  expires_in_ms: number
  versions: {
    song_title: string, version_number: number, revision: number | null, is_release: boolean, sections: Section[]
  }[]
}

function validPage(page: Page) {
  return typeof page?.project_name === 'string' && Number.isSafeInteger(page.expires_in_ms) &&
    page.expires_in_ms > 0 && page.expires_in_ms <= 2592000000 && Array.isArray(page.versions) &&
    page.versions.every(v => typeof v?.song_title === 'string' && Number.isSafeInteger(v.version_number) &&
      (v.revision === null || Number.isSafeInteger(v.revision)) && typeof v.is_release === 'boolean' &&
      Array.isArray(v.sections) && v.sections.every(s => validSections([s])))
}

function Lyrics({ token, lang }: { token: string, lang: ShareLanguage }) {
  const c = shareCopy[lang]
  const [page, setPage] = useState<Page | 'loading' | 'offline' | 'unavailable'>('loading')
  useEffect(() => {
    if (!validShareToken(token)) return
    const controller = new AbortController()
    const { signal } = controller
    const started = performance.now()
    let poll: ReturnType<typeof setTimeout>
    let expiry: ReturnType<typeof setTimeout>
    let deadline: ReturnType<typeof setTimeout>
    function stop() {
      controller.abort()
      clearTimeout(poll)
      clearTimeout(expiry)
      clearTimeout(deadline)
    }
    function hide(reason: 'offline' | 'unavailable') {
      if (signal.aborted) return
      stop()
      setPage(reason)
    }
    function expireAt(ttl: number) {
      const remaining = ttl - (performance.now() - started)
      if (remaining <= 0) return hide('unavailable')
      // Thirty-day grants exceed the maximum browser timeout.
      expiry = setTimeout(() => expireAt(ttl), Math.min(remaining, 2147483647))
    }
    async function read(method: 'GET' | 'HEAD') {
      deadline = setTimeout(() => hide('offline'), 10000)
      try {
        const response = await fetch('/api/shared', {
          method, signal, headers: { 'X-Quya-Share': token }, credentials: 'omit',
          redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        })
        if (signal.aborted) return
        if (response.status === 404) return hide('unavailable')
        if (response.status !== (method === 'GET' ? 200 : 204)) return hide('offline')
        if (method === 'GET') {
          const value: Page = await response.json()
          if (signal.aborted) return
          if (!validPage(value)) return hide('offline')
          expireAt(value.expires_in_ms)
          if (signal.aborted) return
          setPage(value)
        }
        poll = setTimeout(() => void read('HEAD'), 5000)
      } catch {
        hide('offline')
      } finally {
        clearTimeout(deadline)
      }
    }
    void read('GET')
    return stop
  }, [token])

  if (!validShareToken(token)) return <p role="alert">{c.unavailable}</p>
  if (typeof page === 'string') return <p role={page === 'loading' ? 'status' : 'alert'}>{c[page]}</p>
  return <>
    <h1>{page.project_name}</h1>
    {page.versions.length === 0 && <p>{c.noVersions}</p>}
    {page.versions.map((version, i) => <article key={i}>
      <h2>{version.song_title} · V{version.version_number}</h2>
      <small>{[version.is_release && c.release, version.revision && c.revision + ' ' + version.revision].filter(Boolean).join(' · ')}</small>
      {version.sections.length === 0 && <p>{c.noLyrics}</p>}
      {version.sections.map((section, j) => <section key={j}>
        <h3>{kinds[section.kind][shareLanguages.indexOf(lang)]}</h3>
        {!!section.chords?.length && <b>{section.chords.join(' · ')}</b>}
        <p>{section.text}</p>
      </section>)}
    </article>)}
  </>
}

export function SharedPage() {
  const [lang, setLang] = useState<ShareLanguage>('en')
  const [token, setToken] = useState(() => window.location.hash.slice(1))
  const [hidden, setHidden] = useState(false)
  const c = shareCopy[lang]
  useEffect(() => {
    const change = () => setToken(window.location.hash.slice(1))
    const hide = () => setHidden(true)
    const show = () => setHidden(false)
    const visibility = () => setHidden(document.hidden)
    window.addEventListener('hashchange', change)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  return <main className="page shared-page" lang={lang}>
    <div>
      <header>
        <strong>Quya · {c.title} · {c.readOnly}</strong>
        <select aria-label={c.language} value={lang} onChange={e => setLang(e.target.value as ShareLanguage)}>
          <option value="en">English</option><option value="zh">简体中文</option><option value="zh-Hant">繁體中文</option>
        </select>
      </header>
      {!hidden && <Lyrics key={token} token={token} lang={lang} />}
    </div>
  </main>
}
