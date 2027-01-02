import { useState } from 'react'
import type { Section } from './drafts'
import { generationHistoryCopy, generationHistoryLanguages, generationLanguage } from './generations'
import type { GenerationHistoryLanguage } from './generations'
import { analysisPath, lyricSnapshot, validAnalysis } from './lyricAnalysis'
import type { AnalyzedLine, LyricAnalysis } from './lyricAnalysis'
import { analysisCopy } from './lyricAnalysisCopy'
import type { AnalysisCopy } from './lyricAnalysisCopy'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import './lyricAnalysis.css'

function position(row: AnalyzedLine) {
  return `${row.section}.${row.line}`
}

type JumpProps = { onJump: (section: number, line: number) => void }

function Line({ row, text, copy, onJump }: JumpProps & { row: AnalyzedLine, text: string, copy: AnalysisCopy }) {
  const { group, ending, rhyme } = row
  const start = text.lastIndexOf(ending)
  return <li data-rhyme-group={group ?? undefined} data-color={group && (group - 1) % 6}>
    <button type="button" className="analysis-position" aria-label={copy.jump + ' ' + position(row)}
      onClick={() => onJump(row.section, row.line)}>{position(row)}</button>
    <div>
      <p>{text.slice(0, start)}{group ? <mark>{ending}</mark> : <strong>{ending}</strong>}{text.slice(start + ending.length)}</p>
      <small>{copy.chars} {row.characters} · {copy.syllables} ≈ {row.syllables}</small>
    </div>
    {rhyme && <span>{group ? `${copy.group} ${group} · ` : ''}{rhyme}</span>}
  </li>
}

function Report({ report, texts, copy, onJump }: JumpProps & { report: LyricAnalysis, texts: string[], copy: AnalysisCopy }) {
  const groups = new Set(report.lines.map(l => l.group).filter(Boolean))
  return <>
    <p className="analysis-note">{copy.note}</p>
    <div className="analysis-stats" role="status">
      <span>{copy.regularity} <b>{report.regularity === null ? '—' : report.regularity + '%'}</b></span>
      <span>{copy.typical} <b>{report.typical_syllables}</b></span>
      <span>{copy.groups} <b>{groups.size}</b></span>
    </div>
    <ol className="analysis-lines" tabIndex={0} aria-label={copy.title}>
      {report.lines.map((row, i) => <Line key={position(row)} row={row} text={texts[i]} copy={copy} onJump={onJump} />)}
    </ol>
    <h4>{copy.suggestions}</h4>
    {report.suggestions.length ? <ul className="analysis-suggestions" tabIndex={0} aria-label={copy.suggestions}>
      {report.suggestions.map(({ line_index, reference_index, kind }, i) => {
        const prior = reference_index === null ? '' : position(report.lines[reference_index])
        return <li key={i}>
          <b>{position(report.lines[line_index])}</b>{' '}
          {copy[kind].replace('{ref}', prior).replace('{target}', String(report.typical_syllables))}
        </li>
      })}
    </ul> : <p>{report.lines.length === 1 ? copy.solo : copy.clear}</p>}
  </>
}

// A new edit unmounts this request and its report together. useAction aborts
// the request on unmount, even if the API ignores cancellation and resolves late.
function AnalysisRun({ api, sections, copy, onJump }: JumpProps & { api: RequestApi, sections: Section[], copy: AnalysisCopy }) {
  const { run, busy, error } = useAction()
  const [report, setReport] = useState<LyricAnalysis>()
  const snapshot = lyricSnapshot(sections)
  function analyze() {
    if (!snapshot?.lines.length || busy) return
    void run(async signal => {
      const value = await api<unknown>(analysisPath, {
        method: 'POST', signal, body: JSON.stringify({ sections: snapshot.texts }),
      })
      if (!validAnalysis(value, snapshot.lines)) throw new TypeError('Invalid lyric analysis')
      return value
    }, setReport)
  }
  if (snapshot && report) return <>
    <button type="button" className="text-button" onClick={() => setReport(undefined)}>{copy.close}</button>
    <Report report={report} texts={snapshot.lines.map(line => line.text)} copy={copy} onJump={onJump} />
  </>
  return <>
    {!snapshot?.lines.length && <p className="analysis-note">{snapshot ? copy.empty : copy.limits}</p>}
    <button type="button" className="secondary-button" onClick={analyze} disabled={!snapshot?.lines.length || busy}>
      {busy ? copy.busy : error ? copy.retry : copy.analyze}
    </button>
    {error && <p role="alert" className="form-error">{copy.failed}</p>}
  </>
}

export function LyricAnalysisPanel({ api, sections, revision, language, onJump }: JumpProps & {
  api: RequestApi, sections: Section[], revision: number, language: GenerationHistoryLanguage
}) {
  const [selected, setSelected] = useState<GenerationHistoryLanguage>()
  const lang = selected ?? language
  const copy = analysisCopy[lang]
  return <section className="lyric-analysis" lang={lang} aria-label={copy.title}>
    <header>
      <h3>{copy.title}</h3>
      <select aria-label={copy.language} value={lang === 'zh-Hant' ? 'zh-TW' : lang}
        onChange={event => setSelected(generationLanguage(event.target.value))}>
        {generationHistoryLanguages.map(value =>
          <option key={value} value={value}>{generationHistoryCopy[value].name}</option>)}
      </select>
    </header>
    <AnalysisRun key={revision} api={api} sections={sections} copy={copy} onJump={onJump} />
  </section>
}
