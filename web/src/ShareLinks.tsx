import { useState } from 'react'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { shareCopy, validShareToken } from './shareCopy'
import type { ShareLanguage } from './shareCopy'
import './shares.css'

type Link = { id: string, created_at: string, expires_at: string }
type Issued = { link: Link, token: string }
type Props = { api: RequestApi, lang: ShareLanguage, scope: 'project' | 'version', id: string, name: string }

function validLink(value: unknown): value is Link {
  const item = value as Link
  return typeof item?.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id) &&
    typeof item.created_at === 'string' && typeof item.expires_at === 'string' &&
    Date.parse(item.created_at) < Date.parse(item.expires_at)
}

function validList(value: unknown): value is Link[] {
  return Array.isArray(value) && value.every(validLink)
}

function NewLink({ token, lang }: { token: string, lang: ShareLanguage }) {
  const c = shareCopy[lang]
  const [notice, setNotice] = useState<'copied' | 'manual'>()
  const url = window.location.origin + '/share#' + token
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setNotice('copied')
    } catch {
      setNotice('manual')
    }
  }
  return <div className="share-result">
    <p>{c.once}</p>
    <input aria-label={c.link} readOnly value={url} onFocus={e => e.target.select()} />
    <button type="button" className="secondary-button" onClick={copy}>{c.copy}</button>
    {notice && <span role="status">{c[notice]}</span>}
  </div>
}

function Manager({ api, lang, scope, url, links, replace }: Pick<Props, 'api' | 'lang' | 'scope'> & {
  url: string, links: Link[], replace: (links: Link[]) => void
}) {
  const c = shareCopy[lang]
  const [duration, setDuration] = useState(86400)
  const [issued, setIssued] = useState<Issued>()
  const [revoked, setRevoked] = useState(false)
  const { run, busy, error } = useAction()
  const date = (value: string) => new Date(value).toLocaleString(lang)

  function create() {
    setRevoked(false)
    void run(async signal => {
      const result = await api<Issued>(url, { method: 'POST', signal,
        body: JSON.stringify({ expires_in_seconds: duration }) })
      if (!validLink(result?.link) || !validShareToken(result.token)) throw new TypeError()
      return result
    }, result => {
      setIssued(result)
      replace([result.link, ...links])
    })
  }

  function revoke(id: string) {
    setRevoked(false)
    void run(async signal => {
      const response = await api('/api/shares/' + id, { method: 'DELETE', signal })
      if (response !== undefined) throw new TypeError()
    }, () => {
      if (issued?.link.id === id) setIssued(undefined)
      replace(links.filter(link => link.id !== id))
      setRevoked(true)
    })
  }

  return <div className="share-manager">
    <p>{scope === 'project' ? c.projectScope : c.versionScope}</p>
    <p>{c.privacy}</p>
    <div className="share-options">
      <label>{c.duration}
        <select disabled={busy} aria-label={c.duration} value={duration} onChange={e => setDuration(Number(e.target.value))}>
          <option value="3600">{c.hour}</option><option value="86400">{c.day}</option>
          <option value="604800">{c.week}</option><option value="2592000">{c.month}</option>
        </select>
      </label>
      <button type="button" className="secondary-button" disabled={busy} onClick={create}>{c.create}</button>
    </div>
    {error && <p role="alert" className="form-error">{c.failed}</p>}
    {revoked && <p role="status">{c.revoked}</p>}
    <strong>{c.active} · {links.length}</strong>
    {!links.length && <p>{c.empty}</p>}
    {links.map(link => <div className="share-record" key={link.id}>
      <div className="share-options">
        <span>{c.created} {date(link.created_at)} · {c.expires} {date(link.expires_at)}</span>
        <button type="button" className="text-button" aria-label={c.revoke + ' · ' + date(link.created_at)}
          disabled={busy} onClick={() => revoke(link.id)}>{c.revoke}</button>
      </div>
      {issued?.link.id === link.id && <NewLink token={issued.token} lang={lang} />}
    </div>)}
  </div>
}

export function ShareLinks({ api, scope, id, name, lang }: Props) {
  const [open, setOpen] = useState(false)
  const c = shareCopy[lang]
  const title = open ? c.close : c[scope]
  const url = '/api/shares/' + scope + '/' + encodeURIComponent(id)
  return <div className="share-tools" lang={lang}>
    <button type="button" className="text-button" aria-expanded={open} aria-label={title + ' · ' + name}
      onClick={() => setOpen(!open)}>{title}</button>
    {open && <Load<Link[]> api={api} key={url} url={url} loading={c.loading} validate={validList}
      errorCopy={{ failed: c.failed, retry: c.retry }}>
      {(links, replace) => <Manager api={api} lang={lang} scope={scope} url={url} links={links} replace={replace} />}
    </Load>}
  </div>
}
