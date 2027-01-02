import { useId, useState } from 'react'
import { kinds, type Draft } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import { RequestError, useAction, type RequestApi } from './WorkspaceApi'
import { confirmsReview, validReview, type Review, type ReviewChange } from './sectionReview'
import { reviewCopy } from './sectionReviewCopy'
import { validComment } from './versionDiscussion'
import './sectionReview.css'

const languageIndex = { en: 0, zh: 1, 'zh-Hant': 2 } as const
type Target = number | null

export function useSectionReview(api: RequestApi, saved: Draft | undefined, locked: boolean) {
  const [selection, setSelection] = useState<{ id: string, revision: number, section: Target }>()
  const [result, setResult] = useState<Review>()
  const request = useAction()
  const active = saved && selection?.id === saved.id && selection.revision === saved.revision
    ? selection.section : undefined
  const data = saved && result?.draft_id === saved.id && result.revision === saved.revision ? result : undefined
  const busy = locked || request.busy

  function count(section: Target) {
    if (data) return data.threads.filter(t => t.section === section).length
    const counts = saved?.review_counts
    return (section === null ? counts?.orphaned : counts?.sections[section - 1]) ?? 0
  }

  function send(section: Target, change?: ReviewChange, done?: () => void) {
    if (!saved || busy || (change && (!data || request.error))) return
    const { id, revision } = saved
    setSelection({ id, revision, section })
    void request.run(async signal => {
      const value = await api<unknown>(`/api/drafts/${id}/section-review`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        ...(change && { method: 'POST', body: JSON.stringify({ revision, version: data?.version, change }) }),
      })
      if (!validReview(value, saved) || (data && value.version < data.version) ||
          (change && data && !confirmsReview(data, value, change))) {
        throw new RequestError('Review changed.', '段落批注已变更。', 409)
      }
      return value
    }, value => {
      setResult(value)
      done?.()
    })
  }

  function toggle(section: Target) {
    if (busy) return
    if (active === section) {
      setSelection(undefined)
      request.clearError()
    } else send(section)
  }

  return { active, data, busy, pending: request.busy, error: request.error, status: request.errorStatus,
    count, toggle, send }
}

type Entry = {
  lang: GenerationHistoryLanguage
  review: ReturnType<typeof useSectionReview>
  section: Target
  label: string
}

export function SectionComments(props: Entry) {
  const { lang, review, section, label } = props
  const copy = reviewCopy[lang]
  const expanded = section === review.active
  const count = review.count(section)
  const badge = useId()
  const name = section === null ? copy.removed : copy.title
  if (section === null && !count && !expanded) return null
  return <div className="section-comments">
    <button type="button" className="section-comment-toggle" disabled={review.busy}
      aria-label={expanded ? copy.close : label} aria-expanded={expanded} aria-describedby={badge}
      onClick={() => review.toggle(section)}>
      {expanded ? copy.close : name} <span id={badge} className="section-comment-badge">{count}</span>
    </button>
    {expanded && <ThreadList {...props} />}
  </div>
}

function ThreadList({ lang, review, section, label }: Entry) {
  const copy = reviewCopy[lang]
  const [filter, setFilter] = useState<'all' | 'open' | 'resolved'>('all')
  const [body, setBody] = useState('')
  const [reply, setReply] = useState<{ id: string, text: string }>()
  const threads = review.data?.threads.filter(t => t.section === section) ?? []
  const resolved = threads.filter(t => t.resolved).length
  const counts = { all: threads.length, resolved, open: threads.length - resolved }
  const visible = threads.filter(t => filter === 'all' || t.resolved === (filter === 'resolved'))
  const disabled = review.busy || !!review.error
  const dates = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })

  function composer(text: string, update: (s: string) => void, action: ReviewChange) {
    const replying = action.kind === 'reply'
    const caption = replying ? copy.reply : copy.new
    return <div className="section-composer">
      <label>{caption}
        <textarea aria-label={caption} rows={2} value={text} dir="auto" disabled={review.pending}
          onChange={event => update(event.target.value)} />
      </label>
      {!!text && !validComment(text) && <p role="alert">{copy.limit}</p>}
      <div className="review-actions">
        <button className="secondary-button" type="button" disabled={disabled || !validComment(text)}
          onClick={() => review.send(section, action, () => {
            if (replying) setReply(undefined)
            else { setBody(''); setFilter('all') }
          })}>{replying ? copy.send : copy.add}</button>
        {replying && <button type="button" disabled={review.pending} onClick={() => setReply(undefined)}>
          {copy.cancel}
        </button>}
      </div>
    </div>
  }

  return <section className="section-review" aria-label={label}>
    <div className="review-actions">
      <strong>{label}</strong>
      <button type="button" disabled={review.busy} onClick={() => review.send(section)}>{copy.refresh}</button>
    </div>
    <p>{section === null ? copy.detached : copy.hint}</p>
    {review.pending && <p role="status">{copy.pending}</p>}
    {review.error && <p role="alert">{review.status === 409 ? copy.changed : review.status === 422 ? copy.full : copy.failed}</p>}
    {review.data && <>
      <div role="group" aria-label={copy.filter} className="review-actions">
        {(['all', 'open', 'resolved'] as const).map(key =>
          <button type="button" key={key} aria-pressed={key === filter} disabled={review.pending}
            onClick={() => setFilter(key)}>{copy[key]} · {counts[key]}</button>)}
      </div>
      {section !== null && composer(body, setBody, { kind: 'add', section, body: body.trim() })}
      {!visible.length && <p role="status">{copy.empty}</p>}
      {visible.map(thread => {
        const { comment, replies, resolved } = thread
        const id = comment.id
        const replying = reply?.id === id
        return <article key={id} data-resolved={resolved}>
          <div className="review-actions">
            <b>{resolved ? copy.resolved : copy.open}</b>
            <time dateTime={comment.created_at}>{dates.format(new Date(comment.created_at))}</time>
          </div>
          {(section === null || thread.source_revision !== review.data?.revision) && <blockquote>
            {copy.original} {thread.original_section} · {kinds[thread.source_kind][languageIndex[lang]]} · R{thread.source_revision}
            <p dir="auto">{thread.quote}</p>
          </blockquote>}
          <p className="review-text" dir="auto">{comment.body}</p>
          {replies.map(message => <div className="section-reply" key={message.id}>
            <time dateTime={message.created_at}>{dates.format(new Date(message.created_at))}</time>
            <p className="review-text" dir="auto">{message.body}</p>
          </div>)}
          <div className="review-actions">
            {!resolved && !replying && <button type="button" disabled={disabled || !!reply}
              onClick={() => setReply({ id, text: '' })}>{copy.reply}</button>}
            <button type="button" disabled={disabled || replying}
              onClick={() => review.send(section, { kind: 'resolve', thread_id: id, resolved: !resolved })}>
              {resolved ? copy.reopen : copy.resolve}
            </button>
          </div>
          {replying && composer(reply.text, text => setReply({ id, text }),
            { kind: 'reply', thread_id: id, body: reply.text.trim() })}
        </article>
      })}
    </>}
  </section>
}
