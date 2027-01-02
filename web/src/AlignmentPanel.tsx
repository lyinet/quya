import { useMemo, useState } from 'react'
import { alignSections, defaultAlignment, lineGuide, meters } from './alignment'
import type { AlignmentSettings } from './alignment'
import { alignmentCopy } from './alignmentCopy'
import type { Section } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import './alignment.css'

type Props = {
  lang: GenerationHistoryLanguage
  sections: Section[]
  settings: AlignmentSettings | null
  change: (settings: AlignmentSettings | null) => void
  onJump: (section: number, line: number, range?: { start: number, end: number }) => void
}

const pageSize = 24

export function AlignmentPanel({ lang, sections, settings, change, onJump }: Props) {
  const [expanded, setExpanded] = useState(true)
  const [page, setPage] = useState(0)
  const c = alignmentCopy[lang]
  const report = useMemo(() => {
    if (!settings || !expanded) return null
    const { lines } = alignSections(sections, settings)
    const texts = sections.map(s => s.text.split(/\r?\n/))
    return { lines, texts, flagged: lines.filter(row => row.flagged).length }
  }, [sections, settings, expanded])

  if (!settings) return <button type="button" className="secondary-button" onClick={() => {
    setPage(0)
    setExpanded(true)
    change(defaultAlignment)
  }}>{c.add}</button>

  const slots = meters[settings.meter]
  const pages = Math.ceil((report?.lines.length ?? 0) / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const start = current * pageSize
  return <section className="alignment" aria-label={c.title}>
    <div className="alignment-tools">
      <button type="button" className="secondary-button" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{c.title}</button>
      <strong>{settings.meter} · {c.target} {slots * settings.bars_per_line}</strong>
    </div>
    {report && <>
      <div className="alignment-tools">
        <label>{c.meter}
          <select aria-label={c.meter} value={settings.meter} onChange={e =>
            change({ ...settings, meter: e.target.value as AlignmentSettings['meter'] })}>
            {Object.keys(meters).map(meter => <option key={meter} value={meter}>{meter}</option>)}
          </select>
        </label>
        <label>{c.length}
          <select aria-label={c.length} value={settings.bars_per_line} onChange={e =>
            change({ ...settings, bars_per_line: Number(e.target.value) })}>
            {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span role="status">{c.flags} {report.flagged} / {report.lines.length}</span>
      </div>
      <p className="structure-note">{c.help} {c.save}</p>
      {report.lines.length === 0 ? <p>{c.empty}</p> :
        <ol className="alignment-lines" key={current} tabIndex={0}>
          {report.lines.slice(start, start + pageSize).map(row => {
            const position = row.section + '.' + row.line
            const text = report.texts[row.section - 1][row.line - 1]
            const { bars, suggestion } = lineGuide(text, row, slots)
            const hint = (row.delta < 0 ? c.insert : c.trim).replace('{n}', String(Math.abs(row.delta)))
            return <li key={position} data-flagged={row.flagged}>
              <div className="alignment-tools">
                <button type="button" className="text-button" aria-label={c.jump + ' ' + position}
                  onClick={() => onJump(row.section, row.line)}>{position}</button>
                <b>{c.syllables} {row.syllables} ({row.delta > 0 ? '+' : ''}{row.delta})</b>
                {row.flagged && <strong>△ {c.flagged}</strong>}
              </div>
              <div className="alignment-bars">
                {bars.map((bar, i) => <div key={i} data-overflow={i >= settings.bars_per_line}>
                  <small>{c.bar} {i + 1} · {bar.filled}/{slots} {i >= settings.bars_per_line && c.overflow}</small>
                  <span>{bar.continuation && '↳ '}{bar.text || (!bar.continuation && '—')}</span>
                </div>)}
              </div>
              {suggestion && <button type="button" className="text-button" aria-label={position + ' · ' + hint}
                onClick={() => onJump(row.section, row.line, suggestion)}>{hint}</button>}
            </li>
          })}
        </ol>}
      <div className="alignment-tools">
        {pages > 1 && <>
          <button type="button" className="text-button" disabled={!current}
            onClick={() => setPage(current - 1)}>{c.previous}</button>
          <span>{current + 1} / {pages}</span>
          <button type="button" className="text-button" disabled={current + 1 >= pages}
            onClick={() => setPage(current + 1)}>{c.next}</button>
        </>}
        <button type="button" className="text-button" onClick={() => change(null)}>{c.remove}</button>
      </div>
    </>}
  </section>
}
