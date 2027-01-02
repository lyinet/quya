import { useId, useState } from 'react'
import { pauseOthers } from './AudioPreview'
import type { GenerationHistoryLanguage } from './generations'
import { comparisonCopy, isProviderComparison, type ComparisonAction, type ProviderComparison } from './providerComparison'
import { RequestError, useAction, type RequestApi } from './WorkspaceApi'
import './providerComparison.css'

const names = { mock_a: 'Mock A', mock_b: 'Mock B' }

type Props = {
  api: RequestApi, draftId: string, revision: number, dirty: boolean, locked: boolean, lang: GenerationHistoryLanguage
}

export function ProviderComparisonPanel({ api, draftId, revision, dirty, locked, lang }: Props) {
  const copy = comparisonCopy[lang]
  const heading = useId()
  const [report, setReport] = useState<ProviderComparison>()
  const { run, busy, error, clearError, errorStatus } = useAction()
  const pair = report?.pair
  const reveal = pair?.reveal
  const disabled = locked || busy
  const expanded = !!report || !!error || busy

  function send(action?: ComparisonAction) {
    if (disabled || (action && (!report || error || (dirty && action === 'start')))) return
    void run(async signal => {
      const value = await api<unknown>(`/api/drafts/${draftId}/provider-comparison`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        ...(action && { method: 'POST', body: JSON.stringify({ revision, version: report?.version, action }) }),
      })
      if (!isProviderComparison(value, draftId, revision, report, action)) {
        throw new RequestError('Comparison changed.', '盲评已变更。', 409)
      }
      return value
    }, setReport)
  }

  return <section className="provider-comparison" lang={lang} aria-labelledby={heading} aria-busy={busy}>
    <div className="comparison-bar">
      <h2 id={heading}>{copy.title} <small>R{revision}</small></h2>
      <button type="button" className="secondary-button" aria-expanded={expanded} disabled={disabled}
        onClick={() => {
          if (!expanded) send()
          else { clearError(); setReport(undefined) }
        }}>{expanded ? copy.close : copy.open}</button>
    </div>
    {expanded && <>
      <p>{copy.intro}</p>
      {dirty && <p>{copy.dirty}</p>}
      {busy && <p role="status">{copy.pending}</p>}
      {error ? <div className="comparison-bar">
        <p role="alert">{errorStatus === 409 ? copy.conflict : copy.failed}</p>
        <button type="button" className="secondary-button" disabled={disabled}
          onClick={() => send()}>{copy.refresh}</button>
      </div> : report && <>
        {pair && <>
          {reveal && <p role="status"><strong>{copy.chosen} · {copy[reveal.vote]}</strong></p>}
          <div className="comparison-pair">
            {(['first', 'second'] as const).map(side => {
              const score = reveal?.[side]
              const label = copy[side]
              return <article key={side} data-winner={reveal?.vote === side}>
                <h3>{label}{score && ' · ' + names[score.provider]}</h3>
                <audio controls preload="metadata" aria-label={label} src={'data:audio/wav;base64,' + pair[side]}
                  onPlay={event => pauseOthers(event.currentTarget)} />
                {score && reveal ? <dl>
                  <div><dt>{copy.rate}</dt><dd>{Math.round(1000 * score.wins / reveal.samples) / 10}%</dd></div>
                  <div><dt>{copy.samples}</dt><dd>{reveal.samples}</dd></div>
                  <div><dt>{copy.wins}</dt><dd>{score.wins}</dd></div>
                  <div><dt>{copy.losses}</dt><dd>{reveal.samples - score.wins - reveal.ties}</dd></div>
                  <div><dt>{copy.ties}</dt><dd>{reveal.ties}</dd></div>
                </dl> : <button type="button" className="primary-button" disabled={disabled}
                  onClick={() => send(side)}>{side === 'first' ? copy.voteFirst : copy.voteSecond}</button>}
              </article>
            })}
          </div>
          {reveal && <><p>{copy.rules}</p><p>{copy.final}</p></>}
        </>}
        <div className="comparison-bar">
          {pair && <button type="button" className="secondary-button" disabled={disabled}
            onClick={() => send(reveal ? 'undo' : 'tie')}>{reveal ? copy.undo : copy.tie}</button>}
          {(!pair || reveal) && <button type="button" className="primary-button" disabled={disabled || dirty}
            onClick={() => send('start')}>{reveal ? copy.next : copy.start}</button>}
          {pair && <button type="button" className="secondary-button" disabled={disabled}
            onClick={() => send()}>{copy.refresh}</button>}
        </div>
      </>}
    </>}
  </section>
}
