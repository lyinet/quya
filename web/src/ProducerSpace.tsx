import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { AuthSession } from './auth'
import { Load, useAction, useWorkspaceApi } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { chatPayload, directionText } from './producers'
import type { Direction, ProducerRoute, ProducerSession, ProducerSummary } from './producers'
import './producers.css'

interface SpaceProps {
  route: ProducerRoute
  navigate: (route: ProducerRoute) => void
  session: AuthSession
  setSession: (session: AuthSession | null) => void
}

const starters = [
  ['故乡', '想写一首回到家乡的歌，小时候想离开，长大了却想回来。'],
  ['毕业季', '毕业那天，我们都说着再见，却没有一个人先走。'],
  ['雨夜', '凌晨两点的雨夜，我在末班车上看着城市一点点睡去。'],
]

function DirectionCard({ item, index }: { item: Direction, index: number }) {
  const [feedback, setFeedback] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(directionText(item))
      setFeedback('已复制')
    } catch {
      setFeedback('请手动选择文字复制')
    }
  }
  return (
    <article className="direction-card">
      <div className="direction-art">
        <span>方案 {'ABC'[index]}</span>
        <svg aria-hidden="true" viewBox="0 0 160 64" fill="none" stroke="currentColor" strokeWidth="1.2">
          {Array.from({ length: 15 }, (_, line) => (
            <path key={line} d={`M0 ${17 + line * 2} C55 ${-40 + index * 35 + line * 5} 90 ${95 - index * 30 - line * 3} 165 ${4 + line * 4}`} />
          ))}
        </svg>
      </div>
      <h3>{item.title}</h3>
      <dl>
        <dt>曲风</dt><dd>{item.genre}</dd>
        <dt>情绪</dt><dd>{item.mood}</dd>
        <dt>乐器</dt><dd>{item.instruments.join('、')}</dd>
        <dt>演唱</dt><dd>{item.vocals}</dd>
        <dt>视角</dt><dd>{item.perspective}</dd>
      </dl>
      <button className="secondary-button" onClick={copy} aria-label={`复制方案 ${'ABC'[index]}`}>
        <span aria-live="polite">{feedback || '复制方案'}</span>
      </button>
    </article>
  )
}

