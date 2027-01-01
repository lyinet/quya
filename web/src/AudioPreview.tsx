import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { loadAudio, playSide, stopAudio } from './audio'
import { Locale, useText } from './locale'
import { generationHistoryCopy } from './generations'
import type { GenerationHistoryLanguage } from './generations'
import { sides, versionCopy } from './versions'
import type { Side } from './versions'
import type { RequestApi } from './WorkspaceApi'

// Callers key the preview by version so old URLs never follow a new selection.
export function useAudio(api: RequestApi, path?: string) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const fetchAudio = useEffectEvent((url: string, signal: AbortSignal) => loadAudio(api, url, signal))
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    fetchAudio(path, signal).then(result => {
      if (signal.aborted) return URL.revokeObjectURL(result)
      url = result
      setSrc(result)
    }).catch(() => {
      if (!signal.aborted) setFailed(true)
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, attempt])
  function retry() {
    setFailed(false)
    setSrc('')
    setAttempt(n => n + 1)
  }
  function mediaFailed() {
    setSrc('')
    setFailed(true)
  }
  return { available: !!path, src, failed, retry, mediaFailed }
}

// A native play action in the draft preview must also silence the comparison.
export function pauseOthers(origin: HTMLAudioElement | HTMLDialogElement) {
  if ('paused' in origin && origin.paused) return
  origin.closest('form')?.querySelectorAll('audio').forEach(other => {
    if (other !== origin && !other.paused) other.pause()
  })
}

export function AudioPreview({ api, path, lang }: { api: RequestApi, path: string, lang: GenerationHistoryLanguage }) {
  const copy = generationHistoryCopy[lang]
  const { src, failed, retry, mediaFailed } = useAudio(api, path)
  if (failed) return <button className="secondary-button" type="button" lang={lang} onClick={retry}>
    {copy.reloadAudio}
  </button>
  return src ? <audio lang={lang} aria-label={copy.preview} controls src={src} onError={mediaFailed}
    onPlay={event => pauseOthers(event.currentTarget)} />
    : <p lang={lang}>{copy.loadingAudio}</p>
}

export type Tracks = Record<Side, ReturnType<typeof useAudio>>

export function ComparisonPlayer({ tracks, names, onHeard }: {
  tracks: Tracks, names: Record<Side, string>, onHeard?: (side: Side) => void
}) {
  const t = useText()
  const copy = versionCopy[useContext(Locale)]
  const ref = useRef<HTMLAudioElement>(null)
  const [target, setTarget] = useState<Side | null>(null)
  const [blocked, setBlocked] = useState(false)
  useLayoutEffect(() => {
    const player = ref.current
    return () => { if (player?.src) stopAudio(player) }
  }, [])

  // A successful download can still fail to decode. Retry just that clip, in its original slot.
  function mediaFailed(player: HTMLAudioElement, side: Side) {
    if (!tracks[side].src || player.src !== tracks[side].src) return
    stopAudio(player)
    setTarget(null)
    setBlocked(false)
    tracks[side].mediaFailed()
  }

  function play(side: Side) {
    const player = ref.current
    if (!player) return
    setTarget(side)
    setBlocked(false)
    const sources = { A: tracks.A.src, B: tracks.B.src }
    playSide(player, sources, side)?.catch(error => {
      if (player.src !== sources[side] || error.name === 'AbortError') return
      if (error.name === 'NotSupportedError') mediaFailed(player, side)
      else setBlocked(true)
    })
  }

  return <div className="comparison-audio">
    {sides.map(side => {
      const { failed, retry, src } = tracks[side]
      if (!tracks[side].available) return <span key={side}>{names[side]} · {copy.noAudio}</span>
      return <button type="button" key={side} disabled={!failed && !src} aria-pressed={target === side}
        onClick={() => failed ? retry() : play(side)}>
        {failed ? t('Reload audio', '重新加载音频') : src ? copy.play : t('Loading audio…', '正在加载音频…')} {names[side]}
      </button>
    })}
    {(tracks.A.available || tracks.B.available) && <>
      <audio ref={ref} controls hidden={!target}
        aria-label={target ? `${copy.play} ${names[target]}` : onHeard ? copy.blind : copy.comparison}
        onPlay={event => { setBlocked(false); pauseOthers(event.currentTarget) }}
        onError={event => {
          if (target && event.currentTarget.error) mediaFailed(event.currentTarget, target)
        }}
        onPlaying={event => {
          const player = event.currentTarget
          if (target && !player.paused && !player.error && player.currentSrc === tracks[target].src) onHeard?.(target)
        }} />
      {blocked && <p role="alert">{copy.blocked}</p>}
      <p>{copy.free}</p>
    </>}
  </div>
}
