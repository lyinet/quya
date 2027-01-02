import { useEffect, useRef, useState } from 'react'
import { pitchName, type MelodyNote } from './melody'
import { playMelody, previewBpm } from './melodyPlayback'
import { melodyVariantCopy } from './melodyVariantCopy'
import { maxSeed, melodyVariant, parseSeed, variationKinds, type VariationKind } from './melodyVariants'
import type { RollProps } from './PianoRoll'
import './melodyVariants.css'

type Comparison = Pick<RollProps, 'lang' | 'notes'> & { candidate: MelodyNote[] }
type Track = 'current' | 'candidate'

function Audition({ lang, notes, candidate }: Comparison) {
  const c = melodyVariantCopy[lang]
  const [playing, setPlaying] = useState<Track>()
  const [failed, setFailed] = useState(false)
  const stop = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => stop.current?.(), [])

  function halt() {
    stop.current?.()
    stop.current = undefined
    setPlaying(undefined)
  }
  function play(track: Track) {
    halt()
    setFailed(false)
    const origin = Math.min(notes[0].start, candidate[0].start)
    try {
      stop.current = playMelody(track === 'current' ? notes : candidate, origin, error => {
        setPlaying(undefined)
        setFailed(error)
      })
      setPlaying(track)
    } catch {
      setFailed(true)
    }
  }
  return <>
    <div className="variation-tools">
      <button type="button" className="secondary-button" aria-pressed={playing === 'current'}
        onClick={() => play('current')}>{c.playCurrent}</button>
      <button type="button" className="secondary-button" aria-pressed={playing === 'candidate'}
        onClick={() => play('candidate')}>{c.playCandidate}</button>
      <button type="button" className="secondary-button" disabled={!playing} onClick={halt}>{c.stop}</button>
      <span role="status">{playing && c.playing + ' · ' + c[playing] + ' · '}{previewBpm} {c.tempo}</span>
    </div>
    {failed && <p role="alert" className="form-error">{c.audioError}</p>}
  </>
}

function Contours({ lang, notes, candidate }: Comparison) {
  const c = melodyVariantCopy[lang]
  const both = [...notes, ...candidate]
  const pitches = both.map(n => n.pitch)
  const high = Math.max(...pitches)
  const range = high - Math.min(...pitches) + 1
  const first = Math.min(notes[0].start, candidate[0].start)
  const span = Math.max(notes.at(-1)!.end, candidate.at(-1)!.end) - first
  const tracks = { current: notes, candidate }
  return <div className="variation-contours">
    {(['current', 'candidate'] as const).map(side => {
      const track = tracks[side]
      return <figure key={side}>
        <figcaption>{c[side]} · {c.notes} {track.length} · {c.ticks} {track[0].start}–{track.at(-1)!.end}</figcaption>
        <div className="variation-roll" aria-hidden="true">
          {track.map(n => <span key={n.start} style={{
            left: (n.start - first) / span * 100 + '%', width: (n.end - n.start) / span * 100 + '%',
            top: (high - n.pitch + 0.5) / range * 100 + '%',
          }} />)}
        </div>
        <details>
          <summary>{c.detail} · {c[side]}</summary>
          <p>{track.map(n => pitchName(n.pitch) + ' ' + n.start + '–' + n.end).join(' · ')}</p>
        </details>
      </figure>
    })}
  </div>
}

type Variation = { source: MelodyNote[], result: MelodyNote[] }

export function MelodyVariantPanel({ lang, notes, change, disabled, meter }: RollProps) {
  const c = melodyVariantCopy[lang]
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<VariationKind>('rhythm')
  const [seed, setSeed] = useState('1')
  const [preview, setPreview] = useState<{ source: MelodyNote[], result: MelodyNote[] | null, meter: RollProps['meter'] }>()
  const [history, setHistory] = useState<Variation[]>([])
  const value = parseSeed(seed)
  // Grid edits produce a new array. Never audition or undo across a manual edit.
  const current = preview?.source === notes && (kind !== 'rhythm' || preview.meter === meter) ? preview : undefined
  const undo = history.at(-1)
  const canUndo = undo?.result === notes

  function generate(next: number) {
    setSeed(String(next))
    setPreview({ source: notes, result: melodyVariant(notes, kind, next, meter), meter })
  }

  function apply(result: MelodyNote[]) {
    if (disabled || result !== current?.result) return
    setHistory([...(canUndo ? history : []), { source: notes, result }])
    setPreview(undefined)
    change(result)
  }

  return <section className="melody-variations" aria-label={c.title}>
    <div className="variation-tools">
      <button type="button" className="secondary-button" aria-expanded={open}
        onClick={() => setOpen(!open)}>{c.title}</button>
      {canUndo && <>
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => {
          if (disabled) return
          setHistory(history.slice(0, -1))
          setPreview(undefined)
          change(undo.source)
        }}>{c.undo}</button>
        <span role="status">{c.applied} · {history.length}</span>
      </>}
    </div>
    {open && (!notes.length ? <p className="structure-note">{c.empty}</p> : <>
      <p className="structure-note">{c.help} {c.scope}</p>
      <div className="variation-tools variation-settings">
        <label>{c.kind}
          <select aria-label={c.kind} value={kind} onChange={e => {
            setKind(e.target.value as VariationKind)
            setPreview(undefined)
          }}>
            {variationKinds.map(mode => <option key={mode} value={mode}>{c[mode]}</option>)}
          </select>
        </label>
        <label>{c.seed}
          <input aria-label={c.seed} inputMode="numeric" value={seed} aria-invalid={value === null}
            onChange={e => { setSeed(e.target.value); setPreview(undefined) }}
            onKeyDown={e => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              if (value !== null && !disabled && !current) generate(value)
            }} />
        </label>
        <button type="button" className="secondary-button" disabled={disabled || value === null}
          onClick={() => value !== null && generate(value === maxSeed ? 0 : value + 1)}>{c.next}</button>
        <button type="button" className="primary-button" disabled={disabled || value === null || !!current}
          onClick={() => value !== null && generate(value)}>{c.generate}</button>
      </div>
      <p className="structure-note">{kind === 'rhythm' && meter + ' · '}{c[`${kind}Help`]}</p>
      {value === null && <p role="alert" className="form-error">{c.invalidSeed}</p>}
      {current && (current.result ? <>
        <Contours lang={lang} notes={notes} candidate={current.result} />
        {!disabled && <Audition key={seed} lang={lang} notes={notes} candidate={current.result} />}
        <button type="button" className="primary-button" disabled={disabled}
          onClick={() => apply(current.result!)}>{c.apply}</button>
      </> : <p role="status">{c.unavailable}</p>)}
    </>)}
  </section>
}
