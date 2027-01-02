import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type { AlignedLine } from './alignment'
import { kinds, type Draft } from './drafts'
import {
  branchRows, compareDrafts, historyUrl, validNodes, validSnapshot,
  type DraftNode, type DraftSnapshot, type HeadChange,
} from './draftHistory'
import { DraftMerge } from './DraftMerge'
import { draftHistoryCopy } from './draftHistoryCopy'
import {
  generationHistoryCopy, generationHistoryLanguages, generationLanguage, type GenerationHistoryLanguage,
} from './generations'
import { Locale } from './locale'
import { pitchName, type MelodyNote } from './melody'
import { energySummary, sectionEnergyCopy } from './sectionEnergyCopy'
import { Load, type RequestApi } from './WorkspaceApi'
import './draftHistory.css'

type Language = GenerationHistoryLanguage
type Props = {
  api: RequestApi
  draft: Draft
  dirty: boolean
  busy: boolean
  error?: 'stale' | 'unconfirmed'
  change: (change: HeadChange) => void
}

function Changes({ a, b, lang }: { a: DraftSnapshot, b: DraftSnapshot, lang: Language }) {
  const c = draftHistoryCopy[lang]
  const diff = useMemo(() => compareDrafts(a, b), [a, b])
  const kindIndex = lang === 'en' ? 0 : lang === 'zh' ? 1 : 2
  const text = (value: string, field: string) => field === 'kind'
    ? kinds[value as keyof typeof kinds][kindIndex] : value || c.blank
  const note = (n: MelodyNote) => pitchName(n.pitch) + ' · ' + c.ticks + ' ' + n.start + '–' + n.end
  const line = (l: AlignedLine) => [
    c.syllables + ' ' + l.syllables, c.bars + ' [' + l.bars.join(', ') + ']',
    'Δ ' + l.delta, l.flagged ? c.flagged : c.clear,
  ].join(' · ')

  function format<T>(row: {
    before?: T, after?: T, field?: keyof typeof c, section?: number, left?: number, right?: number
  }, label: string, render: (v: T) => string) {
    const name = (row.section ? c.section + ' ' + row.section + ' · ' : '') + label
    const value = (item: T | undefined, index?: number) =>
      item === undefined ? '—' : (index ? index + ' · ' : '') + render(item)
    return [name, value(row.before, row.left), value(row.after, row.right)]
  }
  const basic = (row: typeof diff.lyrics[number]) => format(row, c[row.field], v => text(v, row.field))
  const groups: [string, string[][]][] = [
    [c.lyrics, diff.lyrics.map(basic)],
    [c.chords, diff.chords.map(basic)],
    [c.melody, diff.melody.map(row => format(row, c.note, note))],
    [c.alignment, [...diff.settings.map(basic), ...diff.lines.map(row => format(row, c.line, line))]],
  ]
  const energy: string[][] = []
  for (let i = 0; i < Math.max(a.sections.length, b.sections.length); i++) {
    const left = energySummary(lang, a.sections[i])
    const right = energySummary(lang, b.sections[i])
    if (left !== right) energy.push([c.section + ' ' + (i + 1), left || '—', right || '—'])
  }
  if (energy.length) groups.push([sectionEnergyCopy[lang].title, energy])
  return <div className="draft-differences">
    {groups.map(([name, rows]) => <section key={name}>
      <h3>{name} · {rows.length}</h3>
      {!rows.length ? <p>{c.equal}</p> : <table aria-label={name}>
        <thead><tr><th scope="col">{name}</th><th scope="col">A · R{a.revision}</th><th scope="col">B · R{b.revision}</th></tr></thead>
        <tbody>{rows.map(([label, before, after], i) => <tr key={i}>
          <th scope="row">{label}</th><td>{before}</td><td>{after}</td>
        </tr>)}</tbody>
      </table>}
    </section>)}
  </div>
}

function Snapshot({ api, id, lang, revision, children }: {
  api: RequestApi, id: string, lang: Language, revision: number, children: (s: DraftSnapshot) => ReactNode
}) {
  const validate = useCallback((value: unknown): value is DraftSnapshot =>
    validSnapshot(value, id, revision), [id, revision])
  const c = draftHistoryCopy[lang]
  return <Load api={api} url={historyUrl(id) + '/' + revision} validate={validate}
    loading={c.loading} errorCopy={c}>{children}</Load>
}

