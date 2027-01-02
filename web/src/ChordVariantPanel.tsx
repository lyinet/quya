import { useMemo, useState } from 'react'
import { inverseChords } from './chordFit'
import { chordFitCopy } from './chordFitCopy'
import { playProgression } from './chordPlayback'
import { chordVariantCopy } from './chordVariantCopy'
import {
  chordVariant, chordVariantKinds, majorKeys, melodyFit, validProgression,
  type ChordVariantKind, type MajorKey, type Meter,
} from './chordVariants'
import { kinds, type Section } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import type { MelodyNote } from './melody'
import { melodyVariantCopy } from './melodyVariantCopy'
import { VariationAudition } from './VariationAudition'
import { maxSeed, parseSeed } from './variationSeed'
import './chordVariants.css'

type Source = { sections: Section[], melody: MelodyNote[], meter: Meter }
type Props = Source & { lang: GenerationHistoryLanguage, disabled: boolean, update: (next: Section[]) => void }
type Preview = { source: Source, candidate: Section[] }

function Comparison({ lang, preview }: { lang: GenerationHistoryLanguage, preview: Preview }) {
  const c = chordVariantCopy[lang]
  const fit = chordFitCopy[lang]
  const { source: { sections, melody, meter }, candidate } = preview
  const before = useMemo(() => melodyFit(sections, melody, meter), [sections, melody, meter])
  const after = useMemo(() => melodyFit(candidate, melody, meter), [candidate, melody, meter])
  const changed = candidate.reduce((sum, s, i) => sum +
    (s.chords?.filter((chord, j) => chord !== sections[i].chords?.[j]).length ?? 0), 0)
  const langIndex = lang === 'en' ? 0 : lang === 'zh' ? 1 : 2
  return <div className="chord-comparison">
    <strong>{meter} · {c.changes} · {changed}</strong>
    <div className="chord-pair" role="group" aria-label={c.fit}>
      {([['current', before], ['candidate', after]] as const).map(([side, score]) =>
        <div key={side}>
          <strong>{c[side]}</strong>
          {score && score.percent !== null && <>
            <b>{score.percent}%</b>
            <meter aria-label={c[side] + ' · ' + c.fit} value={score.percent} min={0} max={100} />
            <span>{fit.clashes} {score.clashes} / {score.ticks}</span>
          </>}
        </div>)}
    </div>
    <p role="status">{c.fit} · {before?.ticks ? c.measure : c.noScore}</p>
    <div className="chord-rows">
      {sections.map(({ kind, chords }, i) => !chords?.length ? null : <div key={i}>
        <strong>{fit.section} {i + 1} · {kinds[kind][langIndex]}</strong>
        <div className="chord-pair">
          {[chords, candidate[i].chords!].map((row, side) => <ol key={side} aria-label={side ? c.candidate : c.current}>
            {row.map((chord, j) => <li key={j}>{side && chord !== chords[j] ? <mark>{chord}</mark> : chord}</li>)}
          </ol>)}
        </div>
      </div>)}
    </div>
  </div>
}

export function ChordVariantPanel({ lang, sections, melody, meter, update, disabled }: Props) {
  const c = chordVariantCopy[lang]
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<ChordVariantKind>('substitute')
  const [tonic, setTonic] = useState<MajorKey>('C')
  const [seed, setSeed] = useState('1')
  const [history, setHistory] = useState<ReturnType<typeof inverseChords>[]>([])
  const [preview, setPreview] = useState<Preview>()
  // A round trip to the same meter or melody still needs a fresh preview.
  const source = useMemo(() => ({ sections, melody, meter }), [sections, melody, meter])
  const current = preview?.source === source ? preview : undefined
  const undo = history.at(-1)?.(sections)
  const value = parseSeed(seed)

  function generate(next: number) {
    if (disabled) return
    setSeed(String(next))
    const candidate = chordVariant(sections, kind, next, tonic)
    setPreview(candidate ? { source, candidate } : undefined)
  }

  function apply() {
    if (!current || disabled) return
    setHistory([...(undo ? history : []), inverseChords(sections, current.candidate)])
    setPreview(undefined)
    update(current.candidate)
  }

  return <section className="chord-variations" aria-label={c.title}>
    <div className="variation-tools">
      <button type="button" className="secondary-button" aria-expanded={open}
        onClick={() => setOpen(!open)}>{c.title}</button>
      {undo && <>
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => {
          if (disabled) return
          setPreview(undefined)
          setHistory(history.slice(0, -1))
          update(undo)
        }}>{c.undo}</button>
        <span role="status">{c.applied} · {history.length}</span>
      </>}
    </div>
    {open && (!sections.some(s => s.chords?.length) ? <p className="structure-note">{c.empty}</p>
      : !validProgression(sections) ? <p role="alert">{chordFitCopy[lang].invalid}</p> : <>
        <p className="structure-note">{c.help}</p>
        <div className="variation-tools variation-settings">
          <label>{c.kind}
            <select aria-label={c.kind} value={kind} onChange={e => {
              setKind(e.target.value as ChordVariantKind)
              setPreview(undefined)
            }}>
              {chordVariantKinds.map(mode => <option key={mode} value={mode}>{c[mode]}</option>)}
            </select>
          </label>
          {kind === 'borrow' && <label>{c.key}
            <select aria-label={c.key} value={tonic} onChange={e => {
              setTonic(e.target.value as MajorKey)
              setPreview(undefined)
            }}>
              {majorKeys.map(key => <option key={key} value={key}>{key}</option>)}
            </select>
          </label>}
          <label>{c.seed}
            <input aria-label={c.seed} inputMode="numeric" value={seed} aria-invalid={value === null}
              onChange={e => { setSeed(e.target.value); setPreview(undefined) }}
              onKeyDown={e => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                if (value !== null && !current) generate(value)
              }} />
          </label>
        </div>
        <p className="structure-note">{meter} · {c[`${kind}Help`]}</p>
        {value === null && <p role="alert" className="form-error">{melodyVariantCopy[lang].invalidSeed}</p>}
        <div className="variation-tools">
          <button type="button" className="primary-button" disabled={disabled || value === null || !!current}
            onClick={() => value !== null && generate(value)}>{c.generate}</button>
          <button type="button" className="secondary-button" disabled={disabled || value === null}
            onClick={() => value !== null && generate(value === maxSeed ? 0 : value + 1)}>{c.next}</button>
        </div>
        {current && <>
          <Comparison lang={lang} preview={current} />
          {!disabled && <VariationAudition key={seed} lang={lang} labels={c} start={(track, finished) =>
            playProgression(track === 'current' ? sections : current.candidate, meter, finished)} />}
          <p className="structure-note">{c.scope}</p>
          <button type="button" className="primary-button" disabled={disabled} onClick={apply}>{c.apply}</button>
        </>}
      </>)}
  </section>
}
