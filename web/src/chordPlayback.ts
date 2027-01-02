import { barGrid, meters } from './alignment'
import { validProgression, type Meter } from './chordVariants'
import { chordParts, chordTones, type Section } from './drafts'
import { ticksPerBeat } from './melody'
import { pitchFrequency, startPreview, tickSeconds } from './previewAudio'

function voicing(chord: string) {
  const { root, quality, bassPitch } = chordParts(chord)
  // Keep the pedal below the chord. A non-chord slash bass should never
  // become an extra upper voice as well.
  const upper = [...chordTones(root + quality)].map(pc => 55 + (pc + 5) % 12).sort((a, b) => a - b)
  return [36 + bassPitch, ...upper]
}

export function playProgression(sections: Section[], meter: Meter, finished: (failed: boolean) => void) {
  if (!Object.hasOwn(meters, meter) || !validProgression(sections)) {
    throw new RangeError('Invalid chord preview')
  }
  const bars = sections.flatMap(s => (s.chords ?? []).map(voicing))
  const duration = barGrid(meter, ticksPerBeat).length * tickSeconds
  const voices = Math.max(...bars.map(bar => bar.length))
  return startPreview((context, base, ended) => {
    const end = base + bars.length * duration
    // Reuse each oscillator for the entire progression. The bass sounds
    // through the last bar even when upper parts drop out.
    for (let part = 0; part < voices; part++) {
      const voice = context.createOscillator()
      const envelope = context.createGain()
      voice.type = part ? 'triangle' : 'sine'
      voice.connect(envelope)
      envelope.connect(context.destination)
      envelope.gain.setValueAtTime(0, base)
      bars.forEach((bar, i) => {
        if (part >= bar.length) return
        const at = base + i * duration
        const peak = part ? 0.18 / (bar.length - 1) : 0.095
        voice.frequency.setValueAtTime(pitchFrequency(bar[part]), at)
        envelope.gain.setValueAtTime(0, at)
        envelope.gain.linearRampToValueAtTime(peak, at + 0.014)
        envelope.gain.linearRampToValueAtTime(peak * 0.55, at + duration - 0.1)
        envelope.gain.linearRampToValueAtTime(0, at + duration - 0.015)
      })
      if (part === 0) voice.onended = ended
      voice.start(base)
      voice.stop(end)
    }
  }, finished)
}
