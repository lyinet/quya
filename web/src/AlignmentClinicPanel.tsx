import { useMemo, useState } from 'react'
import { defaultAlignment, type AlignmentSettings } from './alignment'
import { alignmentClinic, type ClinicLine, type ClinicIssue } from './alignmentClinic'
import { alignmentClinicCopy } from './alignmentClinicCopy'
import { ClinicLineCard } from './ClinicLineCard'
import { applyClinicFix, type ClinicFix } from './clinicRepairs'
import { kinds, type Section } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import type { MelodyNote } from './melody'
import './alignmentClinic.css'

type Props = {
  lang: GenerationHistoryLanguage
  sections: Section[]
  notes: MelodyNote[]
  settings: AlignmentSettings | null
  disabled: boolean
  change: (notes: MelodyNote[]) => void
  jump: (section: number, line: number) => void
}

type Preview = {
  row: ClinicLine
  issue: ClinicIssue
  after: ClinicLine
  notes: MelodyNote[]
}

const pageSize = 6

export function AlignmentClinicPanel({ lang, sections, notes, settings, disabled, change, jump }: Props) {
  const c = alignmentClinicCopy[lang]
  const [open, setOpen] = useState(false)
  const [section, setSection] = useState(0)
  const [page, setPage] = useState(0)
  const [preview, setPreview] = useState<Preview>()
  const [history, setHistory] = useState<ClinicFix[]>([])
  const timing = settings ?? defaultAlignment
  const report = useMemo(() => open ? alignmentClinic(sections, notes, timing) : null,
    [open, sections, notes, timing])
  const group = report?.groups[Math.min(section, sections.length - 1)]
  const pages = Math.ceil((group?.lines.length ?? 0) / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const rows = group?.lines.slice(current * pageSize, (current + 1) * pageSize) ?? []
  // Recomputing a report gives it new row identities, so stale previews cannot
  // survive a lyric edit, meter round trip, section reorder or piano-roll edit.
  const visible = preview && rows.includes(preview.row) ? preview : undefined
  const last = history.at(-1)
  const undo = open && last ? applyClinicFix(notes, last, true) : null

  function review(row: ClinicLine, issue?: ClinicIssue) {
    if (!issue?.fix || disabled) return setPreview(undefined)
    const candidate = applyClinicFix(notes, issue.fix)
    if (!candidate) return
    const after = alignmentClinic(sections, candidate, timing)?.groups[row.section - 1].lines.find(l => l.line === row.line)
    if (after) setPreview({ row, issue, after, notes: candidate })
  }

  function apply() {
    if (disabled || !visible?.issue.fix) return
    setHistory([...history, visible.issue.fix])
    setPreview(undefined)
    change(visible.notes)
  }

  function restore() {
    if (disabled || !undo) return
    setPreview(undefined)
    setHistory(history.slice(0, -1))
    change(undo)
  }

  return <section className="alignment-clinic" aria-label={c.title}>
    <div className="clinic-tools">
      <button type="button" className="secondary-button" aria-expanded={open}
        onClick={() => { setOpen(!open); setPreview(undefined) }}>{c.title}</button>
      {open && last && <>
        <button type="button" className="secondary-button" disabled={disabled || !undo} onClick={restore}>{c.undo}</button>
        <span role="status">{c.applied} · {history.length}</span>
      </>}
    </div>
    {open && last && !undo && <p role="status">{c.blocked}</p>}
    {open && !report && <p role="alert">{c.invalid}</p>}
    {report && <>
      <div className="clinic-tools">
        <strong>{timing.meter} · {c.bars} {timing.bars_per_line}</strong>
        <span>{c.strong} · {timing.meter === '6/8' ? '1, 4' : timing.meter === '4/4' ? '1, 3' : '1'}</span>
        <strong role="status">{c.issues} · {report.issues}</strong>
      </div>
      <details>
        <summary>{c.rules}</summary>
        <p>{c.timing}</p>
        <p>{c.stress}</p>
        <p>{c.threshold.replace('{hold}', String(report.hold)).replace('{short}', String(report.unit / 2))}</p>
      </details>
      <p className="structure-note">{c.scope}</p>
      {report.trailing > 0 && <p role="status">{c.trailing} · {report.trailing}</p>}
      <div className="clinic-sections" role="group" aria-label={c.sections}>
        {report.groups.map((item, i) => {
          const title = item.section + ' · ' + kinds[item.kind][lang === 'en' ? 0 : lang === 'zh' ? 1 : 2]
          return <button key={i} type="button" className="secondary-button" aria-pressed={item === group}
            onClick={() => { setSection(i); setPage(0); setPreview(undefined) }}>
            <strong>{title}</strong>
            <span>{c.syllables} {item.syllables} · {c.attacks} {item.attacks}</span>
            <span>{c.sounding} {item.sounding}/{item.ticks} {c.ticks}</span>
            <b>{c.issues} · {item.issues}</b>
          </button>
        })}
      </div>
      {!rows.length && <p>{c.empty}</p>}
      {rows.map(row => <ClinicLineCard key={row.section + '.' + row.line} copy={c}
        row={row} notes={notes} disabled={disabled} jump={() => jump(row.section, row.line)}
        preview={visible?.row === row ? visible : undefined} review={issue => review(row, issue)} apply={apply} />)}
      {pages > 1 && <div className="clinic-tools">
        <button type="button" className="text-button" disabled={!current}
          onClick={() => { setPage(current - 1); setPreview(undefined) }}>{c.previous}</button>
        <span>{current + 1} / {pages}</span>
        <button type="button" className="text-button" disabled={current >= pages - 1}
          onClick={() => { setPage(current + 1); setPreview(undefined) }}>{c.next}</button>
      </div>}
    </>}
  </section>
}
