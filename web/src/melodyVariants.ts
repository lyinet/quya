import { barGrid, type AlignmentSettings } from './alignment'
import { noteLimit, sameMelody, ticksPerBeat, trackEnd, validMelody, type MelodyNote } from './melody'

export const variationKinds = ['rhythm', 'mirror', 'ornament', 'simplify'] as const
export type VariationKind = typeof variationKinds[number]
export const maxSeed = 0xffffffff

export function parseSeed(value: string) {
  return /^[0-9]{1,10}$/.test(value) && Number(value) <= maxSeed ? Number(value) : null
}

// One local 32-bit sequence per request. Mixing before scaling keeps adjacent
// seeds useful even for a transformation that only needs a single draw.
function seededIndex(seed: number) {
  let state = seed
  return (length: number) => {
    state = (state + 0x9e3779b9) >>> 0
    let x = Math.imul(state ^ (state >>> 16), 0x21f0aaad)
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
    return Math.floor(((x ^ (x >>> 15)) >>> 0) / 0x100000000 * length)
  }
}

type Draw = ReturnType<typeof seededIndex>
const steps = [-2, -1, 1, 2]

function rhythm(notes: MelodyNote[], draw: Draw, meter: AlignmentSettings['meter']) {
  const result = notes.map(n => ({ ...n }))
  let shifted = false
  for (let i = 1; i < result.length; i++) {
    const a = result[i - 1]
    const b = result[i]
    // Slide the onset and preceding release together, preserving the rest.
    const options = steps.filter(d => a.start < a.end + d && b.start + d < b.end)
    if (!options.length) continue
    const delta = options[draw(options.length)]
    a.end += delta
    b.start += delta
    shifted = true
  }
  if (shifted) return result

  // Sliding a whole note must not introduce a new bar. The end is exclusive:
  // an end exactly on the bar line belongs to the preceding bar.
  const { length } = barGrid(meter, ticksPerBeat)
  const moves = notes.flatMap((n, i) => {
    const start = Math.max(notes[i - 1]?.end ?? 0, Math.floor(n.start / length) * length)
    const end = Math.min(notes[i + 1]?.start ?? trackEnd, Math.ceil(n.end / length) * length)
    return steps.filter(delta => n.start + delta >= start && n.end + delta <= end)
      .map(delta => ({ i, delta }))
  })
  if (!moves.length) return null
  const { i, delta } = moves[draw(moves.length)]
  result[i].start += delta
  result[i].end += delta
  return result
}

function mirror(notes: MelodyNote[], draw: Draw) {
  const pitches = notes.map(n => n.pitch)
  const low = Math.min(...pitches)
  const high = Math.max(...pitches)
  // Reflect around a seeded axis near the middle of the pitch range. Keep
  // every interval exact, even at MIDI 0 and 127, by moving the axis as a unit.
  const offsets = [-3, -2, -1, 0, 1, 2, 3].filter(d =>
    low + d >= 0 && high + d <= 127 && (low !== high || d !== 0))
  const twiceAxis = low + high + offsets[draw(offsets.length)]
  return notes.map(n => ({ ...n, pitch: twiceAxis - n.pitch }))
}

function choose(indices: number[], draw: Draw, limit = indices.length) {
  const count = Math.min(limit, Math.ceil(indices.length / 3))
  for (let i = 0; i < count; i++) {
    const j = i + draw(indices.length - i)
    const value = indices[i]
    indices[i] = indices[j]
    indices[j] = value
  }
  return new Set(indices.slice(0, count))
}

function ornament(notes: MelodyNote[], draw: Draw) {
  const eligible = notes.flatMap((n, i) => n.end - n.start >= 3 ? [i] : [])
  const selected = choose(eligible, draw, noteLimit - notes.length)
  if (!selected.size) return null
  return notes.flatMap((n, i) => {
    if (!selected.has(i)) return [n]
    const options = steps.map(d => n.pitch + d).filter(pitch => pitch >= 0 && pitch <= 127)
    const split = n.start + 1
    return [{ pitch: options[draw(options.length)], start: n.start, end: split }, { ...n, start: split }]
  })
}

function simplify(notes: MelodyNote[], draw: Draw) {
  const eligible = notes.flatMap((n, i) => {
    const next = notes[i + 1]
    if (n.end - n.start !== 1 || next?.start !== n.end || next.end - next.start < 2) return []
    const distance = Math.abs(next.pitch - n.pitch)
    return distance === 1 || distance === 2 ? [i] : []
  })
  const selected = choose(eligible, draw)
  if (!selected.size) return null
  return notes.flatMap((n, i) => {
    if (selected.has(i)) return []
    return [selected.has(i - 1) ? { ...n, start: n.start - 1 } : n]
  })
}

const transforms = { rhythm, mirror, ornament, simplify }

export function melodyVariant(notes: MelodyNote[], kind: VariationKind, seed: number,
  meter: AlignmentSettings['meter'] = '4/4') {
  if (!validMelody(notes) || !notes.length || !Number.isInteger(seed) || seed < 0 || seed > maxSeed ||
      !Object.hasOwn(transforms, kind)) return null
  const result = transforms[kind](notes, seededIndex(seed), meter)
  return validMelody(result) && !sameMelody(notes, result) ? result : null
}
