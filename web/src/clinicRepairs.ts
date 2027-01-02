import { noteLimit, sameMelody, trackEnd, validMelody, type MelodyNote } from './melody'

export type ClinicFix = {
  kind: 'split' | 'merge' | 'move' | 'shorten'
  before: MelodyNote[]
  after: MelodyNote[]
}

export type LineWindow = { start: number, end: number, unit: number, pulse: number }

const length = (note: MelodyNote) => note.end - note.start

// Address the edited span by time and content, never by a saved array index.
// This also protects later piano-roll edits if restoring a note would overlap them.
export function applyClinicFix(notes: MelodyNote[], fix: ClinicFix, undo = false) {
  const [source, replacement] = undo ? [fix.after, fix.before] : [fix.before, fix.after]
  if (!source.length || !replacement.length || !validMelody(notes)) return null
  const from = notes.findIndex(note => note.start === source[0].start)
  if (from < 0 || !sameMelody(source, notes.slice(from, from + source.length))) return null
  const result = [...notes.slice(0, from), ...replacement, ...notes.slice(from + source.length)]
  return validMelody(result) ? result : null
}

export function splitNote(note: MelodyNote, line: LineWindow, count: number,
  hold: number, stressedOnset: boolean): ClinicFix | undefined {
  if (count >= noteLimit || length(note) < 2 || note.start < line.start || note.end > line.end) return
  const center = (note.start + note.end) / 2
  const grid = Math.round(center / line.unit) * line.unit
  // Prefer a slot boundary, unless it would waste a usable half-slot.
  const min = Math.min(Math.floor(length(note) / 2), line.unit / 2)
  const midpoint = Math.floor(center)
  const fitsGrid = grid - note.start >= min && note.end - grid >= min
  // Rounding to a slot can leave a long hold on either side. Keep a strong
  // onset for an accented syllable, otherwise avoid a second repair.
  const clearsHold = Math.max(grid - note.start, note.end - grid) >= hold &&
    Math.max(midpoint - note.start, note.end - midpoint) < hold
  const keepAccent = stressedOnset && grid % line.pulse === 0
  const cut = fitsGrid && (!clearsHold || keepAccent) ? grid : midpoint
  return { kind: 'split', before: [note], after: [{ ...note, end: cut }, { ...note, start: cut }] }
}

export function mergeAdjacent(notes: MelodyNote[], line: LineWindow): ClinicFix | undefined {
  let best: ClinicFix | undefined
  let interval = Infinity
  let span = Infinity
  for (let i = 1; i < notes.length; i++) {
    const left = notes[i - 1]
    const right = notes[i]
    // Keep rests and phrase boundaries. Prefer repeated pitches, then close
    // pitches with the shortest combined duration. Ties keep the first note.
    if (left.start < line.start || left.end !== right.start || right.end > line.end) continue
    const distance = Math.abs(left.pitch - right.pitch)
    const duration = right.end - left.start
    if (distance > interval || (distance === interval && duration >= span)) continue
    interval = distance
    span = duration
    const pitch = length(left) >= length(right) ? left.pitch : right.pitch
    best = { kind: 'merge', before: [left, right], after: [{ pitch, start: left.start, end: right.end }] }
  }
  return best
}

export function moveStress(notes: MelodyNote[], index: number, line: LineWindow): ClinicFix | undefined {
  const note = notes[index]
  if (note.start < line.start || note.end > line.end || note.start % line.pulse === 0) return
  const previous = notes[index - 1]
  const limit = Math.min(line.end, trackEnd, notes[index + 1]?.start ?? trackEnd)
  const left = Math.floor(note.start / line.pulse) * line.pulse
  const candidates = [left, left + line.pulse].sort((a, b) => Math.abs(a - note.start) - Math.abs(b - note.start))
  for (const start of candidates) {
    if (start < line.start || start >= limit) continue
    const end = Math.min(start + length(note), limit)
    if (end - start < Math.min(length(note), line.unit / 2)) continue
    const moved = { ...note, start, end }
    if (!previous || previous.end <= start) return { kind: 'move', before: [note], after: [moved] }
    // Moving a shared edge is safe only inside this line. Never consume a rest.
    if (previous.start >= line.start && previous.end === note.start && start - previous.start >= line.unit / 2) {
      return { kind: 'move', before: [previous, note], after: [{ ...previous, end: start }, moved] }
    }
  }
}
