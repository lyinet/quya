import { useState } from 'react'
import { chordLimit, moveSection, transposeSections, validChords } from './drafts'
import type { Section } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import './chords.css'

const common = ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'Bb', 'Am', 'Bm', 'Cm', 'Dm', 'Em', 'Fm', 'Gm', 'F#m', 'D7', 'E7', 'G7', 'Cmaj7', 'Am7']
const copy = {
  en: {
    title: 'Chord progression', common: 'Add a common chord', custom: 'Custom chord', add: 'Add chord',
    invalid: 'Enter one chord, such as F#m7, Bb or C/E.', full: 'Chord limit reached.',
    earlier: 'Move chord earlier', later: 'Move chord later', remove: 'Remove chord',
    all: 'Transpose all sections', up: 'Up one semitone', down: 'Down one semitone',
    help: 'Enter one chord at a time. Use the arrows to reorder chords, then save the draft to keep your changes.',
  },
  zh: {
    title: '和弦进行', common: '添加常用和弦', custom: '自定义和弦', add: '添加和弦',
    invalid: '请输入一个和弦，例如 F#m7、Bb 或 C/E。', full: '已达和弦数量上限。',
    earlier: '前移和弦', later: '后移和弦', remove: '删除和弦',
    all: '全部段落移调', up: '升半音', down: '降半音',
    help: '每次输入一个和弦，用箭头调整顺序，再保存草稿以保留修改。',
  },
  'zh-Hant': {
    title: '和弦進行', common: '加入常用和弦', custom: '自訂和弦', add: '加入和弦',
    invalid: '請輸入一個和弦，例如 F#m7、Bb 或 C/E。', full: '已達和弦數量上限。',
    earlier: '前移和弦', later: '後移和弦', remove: '刪除和弦',
    all: '全部段落移調', up: '升半音', down: '降半音',
    help: '每次輸入一個和弦，用箭頭調整順序，再儲存草稿以保留修改。',
  },
}

export function Transpose({ sections, update, lang }: {
  sections: Section[], update: (sections: Section[]) => void, lang: GenerationHistoryLanguage
}) {
  const c = copy[lang]
  const disabled = !sections.some(s => s.chords?.length) || sections.some(s => !validChords(s.chords ?? []))
  return <div className="chord-transpose" role="group" aria-label={c.all}>
    <strong>{c.all}</strong>
    <button type="button" disabled={disabled} onClick={() => update(transposeSections(sections, -1))}>− {c.down}</button>
    <button type="button" disabled={disabled} onClick={() => update(transposeSections(sections, 1))}>＋ {c.up}</button>
    <p className="structure-note">{c.help}</p>
  </div>
}

export function ChordEditor({ index, chords = [], change, lang }: {
  index: number, chords?: string[], change: (chords: string[]) => void, lang: GenerationHistoryLanguage
}) {
  const [input, setInput] = useState('')
  const c = copy[lang]
  const value = input.trim()
  const full = chords.length >= chordLimit
  const valid = validChords([value])
  const label = (name: string) => name + ' ' + (index + 1)
  function append(symbol: string) {
    if (!full && validChords([symbol])) change([...chords, symbol])
  }
  function addCustom() {
    if (!valid || full) return
    append(value)
    setInput('')
  }
  return <div className="chord-editor" role="group" aria-label={label(c.title)}>
    <div className="chord-heading"><strong>{c.title}</strong> {chords.length} / {chordLimit}</div>
    {chords.length > 0 && <ol className="chord-sequence" aria-live="polite">
      {chords.map((chord, i) => {
        const name = (action: string) => label(action) + '.' + (i + 1) + ' · ' + chord
        return <li key={i}>
          <b>{chord}</b>
          <button type="button" aria-label={name(c.earlier)} disabled={!i}
            onClick={() => change(moveSection(chords, i, -1))}>←</button>
          <button type="button" aria-label={name(c.later)} disabled={i === chords.length - 1}
            onClick={() => change(moveSection(chords, i, 1))}>→</button>
          <button type="button" aria-label={name(c.remove)}
            onClick={() => change(chords.filter((_, j) => i !== j))}>×</button>
        </li>
      })}
    </ol>}
    <div className="chord-entry">
      <select aria-label={label(c.common)} disabled={full} value="" onChange={e => append(e.target.value)}>
        <option value="">{c.common}</option>
        {common.map(chord => <option key={chord} value={chord}>{chord}</option>)}
      </select>
      <input type="text" value={input} disabled={full} aria-label={label(c.custom)} aria-invalid={!!value && !valid}
        placeholder={c.custom + ' · F#m7'} autoComplete="off" spellCheck={false}
        onChange={e => setInput(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            addCustom()
          }
        }} />
      <button type="button" aria-label={label(c.add)} disabled={full || !valid} onClick={addCustom}>{c.add}</button>
    </div>
    {full ? <p role="status">{c.full}</p> : value && !valid && <p className="form-error" role="alert">{c.invalid}</p>}
  </div>
}
