import type { RequestApi } from './WorkspaceApi'
import type { Side } from './versions'

// Keep the authenticated request on the existing, local preview endpoint.
export async function loadAudio(api: RequestApi, path: string, signal: AbortSignal) {
  if (!/^\/api\/generations\/[a-z0-9_-]+\/audio$/i.test(path)) {
    throw new Error('Invalid preview path')
  }
  signal.throwIfAborted()
  const bytes = await api<Blob>(path, { signal, responseType: 'blob' })
  signal.throwIfAborted()
  return URL.createObjectURL(bytes)
}

// Use one element for both sides. Play directly in the click handler so the
// browser still sees the user gesture, even on the first switch.
export function playSide(player: HTMLAudioElement, sources: Record<Side, string>, side: Side) {
  const src = sources[side]
  if (!src) return
  player.pause()
  if (player.src !== src) player.src = src
  else player.currentTime = 0
  return player.play()
}

export function stopAudio(player: HTMLAudioElement) {
  player.pause()
  player.removeAttribute('src')
  player.load()
}