function Branches({ nodes, lang, api, draft, busy, dirty, change }: Props & { nodes: DraftNode[], lang: Language }) {
  const c = draftHistoryCopy[lang]
  const head = draft.head_revision ?? draft.revision
  const rows = useMemo(() => branchRows(nodes), [nodes])
  const [left, setLeft] = useState(nodes.find(n => n.revision !== head)?.revision ?? head)
  const [right, setRight] = useState(head)
  const [mode, setMode] = useState<'compare' | 'merge'>()
  if (!nodes.some(n => n.revision === head) || nodes.at(-1)!.revision > draft.revision) {
    return <p role="alert">{c.stale}</p>
  }
  function picker(label: string, value: number, select: (v: number) => void) {
    return <label>{label}
      <select aria-label={label} value={value} disabled={busy}
        onChange={e => { select(Number(e.target.value)); setMode(undefined) }}>
        {nodes.map(n => <option key={n.revision} value={n.revision}>R{n.revision}</option>)}
      </select>
    </label>
  }
  return <>
    <ol aria-label={c.title}>
      {rows.map(({ node, depth, branch }) => {
        const n = node.revision
        return <li key={n} aria-current={head === n || undefined} style={{ marginInlineStart: Math.min(depth, 5) * 14 }}>
          <div>
            <strong>{n === branch && depth > 0 ? '↳ ' : ''}R{n}</strong>
            {n === head && <b>{c.current}</b>}
            <span>{c.branch} R{branch}</span>
            {node.parent_revision && <span>{node.merge_revision ? c.mergedFrom : c.parent} R{node.parent_revision}
              {node.merge_revision && ' + R' + node.merge_revision}</span>}
          </div>
          <div>
            {(['fork', 'switch'] as const).map(action =>
              <button key={action} type="button" disabled={dirty || busy || (action === 'switch' && head === n)}
                aria-label={c[action] + ' R' + n} onClick={() => change({ action, source: n })}>{c[action]} R{n}</button>)}
          </div>
        </li>
      })}
    </ol>
    {nodes.length > 1 && <div className="history-tools">
      {picker(c.pickA, left, setLeft)}
      {picker(c.pickB, right, setRight)}
      {(['compare', 'merge'] as const).map(value =>
        <button key={value} type="button" className="secondary-button" disabled={busy || left === right}
          aria-pressed={mode === value} onClick={() => setMode(value)}>{c[value]}</button>)}
    </div>}
    {mode && <Snapshot key={left + '-' + right} api={api} lang={lang} id={draft.id} revision={left}>
      {a => <Snapshot api={api} lang={lang} id={draft.id} revision={right}>
        {b => mode === 'compare' ? <Changes a={a} b={b} lang={lang} />
          : <DraftMerge a={a} b={b} lang={lang} dirty={dirty} busy={busy} change={change}
            cancel={() => setMode(undefined)} />}
      </Snapshot>}
    </Snapshot>}
  </>
}

export function DraftHistory(props: Props) {
  const { draft, api, dirty, error } = props
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<Language>()
  const lang = selected ?? locale
  const c = draftHistoryCopy[lang]
  const [open, setOpen] = useState(false)
  return <section className="draft-target draft-history" lang={lang} aria-label={c.title}>
    <div className="history-tools">
      <button type="button" className="secondary-button" aria-expanded={open} disabled={props.busy}
        onClick={() => setOpen(!open)}>
        {c.title}
      </button>
      <strong role="status">{c.current} · R{draft.head_revision ?? draft.revision}</strong>
      <select aria-label={c.language} value={lang === 'zh-Hant' ? 'zh-TW' : lang}
        onChange={e => setSelected(generationLanguage(e.target.value))}>
        {generationHistoryLanguages.map(value =>
          <option key={value} value={value}>{generationHistoryCopy[value].name}</option>)}
      </select>
    </div>
    {error && <p role="alert">{c[error]}</p>}
    {open && <>
      <p className="structure-note">{c.help}</p>
      {dirty && <p role="status">{c.dirty}</p>}
      <Load key={draft.revision} api={api} url={historyUrl(draft.id)} loading={c.loading}
        errorCopy={c} validate={validNodes}>
        {nodes => <Branches {...props} nodes={nodes} lang={lang} />}
      </Load>
    </>}
  </section>
}
