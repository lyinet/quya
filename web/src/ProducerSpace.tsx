import { useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { AuthSession } from './auth'
import { Load, useAction, useWorkspaceApi } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { chatPayload, directionText } from './producers'
import type { Direction, ProducerRoute, ProducerSession, ProducerSummary } from './producers'
import { DraftEditor } from './DraftSpace'
import { DirectionDetails } from './DirectionDetails'
import type { DraftRoute, Source } from './drafts'
import { Locale, useText } from './locale'
import './producers.css'

interface SpaceProps {
  route: ProducerRoute
  navigate: (route: ProducerRoute | DraftRoute) => void
  session: AuthSession
  setSession: (session: AuthSession | null) => void
}

const starters = [
  ['Home', 'I used to dream about leaving home. Now I dream about going back.',
    '故乡', '想写一首回到家乡的歌，小时候想离开，长大了却想回来。'],
  ['Graduation', 'We kept saying goodbye, but nobody wanted to leave.', '毕业季', '毕业那天，我们都说着再见，却没有一个人先走。'],
  ['Rainy night', 'On the last bus, I watched the city fall asleep in the rain.', '雨夜', '凌晨两点的雨夜，我在末班车上看着城市一点点睡去。'],
]

function DirectionCard({ item, index, choose, busy }: {
  item: Direction, index: number, choose: () => void, busy: boolean
}) {
  const t = useText()
  const locale = useContext(Locale)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const feedback = copyState === 'copied' ? t('Copied', '已复制')
    : copyState === 'manual' ? t('Select the text to copy', '请手动选择文字复制')
    : t('Copy direction', '复制方案')
  async function copy() {
    try {
      await navigator.clipboard.writeText(directionText(item, locale))
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    }
  }
  return (
    <article className="direction-card">
      <div className="direction-art">
        <span>{t('Idea', '方案')} {'ABC'[index]}</span>
        <svg aria-hidden="true" viewBox="0 0 160 64" fill="none" stroke="currentColor" strokeWidth="1.2">
          {Array.from({ length: 15 }, (_, line) => (
            <path key={line} d={`M0 ${17 + line * 2} C55 ${-40 + index * 35 + line * 5} 90 ${95 - index * 30 - line * 3} 165 ${4 + line * 4}`} />
          ))}
        </svg>
      </div>
      <h3>{item.title}</h3>
      <DirectionDetails item={item} />
      <button className="primary-button" disabled={busy} onClick={choose}
        aria-label={t('Write lyrics', '写歌词') + ' · ' + item.title}>
        {t('Write lyrics', '写歌词')} ↗
      </button>
      <button className="secondary-button" onClick={copy} aria-label={t('Copy direction ', '复制方案 ') + 'ABC'[index]}>
        <span aria-live="polite">{feedback}</span>
      </button>
    </article>
  )
}

function Conversation({ api, conversation, onChange, navigate }: {
  navigate: SpaceProps['navigate']
  api: RequestApi
  conversation?: ProducerSession
  onChange: (next: ProducerSession) => void
}) {
  const t = useText()
  const [source, setSource] = useState<Source>()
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

  if (source) return <DraftEditor api={api} source={source} navigate={navigate} back={() => setSource(undefined)} />

  return (
    <>
      <section className="producer-sheet" aria-label={t('Chat with Banju', '与半句对话')}>
        {messages ? (
          <div ref={log} role="log" tabIndex={0} aria-label={t('Conversation', '对话记录')} className="producer-log">
            {messages.map(({ role, content }, index) => (
              <div key={index} className="producer-turn" data-role={role}>
                <b>{role === 'user' ? t('Me', '我') : t('Banju', '半句')}</b>
                <p>{content}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="producer-welcome">
            <h2>{t('What story would you turn into a song?', '你想把哪段故事写成歌？')}</h2>
            <p>{t('Start with a sentence. I’ll suggest three ways to tell your story through sound, style and perspective.', '一句话就能开始。聊聊你的想法，我会从曲风、声音和叙事视角给你三个方向。')}</p>
            <div className="producer-starters">
              {starters.map(([en, exampleEn, name, example]) => (
                <button key={name} className="secondary-button" disabled={busy}
                  onClick={() => { setText(t(exampleEn, example)); input.current?.focus() }}>{t(en, name)}</button>
              ))}
            </div>
          </div>
        )}
        <form onSubmit={send}>
          {full ? <p>{t('32 turns reached. Generate directions or start a new chat.', '已聊满 32 轮。你还可以生成方案，或开始新对话。')}</p> : (
            <textarea aria-label={t('Song idea', '创作想法')} ref={input} rows={3} value={text} disabled={busy}
              placeholder={conversation ? t('Add details like piano or a vocal style…', '补充一点细节，比如想要女声和钢琴…') : t('Write a story, a scene or a line of lyrics…', '写下你的故事、画面或一句歌词…')}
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
              <button type="button" className="secondary-button" onClick={() => results.current?.focus()}>{t('View directions ↓', '查看三个方向 ↓')}</button>
            ) : (
              <button type="button" className="secondary-button" disabled={busy || !!length} onClick={generate}>
                {busy && generating ? t('Sketching…', '构思中…') : t('Create three directions', '生成三个方向')}
              </button>
            ))}
            {!full && <button className="primary-button" disabled={busy || !length || length > 2000}>
              {busy && !generating ? t('Sending…', '发送中…') : t('Send', '发送')}
            </button>}
          </div>
          {conversation && length > 0 && <p className="producer-note">
            {cards ? t('Sending clears these directions. Saved drafts keep their original direction.', '发送后当前方案会清空，已保存的草稿保留原方案。') : t('Send your changes before creating directions.', '请先发送补充内容，再生成方向。')}
          </p>}
          {error && <p role="alert" className="form-error">{error}</p>}
        </form>
      </section>
      {cards && (
        <section ref={results} tabIndex={-1} className="producer-results" aria-label={t('Three directions', '三个创作方向')}>
          <h2>{t('Three directions', '三个创作方向')}</h2>
          <div className="direction-grid">
            {cards.map((item, index) => <DirectionCard item={item} index={index} key={item.title}
              busy={busy} choose={() => setSource({session_id: conversation.session_id, direction: item})} />)}
          </div>
        </section>
      )}
    </>
  )
}

function Recent({ api, navigate }: { api: RequestApi, navigate: SpaceProps['navigate'] }) {
  const t = useText()
  const [page, setPage] = useState(0)
  const url = `/api/producers?limit=7&offset=${page * 6}`
  return (
    <Load<ProducerSummary[]> api={api} key={url} url={url} loading={t('Opening conversations…', '正在读取历史对话…')}>
      {items => (items.length > 0 || page > 0) && (
        <section className="producer-recent" aria-label={t('Recent conversations', '历史对话')}>
          <h2>{t('Recent conversations', '历史对话')}</h2>
          {items.slice(0, 6).map(item => (
            <button key={item.session_id} onClick={() => navigate(`/producers/${item.session_id}`)}>
              <span>{item.topic}</span><span aria-hidden="true">↗</span>
            </button>
          ))}
          <div className="flex justify-end gap-5">
            {page > 0 && <button className="text-button" onClick={() => setPage(page - 1)}>{t('Previous', '上一页')}</button>}
            {items.length > 6 && <button className="text-button" onClick={() => setPage(page + 1)}>{t('Next', '下一页')}</button>}
          </div>
        </section>
      )}
    </Load>
  )
}

export function ProducerSpace(props: SpaceProps) {
  const t = useText()
  const { route, navigate } = props
  const api = useWorkspaceApi(props)
  return (
    <main className="producer">
      <div className="producer-heading">
        <div>
          <p>{t('AI producer · Local mock', 'AI 音乐制作人 · 本地模拟')}</p>
          <h1>{t('Chat with Banju', '和半句聊聊')}</h1>
        </div>
        <div className="producer-actions">
          <button className="secondary-button" onClick={() => navigate('/drafts')}>{t('Lyric drafts', '歌词草稿')}</button>
          {route !== '/producers' && (
            <button className="secondary-button" onClick={() => navigate('/producers')}>{t('New chat & history', '新对话与历史')}</button>
          )}
        </div>
      </div>
      {route === '/producers' ? (
        <>
          <Conversation navigate={navigate} api={api} onChange={next => navigate(`/producers/${next.session_id}`)} />
          <Recent api={api} navigate={navigate} />
        </>
      ) : (
        <Load<ProducerSession> api={api} key={route} url={`/api${route}`} loading={t('Opening conversation…', '正在恢复对话…')}>
          {(session, replace) => <Conversation navigate={navigate} api={api} conversation={session} onChange={replace} />}
        </Load>
      )}
    </main>
  )
}
