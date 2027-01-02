import { useState } from 'react'
import { ComparisonPlayer, useAudio } from './AudioPreview'
import { Load, useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { startTakePath, takeHistoryPath, takePath, validProjectTakeComparison, validProjectTakeHistory, validProjectTakes, voteTakePath } from './projectTakeComparison'
import type { ProjectTake, ProjectTakeComparison, ProjectTakeHistory } from './projectTakeComparison'
import type { Project, ProjectLanguage, projectCopy } from './projects'
import type { Side } from './versions'

type Copy = typeof projectCopy[ProjectLanguage]

function takeLabel(take: ProjectTake) {
  return `${take.song_title} · V${take.version_number}`
}

function Round({ api, pair, copy, busy, result, vote }: {
  api: RequestApi, pair: ProjectTakeComparison, copy: Copy, busy: boolean, result?: ProjectTakeHistory,
  vote: (id: string) => void
}) {
  const tracks = { A: useAudio(api, pair.a.audio_url), B: useAudio(api, pair.b.audio_url) }
  const [heard, setHeard] = useState<Record<Side, boolean>>({ A: false, B: false })
  const names = { A: copy.takeA, B: copy.takeB }
  const winner = result?.winner_id
  return <section className="take-round" aria-label={copy.takeComparisonTitle}>
    <p role="status">{copy.takeListen}</p>
    <ComparisonPlayer tracks={tracks} names={names} onHeard={side => setHeard(previous => ({ ...previous, [side]: true }))} />
    <div className="take-cards">
      {(['A', 'B'] as const).map(side => {
        const take = pair[side.toLowerCase() as 'a' | 'b']
        const isWinner = winner === take.id
        return <article key={side} className={isWinner ? 'take-card take-winner' : 'take-card'}>
          <strong>{names[side]}</strong>
          {isWinner && <span role="status">{copy.takeWinner} · {takeLabel(take)}</span>}
          {winner && !isWinner && <span>{takeLabel(take)}</span>}
          {!winner && <button type="button" disabled={busy || !heard.A || !heard.B} onClick={() => vote(take.id)}>{copy.takeVote}</button>}
        </article>
      })}
    </div>
    {result && <p role="status">{copy.takeSaved}</p>}
  </section>
}

export function ProjectTakeComparisonPanel({ api, project, lang, copy, close }: {
  api: RequestApi, project: Project, lang: ProjectLanguage, copy: Copy, close: () => void
}) {
  const [aId, setAId] = useState('')
  const [bId, setBId] = useState('')
  const [pair, setPair] = useState<ProjectTakeComparison>()
  const [result, setResult] = useState<ProjectTakeHistory>()
  const [historyRevision, setHistoryRevision] = useState(0)
  const [protocolError, setProtocolError] = useState(false)
  const { run, busy, error, errorStatus, clearError } = useAction()
  const failure = protocolError || errorStatus === 404 ? copy.takeFailed
    : errorStatus === 409 ? copy.takeConflict : error
  const path = takePath(project.id)

  function start() {
    if (!aId || !bId || aId === bId || busy) return
    setProtocolError(false)
    void run(async signal => {
      const next = await api<ProjectTakeComparison>(startTakePath(project.id), {
        method: 'POST', signal, body: JSON.stringify({ a_id: aId, b_id: bId }),
      })
      if (!validProjectTakeComparison(next, project.id)) {
        setProtocolError(true)
        throw new TypeError('Incomplete project take comparison')
      }
      return next
    }, next => { setPair(next); setResult(undefined); setHistoryRevision(value => value + 1) })
  }

  function vote(winnerId: string) {
    if (!pair || busy) return
    void run(signal => api<ProjectTakeHistory>(voteTakePath(project.id, pair.round_id), {
      method: 'PUT', signal, body: JSON.stringify({ winner_id: winnerId }),
    }), next => { setResult(next); setHistoryRevision(value => value + 1) })
  }

  return <section className="project-take-comparison" aria-label={copy.takeComparisonTitle}>
    <div className="draft-head">
      <h4>{copy.takeComparisonTitle} · {project.name}</h4>
      <button type="button" className="text-button" onClick={close}>{copy.cancel}</button>
    </div>
    <Load<ProjectTake[]> api={api} url={path} key={path} loading={copy.takeLoading}
      validate={validProjectTakes} errorCopy={{ failed: copy.takeFailed, retry: copy.takeRetry }}>
      {takes => <>
        {!takes.length && <p role="status">{copy.takeEmpty}</p>}
        {takes.length > 0 && <div className="take-selectors">
          {(['A', 'B'] as const).map(side => <label key={side}>{side === 'A' ? copy.takeA : copy.takeB}
            <select value={side === 'A' ? aId : bId} onChange={event => {
              clearError()
              setProtocolError(false)
              if (side === 'A') setAId(event.target.value)
              else setBId(event.target.value)
            }}>
              <option value="">{copy.takeSelect}</option>
              {takes.map(take => <option key={take.id} value={take.id}>{takeLabel(take)}</option>)}
            </select>
          </label>)}
          <button type="button" className="secondary-button" disabled={busy || !aId || !bId || aId === bId} onClick={start}>
            {busy ? copy.takeStarting : copy.takeStart}
          </button>
        </div>}
        {takes.length > 0 && takes.length < 2 && <p role="status">{copy.takeNeedTwo}</p>}
        {failure && <p role="alert" className="form-error">{failure}</p>}
        {pair && <Round api={api} pair={pair} copy={copy} busy={busy} result={result} vote={vote} />}
      </>}
    </Load>
    <h5>{copy.takeHistory}</h5>
    <Load<ProjectTakeHistory[]> api={api} url={takeHistoryPath(project.id)} key={`${project.id}-${historyRevision}`}
      loading={copy.takeHistoryLoading} validate={validProjectTakeHistory}
      errorCopy={{ failed: copy.takeHistoryFailed, retry: copy.takeRetry }}>
      {history => !history.length ? <p role="status">{copy.takeNoHistory}</p> : <ol className="take-history">
        {history.map(item => <li key={item.round_id}>
          <strong>{copy.takeRound}</strong>
          <span>{item.a_song_title} · V{item.a_version_number} ↔ {item.b_song_title} · V{item.b_version_number}</span>
          <b>{copy.takeWinner} · {item.winner_id === item.a_id ? copy.takeA : copy.takeB}</b>
          <time dateTime={item.played_at}>{new Date(item.played_at).toLocaleString(lang)}</time>
        </li>)}
      </ol>}
    </Load>
  </section>
}
