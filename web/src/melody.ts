// Draft positions are zero-based ticks. The right endpoint is exclusive.
export interface MelodyNote {
  pitch: number
  start: number
  end: number
}

export const ticksPerBeat = 4
export const trackEnd = 4096
export const noteLimit = 512

export function validMelody(notes: unknown): notes is MelodyNote[] {
  return Array.isArray(notes) && notes.length <= noteLimit && notes.every((n, i) =>
    n && Number.isInteger(n.pitch) && n.pitch >= 0 && n.pitch <= 127 &&
    Number.isInteger(n.start) && Number.isInteger(n.end) && n.start >= 0 &&
    n.end <= trackEnd && n.start < n.end && (!i || notes[i - 1].end <= n.start))
}

export function sameMelody(notes: MelodyNote[], other: unknown) {
  return validMelody(other) && notes.length === other.length &&
    notes.every(({ pitch, start, end }, i) =>
      pitch === other[i].pitch && start === other[i].start && end === other[i].end)
}

export function insertNote(notes: MelodyNote[], note: MelodyNote, replace?: number) {
  const next = notes.filter((_, i) => i !== replace)
  next.push(note)
  next.sort((a, b) => a.start - b.start)
  return validMelody(next) ? next : null
}

export type DragPart = 'move' | 'start' | 'end'

export function dragNote(note: MelodyNote, part: DragPart, ticks: number, semitones: number) {
  return {
    pitch: note.pitch + (part === 'move' ? semitones : 0),
    start: note.start + (part === 'end' ? 0 : ticks),
    end: note.end + (part === 'start' ? 0 : ticks),
  }
}

export function transposeMelody(notes: MelodyNote[], semitones: -1 | 1) {
  const next = notes.map(n => ({ ...n, pitch: n.pitch + semitones }))
  return validMelody(next) ? next : null
}

export function quantizeMelody(notes: MelodyNote[]) {
  const snap = (tick: number) => Math.round(tick / ticksPerBeat) * ticksPerBeat
  const next = notes.map(n => {
    const start = Math.min(snap(n.start), trackEnd - ticksPerBeat)
    return { ...n, start, end: Math.max(snap(n.end), start + ticksPerBeat) }
  })
  // Reject a collision instead of merging, dropping or re-pitching notes.
  return validMelody(next) ? next : null
}

export function pitchName(pitch: number) {
  const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
  return names[pitch % 12] + (Math.floor(pitch / 12) - 1)
}
