import { useContext, useState } from 'react'
import { Locale } from './locale'
import { blindResultsUrl, versionCopy } from './versions'
import type { BlindFeedback, BlindResult } from './versions'
import { Load } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'

export function RecordStatus({ feedback, showSuccess }: { feedback: BlindFeedback, showSuccess?: boolean }) {
  const copy = versionCopy[useContext(Locale)]
  if (feedback.busy) return <p role="status">{copy.recording}</p>
  if (feedback.error) return <div className="version-toolbar">
    <p role="alert" className="form-error">{copy.recordFailed} {feedback.error}</p>
    <button type="button" disabled={feedback.clearing} onClick={feedback.retry}>{copy.retryResult}</button>
  </div>
  return showSuccess ? <p role="status">{copy.recorded}</p> : null
}

function RecentResults({ rounds, busy, clear }: {
  rounds: BlindResult[], busy: boolean, clear: () => void
}) {
  const lang = useContext(Locale)
  const copy = versionCopy[lang]
  const [confirm, setConfirm] = useState(false)
  if (!rounds.length) return <p role="status">{copy.noResults}</p>
  return <>
    <p>{copy.historyScope}</p>
    <ol className="blind-results" aria-label={copy.history}>
      {rounds.map(round => <li key={round.round_id}>
        <strong>{round.song_title}</strong>
        <span><b>{copy.won} · V{round.winner_number}</b> · {copy.lost} · V{round.loser_number}</span>
        <time dateTime={round.played_at}>
          {new Date(round.played_at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US')}
        </time>
      </li>)}
    </ol>
    <div className="version-toolbar">
      {confirm ? <>
        <p role="alert">{copy.clearWarning}</p>
        <button type="button" disabled={busy} onClick={() => setConfirm(false)}>{copy.cancelClear}</button>
        <button type="button" disabled={busy} onClick={clear}>{copy.confirmClear}</button>
      </> : <button type="button" disabled={busy} onClick={() => setConfirm(true)}>{copy.clearHistory}</button>}
    </div>
  </>
}

export function BlindHistory({ api, revision, busy, clear }: {
  api: RequestApi, revision: string, busy: boolean, clear: () => void
}) {
  const copy = versionCopy[useContext(Locale)]
  const [open, setOpen] = useState(false)
  return <div className="blind-history">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? copy.hideHistory : copy.history}
    </button>
    {open && <Load<BlindResult[]> key={revision} api={api} url={blindResultsUrl} loading={copy.historyLoading}>
      {rounds => <RecentResults rounds={rounds} busy={busy} clear={clear} />}
    </Load>}
  </div>
}
