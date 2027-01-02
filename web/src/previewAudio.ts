import { ticksPerBeat } from './melody'

export const previewBpm = 120
export const tickSeconds = 60 / previewBpm / ticksPerBeat
export const pitchFrequency = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12)

type Schedule = (context: AudioContext, base: number, ended: () => void) => void

// Each audition owns one context. A delayed resume or onended from a stopped
// audition must never start playback or finish the next audition.
export function startPreview(schedule: Schedule, finished: (failed: boolean) => void) {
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
  function begin() {
    if (active) schedule(context, context.currentTime + 0.04, () => finish(false))
  }
  try {
    if (context.state === 'running') begin()
    else void context.resume().then(begin).catch(() => finish(true))
  } catch (error) {
    stop()
    throw error
  }
  return stop
}
