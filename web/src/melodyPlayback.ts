import { validMelody, type MelodyNote } from './melody'
import { pitchFrequency, startPreview, tickSeconds } from './previewAudio'
export { previewBpm } from './previewAudio'

// The two auditions share a time origin. Skip a long leading silence without
// losing a pickup or hiding a shift of the first onset.
export function playMelody(notes: MelodyNote[], origin: number, finished: (failed: boolean) => void) {
  if (!validMelody(notes) || !notes.length || !Number.isInteger(origin) || origin < 0 || origin > notes[0].start) {
    throw new RangeError('Invalid melody preview')
  }
  return startPreview((context, base, ended) => {
    // The track is monophonic, so one oscillator and one envelope suffice.
    const voice = context.createOscillator()
    const envelope = context.createGain()
    voice.type = 'triangle'
    voice.connect(envelope)
    envelope.connect(context.destination)
    const at = (position: number) => base + (position - origin) * tickSeconds
    envelope.gain.setValueAtTime(0, base)
    let release = base
    for (const note of notes) {
      const start = at(note.start)
      const end = at(note.end)
      voice.frequency.setValueAtTime(pitchFrequency(note.pitch), start)
      // Anchor each attack after a gap so the ramp cannot span the rest.
      if (start > release) envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(0.1, start + 0.008)
      envelope.gain.setValueAtTime(0.1, end - 0.025)
      envelope.gain.linearRampToValueAtTime(0, end)
      release = end
    }
    voice.onended = ended
    voice.start(base)
    voice.stop(release)
  }, finished)
}
