import { meters, type AlignmentSettings } from './alignment'
import { chordTones, sameHarmony, transposeChord, validChords, type Section } from './drafts'
import { ticksPerBeat, type MelodyNote } from './melody'

type Slot = { section: number, index: number, chord: string }
type Hit = MelodyNote & {
  number: number
  dissonant: boolean
  rhythm: 'offGrid' | 'held' | null
}
type FitBar = {
  slot?: Slot
  hits: Hit[]
  replacement?: string
  clashTicks: number
}

const triads = Array.from({ length: 12 }, (_, n) => transposeChord('C', n))
  .flatMap(root => [root, root + 'm']).map(chord => ({ chord, tones: chordTones(chord) }))
const shifts = [-1, 1, -2, 2, -3, 3, -4, 4, -5, 5, 6]

function cost(hits: Hit[], tones: Set<number>, shift = 0) {
  return hits.reduce((sum, n) => sum + (tones.has((n.pitch + 12 - shift) % 12) ? 0 : n.end - n.start), 0)
}

// Chords have no timestamps. Each entry occupies one bar in section order,
// independent of the number of lines or syllables in the lyrics.
export function chordFit(sections: Section[], notes: MelodyNote[], meter: AlignmentSettings['meter']) {
  if (sections.some(s => !validChords(s.chords ?? []))) return null
  const slots = sections.flatMap((s, section) => (s.chords ?? []).map((chord, index) => ({ section, index, chord })))
  const unit = meter === '6/8' ? ticksPerBeat / 2 : ticksPerBeat
  const length = meters[meter] * unit
  const count = Math.max(slots.length, Math.ceil((notes.at(-1)?.end ?? 0) / length))
  const bars: FitBar[] = []
  const totals = shifts.map(() => 0)
  let clashTicks = 0
  let rhythm = 0
  let first = 0
  for (let i = 0; i < count; i++) {
    const slot = slots[i]
    const tones = slot && chordTones(slot.chord)
    const start = i * length
    const end = start + length
    const hits: Hit[] = []
    while (first < notes.length && notes[first].end <= start) first++
    for (let j = first; j < notes.length && notes[j].start < end; j++) {
      const note = notes[j]
      const dissonant = !!tones && !tones.has(note.pitch % 12)
      // Only the attack can be off-grid. Recheck a held note under the new chord.
      const issue = note.start < start
        ? dissonant && !sameHarmony(slot.chord, slots[i - 1].chord) ? 'held' : null
        : note.start % unit ? 'offGrid' : null
      if (issue) rhythm++
      hits.push({
        number: j + 1, pitch: note.pitch, start: Math.max(start, note.start), end: Math.min(end, note.end),
        dissonant, rhythm: issue,
      })
    }
    const bar: FitBar = { slot, hits, clashTicks: 0 }
    bars.push(bar)
    if (!tones || !hits.length) continue
    bar.clashTicks = cost(hits, tones)
    clashTicks += bar.clashTicks
    shifts.forEach((step, j) => { totals[j] += cost(hits, tones, step) })
    if (!bar.clashTicks) continue
    let best = bar.clashTicks
    for (const candidate of triads) {
      const ticks = cost(hits, candidate.tones)
      if (ticks < best) {
        best = ticks
        bar.replacement = candidate.chord
      }
    }
  }
  const minimum = Math.min(...totals)
  const shift = minimum < clashTicks ? shifts[totals.indexOf(minimum)] : null
  return { bars, clashTicks, rhythm, shift, minimum, unit }
}

// Match the actual chord lists edited by a suggestion. A later manual chord
// edit must never be overwritten. Text edits and section moves are safe.
export function inverseChords(before: Section[], after: Section[]) {
  const changes = new Map<string[], string[]>()
  after.forEach((s, i) => {
    if (s.chords && s.chords !== before[i].chords) changes.set(s.chords, before[i].chords!)
  })
  return (current: Section[]) => {
    const matched = current.filter(s => s.chords && changes.has(s.chords))
    if (!changes.size || matched.length !== changes.size) return null
    return current.map(s => {
      const chords = s.chords && changes.get(s.chords)
      return chords ? { ...s, chords } : s
    })
  }
}
