import { useMemo, useState } from 'react'
import type { AlignmentSettings } from './alignment'
import { chordFit, inverseChords } from './chordFit'
import { chordFitCopy } from './chordFitCopy'
import { transposeSections, type Section } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import { pitchName, type MelodyNote } from './melody'
import './chordFit.css'

type Props = {
  lang: GenerationHistoryLanguage
  sections: Section[]
  melody: MelodyNote[]
  meter: AlignmentSettings['meter']
  update: (next: Section[]) => void
}
const size = 16

export function ChordFitPanel({ lang, sections, melody, meter, update }: Props) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const [history, setHistory] = useState<ReturnType<typeof inverseChords>[]>([])
  const c = chordFitCopy[lang]
  const report = useMemo(() => open ? chordFit(sections, melody, meter) : null, [open, sections, melody, meter])
  const pages = Math.ceil((report?.bars.length ?? 0) / size)
  const current = Math.max(0, Math.min(page, pages - 1))
  const start = current * size
  const undo = history.at(-1)?.(sections)
  function apply(next: Section[]) {
    setHistory([...(undo ? history : []), inverseChords(sections, next)])
    update(next)
  }
  return <section className="chord-fit" aria-label={c.title}>
    <div>
      <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {c.title}
      </button>
      {undo && <button type="button" className="secondary-button" onClick={() => {
        update(undo)
        setHistory(history.slice(0, -1))
      }}>{c.undo}</button>}
    </div>
    {open && (!report ? <p role="alert">{c.invalid}</p> : <>
      <p className="structure-note">{c.help} {c.scope}</p>
      {(!melody.length || !sections.some(s => s.chords?.length)) && <p>{c.empty}</p>}
      <div>
        <strong role="status">{meter} · {c.clashes} {report.clashTicks} · {c.rhythm} {report.rhythm}</strong>
        {report.shift && <button type="button" onClick={() => apply(transposeSections(sections, report.shift!))}>
          {c.shift} ({c.semitones}) {report.shift > 0 ? '+' : ''}{report.shift} ({report.clashTicks} → {report.minimum})
        </button>}
      </div>
      <ol start={start + 1}>
        {report.bars.slice(start, start + size).map(({ slot, hits, replacement }, i) => {
          const name = c.bar + ' ' + (start + i + 1)
          return <li key={start + i} data-flagged={hits.some(n => n.dissonant || n.rhythm)}>
            <div>
              <strong>{name} · {slot ? c.section + ' ' + (slot.section + 1) + ' · ' + slot.chord : c.missing}</strong>
              {!hits.length && <span>{c.rest}</span>}
              {slot && replacement && <button type="button" aria-label={name + ' · ' + c.replace + ' ' + slot.chord + ' → ' + replacement}
                onClick={() => apply(sections.map((s, j) => j !== slot.section ? s : {
                  ...s, chords: s.chords!.map((chord, k) => k === slot.index ? replacement : chord),
                }))}>{c.replace} {slot.chord} → {replacement}</button>}
            </div>
            {hits.map(n => <div key={n.number}>
              <span>{c.note} {n.number} · {pitchName(n.pitch)} · {c.beat} {1 + n.start / report.unit}–{1 + n.end / report.unit}</span>
              {n.dissonant && <mark>{c.outside}</mark>}
              {n.rhythm && <mark>{c[n.rhythm]}</mark>}
              {slot && !n.dissonant && !n.rhythm && <span>{c.fit}</span>}
            </div>)}
          </li>
        })}
      </ol>
      {pages > 1 && <div>
        <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>{c.previous}</button>
        <span>{current + 1} / {pages}</span>
        <button type="button" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>{c.next}</button>
      </div>}
    </>)}
  </section>
}
