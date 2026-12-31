import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { ComparisonPlayer, pauseOthers, useAudio } from './AudioPreview'
import type { Tracks } from './AudioPreview'
import { RecordStatus } from './BlindHistory'
import { Locale } from './locale'
import { sides, versionCopy } from './versions'
import type { Side, VersionChange, VersionFeedback, VersionNode } from './versions'
import type { RequestApi } from './WorkspaceApi'

interface Pair {
  names: Record<Side, string>
  versions: Record<Side, VersionNode>
  feedback: VersionFeedback
}

interface Round extends Pair {
  tracks: Tracks
  order: Record<Side, Side>
  exit: () => void
}

function newRoundId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Some browsers expose getRandomValues but only offer randomUUID in secure contexts.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function BlindRound({ tracks, names, versions, feedback, order, exit }: Round) {
  const copy = versionCopy[useContext(Locale)]
  const dialog = useRef<HTMLDialogElement>(null)
  const result = useRef<HTMLHeadingElement>(null)
  const [heard, setHeard] = useState({ A: false, B: false })
  const revealed = useRef(false)
  const [pick, setPick] = useState<Side | null>(null)
  const [attempted, setAttempted] = useState(false)
  const labels = { A: `${copy.clip} 1`, B: `${copy.clip} 2` }
  const winner = pick && versions[order[pick]]

  useLayoutEffect(() => {
    const panel = dialog.current!
    pauseOthers(panel)
    panel.showModal()
    return () => panel.close()
  }, [])

  useLayoutEffect(() => {
    if (pick) result.current?.focus()
  }, [pick])

  function reveal(slot: Side) {
    // Lock before React commits. Even two clicks in the same event batch are one choice.
    if (revealed.current || !heard.A || !heard.B) return
    revealed.current = true
    setPick(slot)
    feedback.blind.record({
      roundId: newRoundId(),
      winner_id: versions[order[slot]].id,
      loser_id: versions[order[slot === 'A' ? 'B' : 'A']].id,
    })
  }

  function save(change: VersionChange) {
    if (!winner) return
    setAttempted(true)
    feedback.update(winner.id, change)
  }

  return <dialog className="blind-listening" ref={dialog} aria-label={copy.blind}
    onCancel={event => { event.preventDefault(); exit() }}>
    <div className="version-toolbar">
      <h2>{copy.blind}</h2>
      <button type="button" onClick={exit}>{copy.exitBlind}</button>
    </div>
    {!pick && <p>{copy.listenBoth}</p>}
    <ComparisonPlayer tracks={{ A: tracks[order.A], B: tracks[order.B] }} names={labels}
      onHeard={slot => setHeard(previous => ({ ...previous, [slot]: true }))} />
    <div className="blind-choices">
      {sides.map(slot => <div key={slot} className={pick === slot ? 'blind-winner' : undefined}>
        <div aria-live={pick ? 'off' : 'polite'} aria-atomic="true">
          <strong>{labels[slot]}</strong>
          <span>{pick ? names[order[slot]] : heard[slot] && copy.heard}</span>
        </div>
        {!pick && <button type="button" disabled={!heard.A || !heard.B}
          aria-label={`${copy.prefer} · ${labels[slot]}`} onClick={() => reveal(slot)}>
          {copy.prefer}
        </button>}
      </div>)}
    </div>
    {pick && winner && <>
      <h3 tabIndex={-1} ref={result}>{copy.winner} · {labels[pick]} · {names[order[pick]]}</h3>
      <RecordStatus feedback={feedback.blind} showSuccess />
      <div className="version-actions">
        <button type="button" disabled={!!feedback.pending || winner.favorite} onClick={() => save({ favorite: true })}>
          {winner.favorite ? copy.savedFavorite : copy.favorite}
        </button>
        <button type="button" disabled={!!feedback.pending || winner.rating === 5} onClick={() => save({ rating: 5 })}>
          {winner.rating === 5 ? copy.savedStars : copy.fiveStars}
        </button>
      </div>
      {feedback.pending && <p role="status">{copy[feedback.pending]}</p>}
      {attempted && feedback.error && <p role="alert" className="form-error">{feedback.error}</p>}
    </>}
  </dialog>
}

export function ComparisonAudio({ api, paths, ...pair }: Pair & {
  api: RequestApi, paths: Record<Side, string | undefined>
}) {
  const copy = versionCopy[useContext(Locale)]
  const tracks = { A: useAudio(api, paths.A), B: useAudio(api, paths.B) }
  const [order, setOrder] = useState<Record<Side, Side> | null>(null)

  // Draw exactly once per entry, outside render. Keep both blobs but replace the player
  // so the normal version labels, playback position and selected side cannot follow it.
  function start() {
    setOrder(Math.random() < 0.5 ? { A: 'A', B: 'B' } : { A: 'B', B: 'A' })
  }

  return <>
    {!order && <ComparisonPlayer tracks={tracks} names={pair.names} />}
    {paths.A && paths.B
      ? <button className="blind-start" type="button" aria-haspopup="dialog"
          disabled={!!pair.feedback.pending || pair.feedback.blind.busy || pair.feedback.blind.clearing
            || !tracks.A.src || !tracks.B.src}
          onClick={start}>{copy.blind}</button>
      : <p>{copy.needAudio}</p>}
    {order && <BlindRound {...pair} tracks={tracks} order={order} exit={() => setOrder(null)} />}
  </>
}
