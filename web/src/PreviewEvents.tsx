import { useEffect, useEffectEvent, useId, useState } from 'react'
import { generationHistoryCopy, generationHistoryStatus, readPreviewEvents } from './generations'
import type { Generation, GenerationHistoryLanguage, Progress } from './generations'
import type { RequestApi } from './WorkspaceApi'
import { RecoveryNotice } from './PreviewRecovery'

type Props = { api: RequestApi, job: Generation, lang: GenerationHistoryLanguage }

export function PreviewEvents(props: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const copy = generationHistoryCopy[props.lang]
  return (
    <div className="preview-events">
      <button type="button" className="secondary-button" aria-expanded={open} aria-controls={id}
        onClick={() => setOpen(!open)}>{open ? copy.hideEvents : copy.showEvents}</button>
      <div id={id}>{open && <EventList {...props} />}</div>
    </div>
  )
}

function EventList({ api, job, lang }: Props) {
  const copy = generationHistoryCopy[lang]
  const [events, setEvents] = useState<Progress[] | null>()
  const [retry, setRetry] = useState(0)
  const load = useEffectEvent((signal: AbortSignal) => readPreviewEvents(api, job, signal))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      controller.abort()
      setEvents(null)
    }, 10000)
    // Strict Mode may immediately unmount the first subscription.
    queueMicrotask(() => {
      if (signal.aborted) return
      load(signal).then(list => {
        if (!signal.aborted) setEvents(list)
      }).catch(() => {
        if (!signal.aborted) setEvents(null)
      }).finally(() => clearTimeout(timer))
    })
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [retry])

  if (events === undefined) return <p role="status">{copy.loadingEvents}</p>
  if (!events) return <>
    <p role="alert">{copy.eventsFailed}</p>
    <button type="button" className="secondary-button" onClick={() => {
      setEvents(undefined)
      setRetry(retry + 1)
    }}>{copy.reloadEvents}</button>
  </>
  return (
    <ol aria-label={copy.showEvents}>
      {events.map((event, i) => (
        <li key={i}>
          {event.attempts > 0 && copy.attempt.replace('{number}', String(event.attempts)) + ' · '}
          {event.stage ? copy[event.stage] : event.status === 'queued' && event.attempts > 0
            ? copy.waitingRetry : generationHistoryStatus(event.status, lang)}
          {!event.stage && <RecoveryNotice event={event} lang={lang} showReason />}
        </li>
      ))}
    </ol>
  )
}
