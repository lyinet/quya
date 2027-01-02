import type { alignmentClinicCopy } from './alignmentClinicCopy'
import type { ClinicIssue, ClinicLine } from './alignmentClinic'
import type { ClinicFix } from './clinicRepairs'
import { noteLimit, pitchName, type MelodyNote } from './melody'

type Copy = typeof alignmentClinicCopy.en
type Props = {
  row: ClinicLine
  notes: MelodyNote[]
  copy: Copy
  disabled: boolean
  jump: () => void
  preview?: { issue: ClinicIssue, after: ClinicLine, notes: MelodyNote[] }
  review: (issue?: ClinicIssue) => void
  apply: () => void
}

function describe(note: MelodyNote) {
  return `${pitchName(note.pitch)} ${note.start}–${note.end}`
}

function Timeline({ row, notes }: { row: ClinicLine, notes: MelodyNote[] }) {
  const width = row.end - row.start
  const percent = (ticks: number) => (ticks / width) * 100 + '%'
  return <div className="clinic-timeline" aria-hidden="true"
    style={{ backgroundSize: percent(row.pulse) + ' 100%, ' + percent(row.unit) + ' 100%' }}>
    {notes.filter(note => note.start < row.end && note.end > row.start).map(note => {
      const start = Math.max(row.start, note.start)
      return <span key={note.start} title={describe(note)} data-carry={start !== note.start}
        style={{ left: percent(start - row.start), width: percent(Math.min(row.end, note.end) - start) }} />
    })}
  </div>
}

function reason(issue: ClinicIssue, row: ClinicLine, count: number, c: Copy) {
  const message = c[issue.kind].replace('{n}', String(Math.abs(row.syllables - row.attacks)))
  if (issue.fix) return message
  if (issue.kind === 'missing') return message + ' ' + (count === noteLimit ? c.full : c.noSplit)
  if (issue.kind === 'extra') return message + ' ' + c.noMerge
  if (issue.kind === 'accent') return message + ' ' + c.noMove
  return message
}

function noteList(notes: MelodyNote[]) {
  return notes.map(describe).join(' · ')
}

function Comparison({ copy: c, fix, row, after, notes, candidate }: {
  copy: Copy, fix: ClinicFix, row: ClinicLine, after: ClinicLine, notes: MelodyNote[], candidate: MelodyNote[]
}) {
  return <div className="clinic-comparison">
    {([['before', row, notes, fix.before], ['after', after, candidate, fix.after]] as const)
      .map(([label, line, track, changed]) => <div key={label}>
        <strong>{c[label]}</strong>
        <Timeline row={line} notes={track} />
        <span>{noteList(changed)} {c.ticks}</span>
        <small>{c.attacks} {line.attacks} · {c.sounding} {line.sounding} {c.ticks} · {c.issues} {line.issues.length}</small>
      </div>)}
  </div>
}

export function ClinicLineCard({ row, notes, copy: c, disabled, jump, preview, review, apply }: Props) {
  const position = row.section + '.' + row.line
  return <div className="clinic-line">
    <div className="clinic-tools">
      <button type="button" className="text-button" aria-label={c.jump + ' ' + position} onClick={jump}>
        {position} · {row.text}
      </button>
      <small>{row.start}–{row.end} {c.ticks}</small>
    </div>
    <span>{c.syllables} {row.syllables} · {c.attacks} {row.attacks} · {c.sounding} {row.sounding}/{row.end - row.start} {c.ticks}</span>
    <Timeline row={row} notes={notes} />
    {!row.issues.length && <strong>{c.clean}</strong>}
    {row.issues.length > 0 && <ul>
      {row.issues.map((issue, i) => {
        const fix = issue.fix
        const selected = preview?.issue === issue
        const duplicate = issue.kind === 'hold' && fix?.kind === 'split' &&
          row.issues[0].fix?.before[0] === fix.before[0]
        return <li key={i} data-issue={issue.kind}>
          <div>
            {issue.note && <b>{issue.word && `“${issue.word}” · `}{c.note} {issue.note} · {c.tick} {issue.tick} · {issue.duration} {c.ticks}</b>}
            <p>{reason(issue, row, notes.length, c)}</p>
          </div>
          {fix && !duplicate && <button type="button" className="secondary-button" aria-expanded={selected}
            disabled={disabled} onClick={() => review(selected ? undefined : issue)}>{c[fix.kind]}</button>}
          {selected && fix && <div className="clinic-preview" role="group" aria-label={c.preview}>
            <strong>{c.preview} · {c[fix.kind]}</strong>
            <Comparison copy={c} fix={fix} row={row} after={preview.after} notes={notes} candidate={preview.notes} />
            <div className="clinic-tools">
              <button type="button" className="primary-button" disabled={disabled} onClick={apply}>{c.apply}</button>
              <button type="button" className="text-button" onClick={() => review()}>{c.cancel}</button>
            </div>
          </div>}
        </li>
      })}
    </ul>}
  </div>
}
