import { ticksPerBeat, validMelody, type MelodyNote } from './melody'

export const previewBpm = 120
const tick = 60 / previewBpm / ticksPerBeat

// The two auditions share a time origin. Skip a long leading silence without
// losing a pickup or hiding a shift of the first onset.
export function playMelody(notes: MelodyNote[], origin: number, finished: (failed: boolean) => void) {
  if (!validMelody(notes) || !notes.length || !Number.isInteger(origin) || origin < 0 || origin > notes[0].start) {
    throw new RangeError('Invalid melody preview')
  }
  const context = new window.AudioContext()
  let active = true
  function stop() {
    if (!active) return
    active = false
    void context.close().catch(() => {})
  }
  function finish(failed: boolean) {
    if (!active) return
    stop()
    finished(failed)
  }

  function schedule() {
    if (!active) return
    // The track is monophonic, so one oscillator and one envelope suffice.
    const voice = context.createOscillator()
    const envelope = context.createGain()
    voice.type = 'triangle'
    voice.connect(envelope)
    envelope.connect(context.destination)
    const base = context.currentTime + 0.04
    const at = (position: number) => base + (position - origin) * tick
    envelope.gain.setValueAtTime(0, base)
    let release = base
    for (const note of notes) {
      const start = at(note.start)
      const end = at(note.end)
      voice.frequency.setValueAtTime(440 * 2 ** ((note.pitch - 69) / 12), start)
      // Anchor each attack after a gap so the ramp cannot span the rest.
      if (start > release) envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(0.1, start + 0.008)
      envelope.gain.setValueAtTime(0.1, end - 0.025)
      envelope.gain.linearRampToValueAtTime(0, end)
      release = end
    }
    voice.onended = () => finish(false)
    voice.start(base)
    voice.stop(release)
  }

  try {
    if (context.state === 'running') schedule()
    else void context.resume().then(schedule).catch(() => finish(true))
  } catch (error) {
    stop()
    throw error
  }
  return stop
}
