import { useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import type { AlignmentSettings } from './alignment'
import type { GenerationHistoryLanguage } from './generations'
import {
  dragNote, insertNote, noteLimit, pitchName, quantizeMelody, sameMelody, ticksPerBeat, trackEnd, transposeMelody,
} from './melody'
import type { DragPart, MelodyNote } from './melody'
import { pianoRollCopy } from './pianoRollCopy'
import { MelodyVariantPanel } from './MelodyVariantPanel'
import './pianoRoll.css'

const step = 36
const row = 28
const pitches = Array.from({ length: 128 }, (_, i) => 127 - i)
type Gesture = {
  id: number, index: number, x: number, y: number, part: DragPart, original: MelodyNote[]
}
export type RollProps = {
  meter: AlignmentSettings['meter']
  lang: GenerationHistoryLanguage, notes: MelodyNote[], change: (notes: MelodyNote[]) => void, disabled: boolean
}

function Grid({ lang, notes, change, disabled }: RollProps) {
  const c = pianoRollCopy[lang]
  const view = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const reveal = useRef(false)
  const gesture = useRef<Gesture | null>(null)
  const [preview, setPreview] = useState<{ index: number, note: MelodyNote }>()
  const [error, setError] = useState<'invalid' | 'collision' | 'range' | 'full'>()
  const [selected, setSelected] = useState(0)
  const [visible, setVisible] = useState(16)
  const [first] = useState(notes[0])
  const end = notes.at(-1)?.end ?? 0
  const beats = Math.min(trackEnd / ticksPerBeat, Math.max(visible, Math.ceil(end / ticksPerBeat) + 4))
  const current = notes[selected]
  const describe = (note: MelodyNote) =>
    pitchName(note.pitch) + ' · ' + c.beats + ' ' + (1 + note.start / ticksPerBeat) + '–' + (1 + note.end / ticksPerBeat)

  useLayoutEffect(() => {
    const pane = view.current!
    pane.scrollTop = (127 - (first?.pitch ?? 60)) * row - 4 * row
    pane.scrollLeft = Math.max(0, ((first?.start ?? 0) - ticksPerBeat) * step)
  }, [first])

  useLayoutEffect(() => {
    if (!reveal.current) return
    reveal.current = false
    active.current?.focus()
    active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [notes])

  function apply(next: MelodyNote[] | null, reason: 'collision' | 'range' | 'invalid' = 'invalid') {
    if (disabled) return
    if (!next) return setError(reason)
    setError(undefined)
    if (!sameMelody(notes, next)) change(next)
  }

  function place(note: MelodyNote, replace?: number, focus = false) {
    if (disabled) return
    if (replace === undefined && notes.length >= noteLimit) return setError('full')
    const next = insertNote(notes, note, replace)
    if (next) {
      const index = next.indexOf(note)
      // Buttons are keyed by time order. After a crossing, the old button
      // represents a different note, so move focus with the selection.
      reveal.current = focus || (replace !== undefined && index !== replace)
      setSelected(index)
    }
    apply(next)
  }

  function add(start: number, pitch: number, focus = false) {
    const limit = notes.find(n => n.start > start)?.start ?? trackEnd
    place({ pitch, start, end: Math.min(start + ticksPerBeat, limit) }, undefined, focus)
  }

  function remove(i: number) {
    apply(notes.filter((_, j) => i !== j))
    setSelected(Math.max(0, Math.min(i, notes.length - 2)))
  }

  function key(e: KeyboardEvent, i: number) {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      remove(i)
      return
    }
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const dy = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
    if (!dx && !dy) return
    e.preventDefault()
    const part = dx && e.shiftKey ? 'start' : dx && e.altKey ? 'end' : 'move'
    place(dragNote(notes[i], part, dx, dy), i, true)
  }

  function begin(e: PointerEvent<HTMLButtonElement>, index: number) {
    if (disabled || e.button !== 0 || gesture.current) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const handle = (e.target as HTMLElement).getAttribute('data-edge')
    const part = handle === 'start' || handle === 'end' ? handle : 'move'
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, part, index, original: notes }
    setSelected(index)
  }

  function cancel() {
    gesture.current = null
    setPreview(undefined)
  }

  function drag(e: PointerEvent, finish: boolean) {
    const g = gesture.current
    if (!g || e.pointerId !== g.id) return
    if (disabled || notes !== g.original) return cancel()
    const note = dragNote(notes[g.index], g.part, Math.round((e.clientX - g.x) / step), Math.round((g.y - e.clientY) / row))
    if (finish) {
      cancel()
      place(note, g.index)
    } else {
      setPreview({ index: g.index, note })
    }
  }

  return <>
    <p className="structure-note">{c.help} {c.keys}</p>
    <div className="roll-tools">
      <button type="button" disabled={notes.length >= noteLimit || end >= trackEnd}
        onClick={() => add(end, current?.pitch ?? 60, true)}>{c.add}</button>
      <button type="button" disabled={!current} onClick={() => remove(selected)}>{c.remove}</button>
      <button type="button" disabled={!notes.length} onClick={() => apply(quantizeMelody(notes), 'collision')}>{c.snap}</button>
      <button type="button" disabled={!notes.length} onClick={() => apply(transposeMelody(notes, -1), 'range')}>{c.down}</button>
      <button type="button" disabled={!notes.length} onClick={() => apply(transposeMelody(notes, 1), 'range')}>{c.up}</button>
    </div>
    <div className="roll-scroll" ref={view} role="region" aria-label={c.title} tabIndex={0}>
      <div className="roll-ruler" style={{ width: beats * ticksPerBeat * step }}>
        {Array.from({ length: beats }, (_, i) => <span key={i}>{i + 1}</span>)}
      </div>
      <div className="roll-body">
        <div className="roll-keys" aria-hidden="true">
          {pitches.map(p => <span key={p} style={{ height: row }} data-black={pitchName(p).includes('♯')}>{pitchName(p)}</span>)}
        </div>
        <div className="roll-grid" style={{ width: beats * ticksPerBeat * step,
          backgroundSize: step * ticksPerBeat + 'px 100%, ' + step + 'px ' + row + 'px, 100% ' + row + 'px' }}
          onClick={e => {
            if (disabled || e.target !== e.currentTarget) return
            const rect = e.currentTarget.getBoundingClientRect()
            add(Math.floor((e.clientX - rect.left) / step), 127 - Math.floor((e.clientY - rect.top) / row))
          }}>
          {notes.map((n, i) => {
            const shown = preview?.index === i ? preview.note : n
            const label = c.note + ' ' + (i + 1) + ' · ' + describe(n)
            return <button key={i} type="button" className="roll-note" aria-label={label} title={label}
              ref={selected === i ? active : null} aria-pressed={selected === i} onFocus={() => setSelected(i)}
              onClick={e => { if (!e.detail) setSelected(i) }}
              style={{ left: shown.start * step, width: Math.max(step, (shown.end - shown.start) * step),
                top: (127 - shown.pitch) * row + 1, height: row - 2 }}
              onKeyDown={e => key(e, i)} onPointerDown={e => begin(e, i)}
              onPointerMove={e => drag(e, false)} onPointerUp={e => drag(e, true)}
              onPointerCancel={cancel} onLostPointerCapture={cancel}>
              <span data-edge="start" />{pitchName(shown.pitch)}<span data-edge="end" />
            </button>
          })}
        </div>
      </div>
    </div>
    <div className="roll-tools">
      <span aria-live="polite">{current && describe(preview?.note ?? current)}</span>
      <button type="button" disabled={beats >= trackEnd / ticksPerBeat}
        onClick={() => setVisible(beats + 16)}>{c.extend}</button>
    </div>
    {error && <p role="alert" className="form-error">{c[error]}</p>}
  </>
}

export function PianoRoll(props: RollProps) {
  const [open, setOpen] = useState(false)
  const [gridVersion, setGridVersion] = useState(0)
  return <>
    <div className="piano-roll">
      <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {pianoRollCopy[props.lang].title}
      </button>
      <small>{props.notes.length} / {noteLimit}</small>
      {open && <Grid key={gridVersion} {...props} />}
    </div>
    <MelodyVariantPanel {...props} change={next => {
      // Replacement may remove the selected note or move the whole pitch range.
      setGridVersion(version => version + 1)
      props.change(next)
    }} />
  </>
}
