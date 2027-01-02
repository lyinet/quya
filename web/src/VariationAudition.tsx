import { useEffect, useRef, useState } from 'react'
import type { GenerationHistoryLanguage } from './generations'
import { melodyVariantCopy } from './melodyVariantCopy'
import { previewBpm } from './previewAudio'
import './variationTools.css'

type Track = 'current' | 'candidate'

type Labels = Record<'current' | 'candidate' | 'playCurrent' | 'playCandidate' | 'stop', string>

export function VariationAudition({ lang, labels, start }: {
  lang: GenerationHistoryLanguage
  labels: Labels
  start: (track: Track, finished: (failed: boolean) => void) => () => void
}) {
  const c = melodyVariantCopy[lang]
  const [playing, setPlaying] = useState<Track>()
  const [failed, setFailed] = useState(false)
  const stop = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => stop.current?.(), [])

  function halt() {
    stop.current?.()
    stop.current = undefined
    setPlaying(undefined)
  }
  function play(track: Track) {
    halt()
    setFailed(false)
    try {
      stop.current = start(track, error => {
        setPlaying(undefined)
        setFailed(error)
      })
      setPlaying(track)
    } catch {
      setFailed(true)
    }
  }
  return <>
    <div className="variation-tools">
      <button type="button" className="secondary-button" aria-pressed={playing === 'current'}
        onClick={() => play('current')}>{labels.playCurrent}</button>
      <button type="button" className="secondary-button" aria-pressed={playing === 'candidate'}
        onClick={() => play('candidate')}>{labels.playCandidate}</button>
      <button type="button" className="secondary-button" disabled={!playing} onClick={halt}>{labels.stop}</button>
      <span role="status">{playing && c.playing + ' · ' + labels[playing] + ' · '}{previewBpm} {c.tempo}</span>
    </div>
    {failed && <p role="alert" className="form-error">{c.audioError}</p>}
  </>
}