function Conversation({ api, conversation, onChange }: {
  api: RequestApi
  conversation?: ProducerSession
  onChange: (next: ProducerSession) => void
}) {
  const [text, setText] = useState('')
  const [generating, setGenerating] = useState(false)
  const { busy, run, error } = useAction()
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const results = useRef<HTMLElement>(null)
  const messages = conversation?.messages
  const cards = conversation?.directions
  const length = [...text.trim()].length
  const full = messages && messages.length >= 64

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages])

  useEffect(() => {
    if (cards && generating) results.current?.focus()
  }, [cards, generating])

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || full || !length) return
    setGenerating(false)
    void run(signal => api<ProducerSession>('/api/producers/chat', {
      method: 'POST', signal, body: JSON.stringify(chatPayload(text, conversation?.session_id)),
    }), next => {
      setText('')
      onChange(next)
    })
  }

  function generate() {
    if (!conversation || busy || length) return
    setGenerating(true)
    void run(signal => api<ProducerSession>(`/api/producers/${conversation.session_id}/directions`, {
      method: 'POST', signal,
    }), onChange)
  }

  return (
    <>
      <section className="producer-sheet" aria-label="与半句对话">
        {messages ? (
          <div ref={log} role="log" tabIndex={0} aria-label="对话记录" className="producer-log">
            {messages.map(({ role, content }, index) => (
              <div key={index} className="producer-turn" data-role={role}>
                <b>{role === 'user' ? '我' : '半句'}</b>
                <p>{content}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="producer-welcome">
            <h2>你想把哪段故事写成歌？</h2>
            <p>一句话就能开始。聊聊你的想法，我会从曲风、声音和叙事视角给你三个方向。</p>
            <div className="producer-starters">
              {starters.map(([name, example]) => (
                <button key={name} className="secondary-button" disabled={busy}
                  onClick={() => { setText(example); input.current?.focus() }}>{name}</button>
              ))}
            </div>
          </div>
        )}
        <form onSubmit={send}>
          {full ? <p>已聊满 32 轮。你还可以生成方案，或开始新对话。</p> : (
            <textarea aria-label="创作想法" ref={input} rows={3} value={text} disabled={busy}
              placeholder={conversation ? '补充一点细节，比如想要女声和钢琴…' : '写下你的故事、画面或一句歌词…'}
              onChange={event => setText(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }} />
          )}
          <div className="producer-actions">
            {!full && <span className={length > 2000 ? 'form-error' : ''}>{length} / 2000</span>}
            {conversation && (cards ? (
              <button type="button" className="secondary-button" onClick={() => results.current?.focus()}>查看三个方向 ↓</button>
            ) : (
              <button type="button" className="secondary-button" disabled={busy || !!length} onClick={generate}>
                {busy && generating ? '构思中…' : '生成三个方向'}
              </button>
            ))}
            {!full && <button className="primary-button" disabled={busy || !length || length > 2000}>
              {busy && !generating ? '发送中…' : '发送'}
            </button>}
          </div>
          {conversation && length > 0 && <p className="producer-note">
            {cards ? '发送后会清空当前方案，你可以按新想法重新生成。' : '请先发送补充内容，再生成方向。'}
          </p>}
          {error && <p role="alert" className="form-error">{error}</p>}
        </form>
      </section>
      {cards && (
        <section ref={results} tabIndex={-1} className="producer-results" aria-label="三个创作方向">
          <h2>三个创作方向</h2>
          <div className="direction-grid">
            {cards.map((item, index) => <DirectionCard item={item} index={index} key={item.title} />)}
          </div>
        </section>
      )}
    </>
  )
}

function Recent({ api, navigate }: { api: RequestApi, navigate: SpaceProps['navigate'] }) {
  const [page, setPage] = useState(0)
  const url = `/api/producers?limit=7&offset=${page * 6}`
  return (
    <Load<ProducerSummary[]> api={api} key={url} url={url} loading="正在读取历史对话…">
      {items => (items.length > 0 || page > 0) && (
        <section className="producer-recent" aria-label="历史对话">
          <h2>历史对话</h2>
          {items.slice(0, 6).map(item => (
            <button key={item.session_id} onClick={() => navigate(`/producers/${item.session_id}`)}>
              <span>{item.topic}</span><span aria-hidden="true">↗</span>
            </button>
          ))}
          <div className="flex justify-end gap-5">
            {page > 0 && <button className="text-button" onClick={() => setPage(page - 1)}>上一页</button>}
            {items.length > 6 && <button className="text-button" onClick={() => setPage(page + 1)}>下一页</button>}
          </div>
        </section>
      )}
    </Load>
  )
}

export function ProducerSpace(props: SpaceProps) {
  const { route, navigate } = props
  const api = useWorkspaceApi(props)
  return (
    <main className="producer">
      <div className="producer-heading">
        <div>
          <p>AI 音乐制作人 · 本地模拟</p>
          <h1>和半句聊聊</h1>
        </div>
        {route !== '/producers' && (
          <button className="secondary-button" onClick={() => navigate('/producers')}>新对话与历史</button>
        )}
      </div>
      {route === '/producers' ? (
        <>
          <Conversation api={api} onChange={next => navigate(`/producers/${next.session_id}`)} />
          <Recent api={api} navigate={navigate} />
        </>
      ) : (
        <Load<ProducerSession> api={api} key={route} url={`/api${route}`} loading="正在恢复对话…">
          {(session, replace) => <Conversation api={api} conversation={session} onChange={replace} />}
        </Load>
      )}
    </main>
  )
}
