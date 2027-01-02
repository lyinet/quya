import type { GenerationHistoryLanguage } from './generations'
import { rhymeCopy } from './rhymeCopy'
import { rhymesFor } from './rhymeSuggestions'
import type { RhymeTarget, RhymeWord } from './rhymeSuggestions'
import './rhymePicker.css'

type Props = {
  lang: GenerationHistoryLanguage
  index: number
  target?: RhymeTarget
  autoSave: boolean
  dirty: boolean
  choose: (target: RhymeTarget, word: string) => void
  close: () => void
}

export function RhymePicker({ lang, index, target, autoSave, dirty, choose, close }: Props) {
  const copy = rhymeCopy[lang]
  const matches = target && rhymesFor(target.word, lang === 'zh-Hant')
  const remaining = target ? 4000 - [...target.section.text].length + [...target.word].length : 0
  const tooLong = (item: RhymeWord) => [...item.word].length > remaining
  function list(label: string, family: string, words: RhymeWord[]) {
    if (!target) return
    return <div className="rhyme-group" role="group" aria-label={label}>
      <strong>{label} · {family}</strong>
      <div>
        {words.map(item => <button type="button" key={item.word} disabled={tooLong(item)}
          aria-label={`${autoSave ? copy.save : copy.replace} ${item.word} · ${copy[item.part]}`}
          onClick={() => choose(target, item.word)}>
          <bdi>{item.word}</bdi><small>{copy[item.part]}</small>
        </button>)}
      </div>
    </div>
  }

  return <div className="rhyme-picker" role="region" aria-label={copy.heading}>
    <header>
      <strong>{copy.heading}</strong>
      <button type="button" className="text-button" onClick={close}>{copy.close}</button>
    </header>
    <p role="status">{target
      ? <>{copy.line} {index + 1}.{target.line} · <mark>{target.word}</mark> · {matches ? copy.estimate : copy.empty}</>
      : copy.invalid}</p>
    {matches && <>
      <p>{autoSave ? dirty ? copy.pending : copy.auto : copy.manual}</p>
      {list(copy.exact, matches.family, matches.exact)}
      {list(copy.near, matches.nearFamily, matches.near)}
      {(matches.exact.some(tooLong) || matches.near.some(tooLong)) && <p>{copy.limit}</p>}
    </>}
  </div>
}
