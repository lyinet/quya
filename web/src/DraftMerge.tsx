import { useMemo, useState, type ReactNode } from 'react'
import { mergePreview, mergeRows, type DraftSnapshot, type HeadChange, type Side } from './draftHistory'
import { draftHistoryCopy } from './draftHistoryCopy'
import { kinds, type Section } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import { pitchName } from './melody'
import { energySummary } from './sectionEnergyCopy'

type Props = {
  a: DraftSnapshot
  b: DraftSnapshot
  lang: GenerationHistoryLanguage
  dirty: boolean
  busy: boolean
  change: (change: HeadChange) => void
  cancel: () => void
}

const sides = ['left', 'right'] as const

export function DraftMerge({ a, b, lang, dirty, busy, change, cancel }: Props) {
  const c = draftHistoryCopy[lang]
  const { sections, tracksDiffer } = useMemo(() => mergeRows(a, b), [a, b])
  const [choices, setChoices] = useState<(Side | null)[]>(() => sections.map(row => row.conflict ? null : 'left'))
  const [tracks, setTracks] = useState<Side | null>(tracksDiffer ? null : 'left')
  const [review, setReview] = useState<ReturnType<typeof mergePreview>>(null)
  const pending = choices.filter(side => !side).length + (tracks ? 0 : 1)
  const sources = { left: a, right: b }
  const sourceName = (side: Side) => c[side] + ' · R' + sources[side].revision

  function content(section?: Section) {
    if (!section) return <em>{c.omit}</em>
    return <>
      <strong>{kinds[section.kind][lang === 'en' ? 0 : lang === 'zh' ? 1 : 2]}</strong>
      <p>{section.text}</p>
      <small>{c.chords} · {section.chords?.join(' · ') || '—'}</small>
      {(section.energy_plan || section.arrangement) && <p>{energySummary(lang, section)}</p>}
    </>
  }

  function trackInfo(side: Side) {
    const { melody, alignment } = sources[side]
    const settings = alignment?.settings
    return <>
      <strong>{c.melody} · {c.notes} {melody.length}</strong>
      <p>{settings ? settings.meter + ' · ' + c.bars_per_line + ' ' + settings.bars_per_line : c.noAlignment}</p>
      {!!melody.length && <details>
        <summary>{c.ticks}</summary>
        {melody.map(n => pitchName(n.pitch) + ' ' + n.start + '–' + n.end).join(' · ')}
      </details>}
    </>
  }

  function picker(label: string, conflict: boolean, selected: Side | null, pick: (side: Side) => void,
    render: (side: Side) => ReactNode) {
    return <fieldset className="merge-row">
      <legend>{label} · {conflict ? <b>{c.conflict}</b> : c.equal}</legend>
      <div className="merge-sides">
        {sides.map(side => <div key={side} className="merge-card" data-picked={side === selected}>
          <button type="button" className="secondary-button" disabled={busy} aria-pressed={side === selected}
            aria-label={label + ' · ' + sourceName(side)} onClick={() => pick(side)}>
            {side === selected && '✓ '}{sourceName(side)}
          </button>
          {render(side)}
        </div>)}
      </div>
    </fieldset>
  }

  return <section className="draft-merge" aria-label={c.merge}>
    <h3>{review ? c.review : c.merge} · R{a.revision} + R{b.revision}</h3>
    {review ? <>
      <p>{c.confirmHelp}</p>
      <div className="merge-list" key="review">
        {review.positions.map((position, i) => <div key={i} className="merge-card">
          {position === null ? <em>{c.original} {i + 1} · {c.omitted}</em> : <>
            <span>{c.section} {position} · {sourceName(review.merge.choices[i])} · {c.original} {i + 1}</span>
            {content(review.expected.sections[position - 1])}
          </>}
        </div>)}
        <div className="merge-card">
          <span>{c.tracks} · {sourceName(review.merge.tracks)}</span>
          {trackInfo(review.merge.tracks)}
        </div>
      </div>
    </> : <>
      <p>{c.mergeHelp}</p>
      <div className="merge-list" key="pick">
        {sections.map((row, i) => <div key={i}>
          {picker(c.section + ' ' + (i + 1), row.conflict, choices[i],
            side => setChoices(prev => prev.map((value, j) => j === i ? side : value)),
            side => content(row[side]))}
        </div>)}
        {picker(c.tracks, tracksDiffer, tracks, setTracks, trackInfo)}
      </div>
    </>}
    <div className="history-tools">
      {review ? <>
        <button type="button" className="primary-button" disabled={dirty || busy}
          onClick={() => change(review)}>{c.confirm}</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setReview(null)}>{c.revise}</button>
      </> : <>
        <span role="status">{c.pending} · {pending}</span>
        <button type="button" className="primary-button" disabled={dirty || busy || pending > 0}
          onClick={() => setReview(mergePreview(a, b, choices, tracks))}>{c.review}</button>
      </>}
      <button type="button" className="secondary-button" disabled={busy} onClick={cancel}>{c.cancel}</button>
    </div>
  </section>
}
