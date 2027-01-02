import { meters, type AlignmentSettings } from './alignment'
import { chordFit } from './chordFit'
import { chordParts, chordTones, sameHarmony, sectionLimit, transposeChord, validChords, type Section } from './drafts'
import { validMelody, type MelodyNote } from './melody'
import { maxSeed, seededIndex } from './variationSeed'

export const chordVariantKinds = ['substitute', 'borrow'] as const
export type ChordVariantKind = typeof chordVariantKinds[number]
export const majorKeys = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const
export type MajorKey = typeof majorKeys[number]
export type Meter = AlignmentSettings['meter']

export function validProgression(sections: Section[]) {
  return Array.isArray(sections) && sections.length <= sectionLimit &&
    sections.every(s => s && (s.chords === undefined || validChords(s.chords))) &&
    sections.some(s => s.chords?.length)
}

// i, bIII, iv, v, bVI and bVII in the parallel natural minor.
function borrowed(tonic: MajorKey) {
  const shift = (step: number) => transposeChord(tonic, ['B', 'F#'].includes(tonic) ? step : step - 12)
  return [tonic + 'm', shift(3), shift(5) + 'm', shift(7) + 'm', shift(8), shift(10)]
}

function substitutions(root: string) {
  return [
    transposeChord(root, -3) + 'm', transposeChord(root, 4) + 'm',
    transposeChord(root, -9), transposeChord(root, -4), transposeChord(root, 6) + '7',
    ...['', 'm', 'maj7', 'm7', '7', 'sus2', 'sus4', 'add9', 'madd9'].map(suffix => root + suffix),
  ]
}

function alternatives(chord: string, loan: string[] | null) {
  const { root, quality, bass, bassPitch } = chordParts(chord)
  const core = chordTones(root + quality)
  const original = chordTones(chord)
  const choices = []
  for (const symbol of loan ?? substitutions(root)) {
    const common = [...chordTones(symbol)].filter(tone => core.has(tone)).length
    if (!loan && common < 2) continue
    // A written slash bass is a pedal. Exclude changes that sound identical
    // once that bass is added, including enharmonic aliases.
    const candidate = bass ? symbol + '/' + bass : symbol
    if (sameHarmony(chord, candidate)) continue
    const tones = chordTones(candidate)
    if (chordParts(candidate).bassPitch === bassPitch && tones.size === original.size &&
        [...tones].every(tone => original.has(tone))) continue
    choices.push({ candidate, common })
  }
  // Favor shared notes for borrowed triads, but leave room for contrast.
  if (loan) return choices.sort((a, b) => b.common - a.common).slice(0, 3)
  return choices
}

// A fresh sequence per invocation. Each section starts its own group of
// four bars. A final partial group also gets one change.
export function chordVariant(sections: Section[], kind: ChordVariantKind, seed: number, tonic: MajorKey = 'C') {
  if (!validProgression(sections) || !chordVariantKinds.includes(kind) || !majorKeys.includes(tonic) ||
      !Number.isInteger(seed) || seed < 0 || seed > maxSeed) return null
  const draw = seededIndex(seed)
  const loan = kind === 'borrow' ? borrowed(tonic) : null
  return sections.map(section => {
    if (!section.chords?.length) return section
    const chords = section.chords.slice()
    for (let start = 0; start < chords.length; start += 4) {
      const index = start + draw(Math.min(4, chords.length - start))
      const pool = alternatives(chords[index], loan)
      chords[index] = pool[draw(pool.length)].candidate
    }
    return { ...section, chords }
  })
}

// Count only melody ticks that actually have accompaniment. An empty or
// unaccompanied track has no score, even if it has zero clashes.
export function melodyFit(sections: Section[], notes: MelodyNote[], meter: Meter) {
  if (!Object.hasOwn(meters, meter) || !validMelody(notes) || !validProgression(sections)) return null
  const report = chordFit(sections, notes, meter)
  if (!report) return null
  let ticks = 0
  for (const bar of report.bars) {
    if (bar.slot) for (const hit of bar.hits) ticks += hit.end - hit.start
  }
  // Above 1,000 ticks a one-tick difference is smaller than 0.1 percentage
  // points. Hundredths distinguish every tick up to the 4,096-tick limit.
  const scale = ticks > 1000 ? 100 : 10
  return {
    ticks, clashes: report.clashTicks, rhythm: report.rhythm,
    percent: ticks ? Math.round((ticks - report.clashTicks) * 100 * scale / ticks) / scale : null,
  }
}
