import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { apiError, clearSession, refreshSession } from './auth'
import type { AuthSession } from './auth'
import { draft, emptyFilters, kinds, listPath, pageSize, searchFilters } from './inspirations'
import type { Analysis, Filters, InboxRoute, Inspiration, Kind } from './inspirations'
import './inspirations.css'

interface SpaceProps {
  route: InboxRoute
  navigate: (path: InboxRoute, replace?: boolean) => void
  session: AuthSession
  setSession: (session: AuthSession | null) => void
}

type RequestApi = <T>(url: string, options?: RequestInit) => Promise<T>

function useInboxApi({ session, setSession }: SpaceProps): RequestApi {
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

function message(reason: unknown) {
  return reason instanceof Error && !(reason instanceof TypeError)
    ? reason.message : '暂时无法连接服务，请稍后重试。'
}

// Each list query or detail route mounts its own load, so a late result cannot replace a newer one.
function Load<T>({ api, url, children }: {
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
    <div className="inbox-state">
      <p role="alert">{error}</p>
      <button className="secondary-button" onClick={() => { setError(''); setAttempt(attempt + 1) }}>重试</button>
    </div>
  )
  if (value === undefined) return <p className="inbox-state" role="status">正在读取灵感…</p>
  return children(value, setValue)
}

function useAction() {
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

const icons: Record<Kind, string> = {
  text: 'M4 5h16M4 12h16M4 19h10',
  voice: 'M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4',
  photo: 'M3 4h18v16H3zM3 17l5-6 4 4 4-5 5 6M14 8h.01',
  story: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  humming: 'M9 17V5l12-2v12M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M21 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0',
  ambient: 'M2 9h11a3 3 0 1 0-3-3M2 13h17a2 2 0 1 0-2-2M5 17h8a2 2 0 1 1-2 2',
  video: 'M2 5h13v14H2zM15 10l7-4v12l-7-4',
  dream: 'M21 14A9.5 9.5 0 0 1 10 3a9 9 0 1 0 11 11ZM17 3v6m-3-3h6',
  diary: 'M5 3h15v18H5zM3 7h4m-4 5h4m-4 5h4m4-9h5',
}

function KindLabel({ kind }: { kind: Kind }) {
  return (
    <span className="idea-kind" data-kind={kind}>
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor"
        strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8"><path d={icons[kind]} /></svg>
      {kinds[kind] ?? kind}
    </span>
  )
}

function Timestamp({ date }: { date: string }) {
  return <time dateTime={date}>{new Date(date).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}</time>
}

function Tags({ tags, select }: { tags: string[], select: (tag: string) => void }) {
  return tags.length > 0 && (
    <div className="idea-tags">
      {tags.map(tag => <button key={tag} onClick={() => select(tag)} aria-label={`按标签筛选：${tag}`}>#{tag}</button>)}
    </div>
  )
}

function Search({ filters, set }: { filters: Filters, set: (filters: Filters) => void }) {
  const [q, setQ] = useState(filters.q)
  const [tag, setTag] = useState(filters.tag)
  const [error, setError] = useState('')
  function search(kind: Filters['kind']) {
    try {
      set(searchFilters(kind, q, tag))
      setError('')
    } catch (reason) {
      setError(message(reason))
    }
  }
  return (
    <form className="idea-search" role="search" onSubmit={e => { e.preventDefault(); search(filters.kind) }}>
      <label className="idea-query">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
        </svg>
        <input aria-label="搜索正文或标签" type="search" placeholder="搜索正文或标签" value={q}
          onChange={e => setQ(e.target.value)} />
      </label>
      <select aria-label="筛选类型" value={filters.kind} onChange={e => search(e.target.value as Filters['kind'])}>
        <option value="">全部类型</option>
        {Object.entries(kinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
      </select>
      <input aria-label="精确标签" placeholder="精确标签" value={tag} onChange={e => setTag(e.target.value)} />
      <button className="secondary-button">搜索</button>
      {error && <p className="form-error col-span-full" role="alert">{error}</p>}
    </form>
  )
}

function Inbox({ api, navigate, filters, set }: {
  api: RequestApi, navigate: SpaceProps['navigate'], filters: Filters, set: (next: Filters) => void
}) {
  const url = listPath(filters)
  const filtered = Boolean(filters.kind || filters.q || filters.tag)
  function turn(by: number) {
    set({ ...filters, page: filters.page + by })
    window.scrollTo(0, 0)
  }
  return (
    <>
      <div className="inbox-heading">
        <h1>灵感收集箱</h1>
        <button className="primary-button" onClick={() => navigate('/inspirations/new')}><span aria-hidden="true">＋ </span>新建灵感</button>
      </div>
      <Search key={`search:${url}`} filters={filters} set={set} />
      {filtered && <button className="text-button" onClick={() => set(emptyFilters)}>清除筛选 ×</button>}
      <Load<Inspiration[]> key={url} api={api} url={url}>
        {items => <>
          {items.length === 0 ? (
            <div className="inbox-state">
              <img src="/quya.svg" alt="" width="56" />
              <h2>{filtered || filters.page ? '没有找到灵感' : '从半句歌词开始'}</h2>
              <p>{filtered || filters.page ? '换个关键词，或回到全部灵感。' : '把今天的故事、画面或声音记下来，给未来的歌留一颗种子。'}</p>
              {(filtered || filters.page > 0) && <button className="secondary-button" onClick={() => set(emptyFilters)}>查看全部</button>}
            </div>
          ) : (
            <div className="idea-grid">
              {items.slice(0, pageSize).map(idea => (
                <article key={idea.id} className="idea-card">
                  <button className="idea-open" onClick={() => navigate(`/inspirations/${idea.id}`)}>
                    <span className="idea-meta"><KindLabel kind={idea.kind} /><Timestamp date={idea.created_at} /></span>
                    <span className="idea-excerpt">{idea.content}</span>
                  </button>
                  <Tags tags={idea.tags} select={tag => set({ ...filters, page: 0, tag })} />
                </article>
              ))}
            </div>
          )}
          {(filters.page > 0 || items.length > pageSize) && (
            <nav className="idea-pager" aria-label="灵感分页">
              <button className="secondary-button" disabled={!filters.page} onClick={() => turn(-1)}>上一页</button>
              第 {filters.page + 1} 页
              <button className="secondary-button" disabled={items.length <= pageSize} onClick={() => turn(1)}>下一页</button>
            </nav>
          )}
        </>}
      </Load>
    </>
  )
}

function Editor({ api, idea, onSave, cancel }: {
  api: RequestApi
  idea?: Inspiration
  onSave: (idea: Inspiration) => void
  cancel: () => void
}) {
  const [kind, setKind] = useState<Kind>(idea?.kind ?? 'text')
  const [content, setContent] = useState(idea?.content ?? '')
  const [labels, setLabels] = useState(idea?.tags.join('，') ?? '')
  const { busy, error, run } = useAction()
  const media = ['photo', 'voice', 'video', 'ambient', 'humming'].includes(kind)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(signal => api<Inspiration>(idea ? `/api/inspirations/${idea.id}` : '/api/inspirations', {
      method: idea ? 'PATCH' : 'POST',
      body: JSON.stringify(draft(kind, content, labels)),
      signal,
    }), onSave)
  }

  return (
    <form className="idea-sheet idea-editor" onSubmit={submit}>
      <h1>{idea ? '编辑灵感' : '新建灵感'}</h1>
      <fieldset disabled={busy}>
        <legend>灵感类型</legend>
        <div className="idea-options">
          {(Object.keys(kinds) as Kind[]).map(key => (
            <button type="button" aria-pressed={kind === key} key={key} onClick={() => setKind(key)}>
              <KindLabel kind={key} />
            </button>
          ))}
        </div>
        <label>
          <span>灵感内容 <small>{[...content.trim()].length} / 10000</small></span>
          {media && <small>可记录{kind === 'photo' ? '画面描述' : '内容描述或转写'}，也可粘贴素材链接。暂不上传文件。</small>}
          <textarea required rows={6} value={content} onChange={e => setContent(e.target.value)}
            placeholder={media ? '记下素材细节或链接…' : '写下刚才闪过的那句话…'} />
        </label>
        <label>标签（选填）
          <input value={labels} onChange={e => setLabels(e.target.value)} placeholder="例如：夏夜，城市，副歌" />
          <small>用中文或英文逗号分隔，最多 12 个，每个不超过 32 字。</small>
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="idea-actions">
          <button className="primary-button">{busy ? '正在保存…' : idea ? '保存修改' : '保存灵感'}</button>
          <button type="button" className="text-button" onClick={cancel}>取消</button>
        </div>
      </fieldset>
    </form>
  )
}

function Detail({ api, idea, replace, onDelete, select }: {
  api: RequestApi
  idea: Inspiration
  replace: (idea: Inspiration) => void
  onDelete: () => void
  select: (tag: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [analysis, setAnalysis] = useState<Analysis>()
  const { busy, run, error } = useAction()
  const url = `/api/inspirations/${idea.id}`

  function remove() {
    if (window.confirm('确定删除这条灵感吗？删除后无法恢复。')) {
      void run(signal => api<void>(url, { method: 'DELETE', signal }), onDelete)
    }
  }

  if (editing) return (
    <Editor api={api} idea={idea} cancel={() => setEditing(false)} onSave={next => {
      replace(next)
      setEditing(false)
    }} />
  )

  return (
    <article className="idea-sheet">
      <h1 className="sr-only">灵感详情</h1>
      <div className="idea-meta"><KindLabel kind={idea.kind} /><Timestamp date={idea.created_at} /></div>
      <p className="idea-body">{idea.content}</p>
      <Tags tags={idea.tags} select={select} />
      {idea.updated_at !== idea.created_at && <p className="idea-edited">上次编辑于 <Timestamp date={idea.updated_at} /></p>}
      <section className="idea-analysis">
        <h2>半句 · 灵感分析</h2>
        {analysis ? (
          <p role="status">{analysis.mock && '模拟结果 · '}分类为{analysis.category}，情绪为{analysis.emotion}。</p>
        ) : (
          <>
            <p>使用本地规则模拟分类与情绪识别，不消耗积分。</p>
            <button disabled={busy} className="secondary-button" onClick={() => {
              void run(signal => api<Analysis>(`${url}/analyze`, { method: 'POST', signal }), setAnalysis)
            }}>分析灵感</button>
          </>
        )}
      </section>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="idea-actions">
        <button disabled={busy} className="primary-button" onClick={() => setEditing(true)}>编辑灵感</button>
        <button disabled={busy} className="text-button" onClick={remove}>删除灵感</button>
      </div>
    </article>
  )
}

export function InspirationSpace(props: SpaceProps) {
  const { route, navigate } = props
  const api = useInboxApi(props)
  const [filters, setFilters] = useState(emptyFilters)
  const back = () => navigate('/inspirations')

  return (
    <main className="inbox">
      {route === '/inspirations' ? (
        <Inbox api={api} navigate={navigate} filters={filters} set={setFilters} />
      ) : (
        <div className="idea-page">
          <button className="text-button" onClick={back}>← 返回灵感箱</button>
          {route === '/inspirations/new' ? (
            <Editor api={api} cancel={back} onSave={idea => {
              setFilters(emptyFilters)
              navigate(`/inspirations/${idea.id}`, true)
            }} />
          ) : (
            <Load<Inspiration> api={api} url={`/api${route}`} key={route}>
              {(idea, replace) => (
                <Detail key={idea.updated_at} api={api} idea={idea} replace={replace}
                  onDelete={() => {
                    setFilters({ ...filters, page: 0 })
                    navigate('/inspirations', true)
                  }}
                  select={tag => {
                    setFilters({ ...emptyFilters, tag })
                    back()
                  }} />
              )}
            </Load>
          )}
        </div>
      )}
    </main>
  )
}
