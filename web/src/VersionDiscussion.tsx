import { useState } from 'react'
import type { VersionLanguage } from './versions'
import type { useVersionDiscussion } from './useVersionDiscussion'
import { discussionCopy, savedLines, unresolved, validComment } from './versionDiscussion'
import type { CommentAction, VersionComment } from './versionDiscussion'
import './versionDiscussion.css'

type Mode = { kind: 'reply' | 'edit' | 'delete', id: string, body: string }
type Props = {
  discussion: ReturnType<typeof useVersionDiscussion>
  id: string
  name: string
  lang: VersionLanguage
  draftRevision?: number
  count: number
}

export function VersionDiscussion({ discussion, id, name, lang, draftRevision, count }: Props) {
  const { data, busy, error, status, save, load } = discussion
  const copy = discussionCopy[lang]
  const [body, setBody] = useState('')
  const [mode, setMode] = useState<Mode>()
  const [target, setTarget] = useState<{ key: string, revision: number }>()
  const dates = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })

  function reload() {
    setMode(undefined)
    load(id)
  }

  if (!data) return <div className="version-discussion">
    {error ? <>
      <p role="alert">{copy.failed}</p>
      <button type="button" onClick={reload}>{copy.retry}</button>
    </> : <p role="status">{copy.loading}</p>}
  </div>

  const stale = draftRevision !== undefined && draftRevision > data.lyric_revision
  const outdated = count !== unresolved(data)
  const reselect = target && target.revision !== data.lyric_revision
  const lines = savedLines(data)
  const line = lines.find(l => `${l.position.section}.${l.position.line}` === target?.key)
  const canAdd = !target || (!stale && !reselect && !!line)
  const warning = status === 409 ? copy.changed : status === 422 ? copy.full : copy.writeFailed

  function submit(change: CommentAction) {
    save(change, () => {
      if (change.kind === 'add') setBody('')
      setMode(undefined)
    })
  }

  function composer(label: string, button: string, value: string, update: (s: string) => void,
    action: CommentAction, disabled = false) {
    return <div className="comment-composer">
      <label>{label}
        <textarea aria-label={label} rows={2} value={value} onChange={e => update(e.target.value)} />
      </label>
      {!!value && !validComment(value) && <p role="alert">{copy.limit}</p>}
      <div className="comment-actions">
        <button type="button" disabled={disabled || !validComment(value)}
          onClick={() => submit(action)}>{button}</button>
        {action.kind !== 'add' && <button type="button" onClick={() => setMode(undefined)}>{copy.cancel}</button>}
      </div>
    </div>
  }

  function message(item: VersionComment, reply = false) {
    const current = mode?.id === item.id ? mode : undefined
    const cancel = () => setMode(undefined)
    return <div className={reply ? 'comment-reply' : 'comment-root'} key={item.id}>
      <div className="comment-actions">
        <time dateTime={item.created_at}>{dates.format(new Date(item.created_at))}</time>
        {item.edited && <span>{copy.edited}</span>}
        <button type="button" disabled={!!mode}
          onClick={() => setMode({ kind: 'edit', id: item.id, body: item.body })}>{copy.edit}</button>
        <button type="button" disabled={!!mode}
          onClick={() => setMode({ kind: 'delete', id: item.id, body: '' })}>{copy.remove}</button>
      </div>
      {current?.kind === 'edit'
        ? composer(copy.editText, copy.save, current.body, body => setMode({ ...current, body }),
          { kind: 'edit', id: item.id, body: current.body.trim() })
        : <p dir="auto" className="comment-text">{item.body}</p>}
      {current?.kind === 'delete' && <div className="comment-actions">
        <span>{reply ? copy.deleteReply : copy.deleteThread}</span>
        <button type="button" onClick={() => submit({ kind: 'delete', id: item.id })}>{copy.confirm}</button>
        <button type="button" onClick={cancel}>{copy.cancel}</button>
      </div>}
    </div>
  }

  return <section className="version-discussion" aria-label={`${copy.title} · ${name}`}>
    <div className="comment-actions">
      <strong>{copy.title} · {name}</strong>
      <span role="status">{copy.unresolved} · {count}</span>
      <button type="button" disabled={busy} onClick={reload}>{copy.reload}</button>
    </div>
    {busy && <p role="status">{copy.saving}</p>}
    {(outdated || error) && <p role="alert">{outdated ? copy.changed : warning}</p>}
    <fieldset disabled={busy || outdated}>
      <label>{copy.target}
        <select aria-label={copy.target} value={reselect ? 'stale' : target?.key ?? ''}
          onChange={e => setTarget(e.target.value ? { key: e.target.value, revision: data.lyric_revision } : undefined)}>
          {reselect && <option value="stale" disabled>{copy.reselect}</option>}
          <option value="">{copy.whole}</option>
          {lines.map(({ position: p, quote }) => {
            const key = `${p.section}.${p.line}`
            return <option key={key} value={key} disabled={stale}>{copy.line} {key} · {quote}</option>
          })}
        </select>
      </label>
      {data.lyric_revision > 0 && <p>{copy.saved} · {copy.revision} {data.lyric_revision}</p>}
      {stale && <p role="status">{copy.stale}</p>}
      {composer(copy.comment, copy.add, body, setBody,
        { kind: 'add', body: body.trim(), line: line?.position ?? null }, !canAdd || !!mode)}
      {!data.threads.length && <p>{copy.empty}</p>}
      {data.threads.map(({ comment, anchor, replies, resolved }) => {
        const p = anchor?.position
        const replying = mode?.kind === 'reply' && mode.id === comment.id
        return <article key={comment.id} className="comment-thread" data-resolved={resolved}>
          <div className="comment-actions">
            <b>{resolved ? copy.resolved : copy.open}</b>
            {p ? <span>{copy.line} {p.section}.{p.line} · {copy.revision} {p.lyric_revision}
              {p.lyric_revision < Math.max(data.lyric_revision, draftRevision ?? 0) && <> · {copy.older}</>}
            </span> : <span>{copy.whole}</span>}
            <button type="button" disabled={!!mode}
              onClick={() => submit({ kind: 'resolve', thread_id: comment.id, resolved: !resolved })}>
              {resolved ? copy.reopen : copy.resolve}
            </button>
          </div>
          {anchor && <blockquote dir="auto">{anchor.quote}</blockquote>}
          {message(comment)}
          {replies.map(reply => message(reply, true))}
          {replying
            ? composer(copy.reply, copy.send, mode.body, body => setMode({ ...mode, body }),
              { kind: 'reply', thread_id: comment.id, body: mode.body.trim() })
            : <button type="button" disabled={!!mode}
              onClick={() => setMode({ kind: 'reply', id: comment.id, body: '' })}>{copy.reply}</button>}
        </article>
      })}
    </fieldset>
  </section>
}
