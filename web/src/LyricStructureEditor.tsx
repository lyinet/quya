import { useContext, useLayoutEffect, useRef, useState } from 'react'
import {
  duplicateSection, kinds, moveSection, nextSection, planStructure, sectionLimit, structureTemplates, validSections,
} from './drafts'
import type { Draft, Section, StructureTemplate } from './drafts'
import { SectionComments, useSectionReview } from './SectionReview'
import { reviewCopy } from './sectionReviewCopy'
import { generationHistoryCopy, generationHistoryLanguages, generationLanguage } from './generations'
import type { GenerationHistoryLanguage } from './generations'
import { Locale } from './locale'
import { ChordEditor, Transpose } from './ChordEditor'
import { PianoRoll } from './PianoRoll'
import { SectionEnergyPanel } from './SectionEnergyPanel'
import { sectionEnergyCopy } from './sectionEnergyCopy'
import { ChordFitPanel } from './ChordFitPanel'
import { ChordVariantPanel } from './ChordVariantPanel'
import type { MelodyNote } from './melody'
import { AlignmentPanel } from './AlignmentPanel'
import { AlignmentClinicPanel } from './AlignmentClinicPanel'
import type { AlignmentSettings } from './alignment'
import { LyricAnalysisPanel } from './LyricAnalysisPanel'
import { RhymePicker } from './RhymePicker'
import { rhymeCopy } from './rhymeCopy'
import { replaceRhyme, rhymeTarget } from './rhymeSuggestions'
import type { RhymeTarget } from './rhymeSuggestions'
import { structureCopy } from './lyricStructureCopy'
import type { RequestApi } from './WorkspaceApi'

type StructureProps = {
  sections: Section[]
  update: (next: Section[]) => void
}

function TemplatePicker({ sections, update, lang }: StructureProps & { lang: GenerationHistoryLanguage }) {
  const [template, setTemplate] = useState<StructureTemplate | ''>('')
  const copy = structureCopy[lang]
  const plan = template ? planStructure(sections, template) : null
  return <div className="structure-templates">
    <div>
      <label>{copy.template}
        <select aria-label={copy.template} value={template}
          onChange={e => setTemplate(e.target.value as StructureTemplate | '')}>
          <option value="">{copy.choose}</option>
          {(Object.keys(structureTemplates) as StructureTemplate[]).map(id =>
            <option key={id} value={id}>{copy[id]}</option>)}
        </select>
      </label>
      <button type="button" className="secondary-button" disabled={!plan?.sections || plan.unchanged}
        onClick={() => {
          if (!plan?.sections || plan.unchanged) return
          update(plan.sections)
          setTemplate('')
        }}>{copy.apply}</button>
    </div>
    {plan && <div className="structure-preview" role="status">
      {!plan.sections ? <p className="form-error">
        {copy.overflow.replace('{count}', String(plan.count)).replace('{limit}', String(sectionLimit))}
      </p> : plan.unchanged ? <p>{copy.unchanged}</p> : <>
        <p><strong>{copy.preview}</strong> · {plan.sections.map(s => kinds[s.kind][nameIndex[lang]]).join(' → ')}</p>
        <p>{copy.keep}</p>
        <p>{copy.extra} {plan.extra} · {copy.repeats} {plan.repeats} · {copy.empty} {plan.sections.filter(s => !s.text.trim()).length}</p>
      </>}
    </div>}
  </div>
}

const nameIndex = { en: 0, zh: 1, 'zh-Hant': 2 } as const

type EditorProps = StructureProps & {
  api: RequestApi
  saved?: Draft
  origins?: (number | null)[]
  onArrange: (positions: (number | null)[]) => void
  melody: MelodyNote[]
  editMelody: (notes: MelodyNote[]) => void
  alignment: AlignmentSettings | null
  editAlignment: (settings: AlignmentSettings | null) => void
  lockedSection?: Section
  saveReplacement?: (next: Section[]) => void
  revision?: number
  analysisLanguage?: GenerationHistoryLanguage
  editNumber: number
  dirty: boolean
  busy: boolean
  canSave: boolean
  error: string
  unconfirmed: boolean
  hasArrangement: boolean
}

export function LyricStructureEditor({
  saved, origins, onArrange,
  melody, editMelody, alignment, editAlignment, hasArrangement,
  sections, update, api, lockedSection, saveReplacement, revision, analysisLanguage, editNumber, dirty, busy, canSave, error, unconfirmed,
}: EditorProps) {
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<GenerationHistoryLanguage>()
  const lang = selected ?? locale
  const copy = structureCopy[lang]
  // Inline review composers can add textareas between lyric fields.
  const lyricFields = useRef<(HTMLTextAreaElement | null)[]>([])
  const review = useSectionReview(api, saved, busy || dirty)
  const notes = reviewCopy[lang]
  const [keys, setKeys] = useState(() => sections.map((_, i) => i))
  const nextKey = useRef(sections.length)
  // A reused chorus locks its text until first save. Its accompaniment is editable.
  const [lockedKey] = useState(() => lockedSection && keys[sections.indexOf(lockedSection)])
  const [picker, setPicker] = useState<{ index: number, edit: number, target?: RhymeTarget }>()
  const selection = useRef<{ index: number, start: number, end: number } | null>(null)
  const words = rhymeCopy[lang]
  const full = sections.length >= sectionLimit
  const invalid = sections.map(s => !validSections([s]))
  const unconfirmedMessage = hasArrangement || sections.some(s => s.energy_plan || s.arrangement)
    ? sectionEnergyCopy[lang].unconfirmed : copy.unconfirmed

  // Keep each textarea and its controls with the section on structural edits.
  // Typing changes an object in place in the order, so patch keeps the keys.
  function arrange(next: Section[]) {
    if (next === sections) return
    if (saved) {
      // Compose moves against the last save. A new object created by a
      // duplicate or template has no original thread, even with equal text.
      const source = new Map(sections.map((section, i) => [section, origins ? origins[i] : i + 1]))
      onArrange(next.map(section => source.get(section) ?? null))
    }
    const existing = new Map(sections.map((section, i) => [section, keys[i]]))
    setKeys(next.map(section => existing.get(section) ?? nextKey.current++))
    update(next)
  }

  function patch(index: number, change: Partial<Section>) {
    if (keys[index] === lockedKey) return
    update(sections.map((section, i) => i === index ? { ...section, ...change } : section))
  }

  function findRhymes(index: number) {
    const field = lyricFields.current[index]
    if (!field || busy || keys[index] === lockedKey) return
    const target = rhymeTarget(sections[index], field.selectionStart ?? 0, field.selectionEnd ?? 0)
    setPicker({ index, edit: editNumber, target })
  }

  function replace(target: RhymeTarget, word: string) {
    if (busy || !picker || picker.edit !== editNumber || keys[picker.index] === lockedKey) return
    const { index } = picker
    const next = replaceRhyme(sections, index, target, word)
    if (!next) return
    const start = target.selectionStart
    selection.current = { index, start, end: start + word.length }
    setPicker(undefined)
    update(next)
    // Submit the replaced snapshot directly. React state still holds the old text.
    saveReplacement?.(next)
  }

  useLayoutEffect(() => {
    if (busy || !selection.current) return
    const { index, start, end } = selection.current
    selection.current = null
    const field = lyricFields.current[index]
    field?.focus()
    field?.setSelectionRange?.(start, end)
  }, [busy, editNumber])

  function jump(section: number, line?: number, range?: { start: number, end: number }) {
    const field = lyricFields.current[section - 1]
    if (!field) return
    field.focus()
    if (line !== undefined) {
      // The DOM normalizes CRLF. Use the textarea's own UTF-16 offsets.
      const lines = (field.value ?? field.defaultValue).split('\n')
      const start = lines.slice(0, line - 1).reduce((n, text) => n + text.length + 1, 0)
      field.setSelectionRange(start + (range?.start ?? 0), start + (range?.end ?? lines[line - 1].length))
    }
  }

  return <section className="draft-paper" lang={lang} aria-label={copy.title}>
    <div className="draft-line structure-heading">
      <h2>{copy.title}</h2>
      <span>{sections.length} / {sectionLimit} {copy.sections}</span>
      <select aria-label={copy.language} value={lang === 'zh-Hant' ? 'zh-TW' : lang}
        onChange={e => setSelected(generationLanguage(e.target.value))}>
        {generationHistoryLanguages.map(value =>
          <option key={value} value={value}>{generationHistoryCopy[value].name}</option>)}
      </select>
    </div>
    <div className="structure-outline" role="group" aria-label={copy.outline}>
      {sections.map(({ kind }, i) => {
        const name = kinds[kind][nameIndex[lang]]
        const label = `${copy.jump} ${i + 1} · ${name}${invalid[i] ? ' · ' + copy.incomplete : ''}`
        return <button type="button" key={keys[i]} aria-label={label} title={label} onClick={() => jump(i + 1)}>
          {i + 1} · {name}{invalid[i] && ' *'}
        </button>
      })}
    </div>
    {invalid.includes(true) && <p className="structure-note">* {copy.fill}</p>}
    <TemplatePicker lang={lang} sections={sections} update={arrange} />
    <SectionEnergyPanel lang={lang} sections={sections} sectionKeys={keys} update={update} busy={busy} />
    <Transpose lang={lang} sections={sections} update={update} />
    <PianoRoll lang={lang} notes={melody} change={editMelody} meter={alignment?.meter ?? '4/4'} disabled={busy} />
    <ChordFitPanel lang={lang} sections={sections} melody={melody} meter={alignment?.meter ?? '4/4'} update={update} />
    <ChordVariantPanel lang={lang} sections={sections} melody={melody} meter={alignment?.meter ?? '4/4'}
      update={update} disabled={busy} />
    <AlignmentPanel lang={lang} sections={sections} settings={alignment} change={editAlignment} onJump={jump} />
    <AlignmentClinicPanel lang={lang} sections={sections} notes={melody} settings={alignment}
      disabled={busy} change={editMelody} jump={jump} />
    <p className="structure-note">{words.help}</p>
    {saved && dirty && <p className="structure-note">{notes.dirty} {notes.hint}</p>}
    {full && <p className="structure-note" role="status">{copy.full}</p>}
    {sections.map((section, i) => {
      const { kind, text } = section
      const locked = keys[i] === lockedKey
      const open = !locked && picker?.index === i && picker.edit === editNumber
      return <div className="draft-section" key={keys[i]}>
        <div className="draft-line">
          <b>{String(i + 1).padStart(2, '0')}</b>
          <select value={kind} disabled={locked} aria-label={copy.type + ' ' + (i + 1)}
            onChange={e => patch(i, { kind: e.target.value as Section['kind'] })}>
            {Object.entries(kinds).map(([key, names]) =>
              <option key={key} value={key}>{names[nameIndex[lang]]}</option>)}
          </select>
          <button type="button" className="structure-duplicate" aria-label={copy.duplicate + ' ' + (i + 1)}
            disabled={full} onClick={() => arrange(duplicateSection(sections, i))}>{copy.duplicateShort}</button>
          <button type="button" aria-label={copy.up + ' ' + (i + 1)} disabled={i === 0}
            onClick={() => arrange(moveSection(sections, i, -1))}>↑</button>
          <button type="button" aria-label={copy.down + ' ' + (i + 1)} disabled={i === sections.length - 1}
            onClick={() => arrange(moveSection(sections, i, 1))}>↓</button>
          <button type="button" aria-label={copy.remove + ' ' + (i + 1)} disabled={sections.length === 1 || locked}
            onClick={() => arrange(sections.filter((_, index) => index !== i))}>×</button>
        </div>
        {locked && <p>{copy.locked}</p>}
        <textarea ref={field => { lyricFields.current[i] = field }}
          required={!locked} readOnly={locked} rows={4} value={text} onChange={e => patch(i, { text: e.target.value })}
          onSelect={() => { if (open) findRhymes(i) }}
          placeholder={copy.placeholder} aria-label={copy.title + ' ' + (i + 1)} />
        <div className="rhyme-tools">
          <button type="button" className="text-button" disabled={locked || !text.trim()}
            aria-label={words.find + ' ' + (i + 1)} aria-expanded={open}
            onClick={() => findRhymes(i)}>{words.find}</button>
          <p className={text && invalid[i] ? 'form-error' : ''}>{[...text].length} / 4000</p>
        </div>
        {open && <RhymePicker lang={lang} index={i} target={picker.target} dirty={dirty}
          autoSave={!!saveReplacement} choose={replace} close={() => setPicker(undefined)} />}
        <ChordEditor lang={lang} index={i} chords={section.chords}
          change={chords => update(sections.map((s, j) => j === i ? { ...s, chords } : s))} />
        {saved && <SectionComments lang={lang} review={review} section={origins ? origins[i] ?? 0 : i + 1}
          label={`${notes.title} ${i + 1} · ${kinds[kind][nameIndex[lang]]}`} />}
      </div>
    })}
    {saved && <SectionComments lang={lang} review={review} section={null} label={notes.removed} />}
    <button type="button" className="secondary-button" disabled={full}
      onClick={() => arrange([...sections, nextSection(sections)])}>
      ＋ {copy.add}
    </button>
    <LyricAnalysisPanel api={api} sections={sections} revision={editNumber} onJump={jump}
      language={selected ?? analysisLanguage ?? locale} />
    <div className="draft-footer">
      <span role="status">{revision === undefined ? copy.first
        : `${dirty ? copy.dirty : copy.saved} · ${copy.revision} ${revision}`}</span>
      <button className="primary-button" disabled={busy || !canSave}>{busy ? copy.saving : copy.save}</button>
    </div>
    {error && <p role="alert" className="form-error">{unconfirmed ? unconfirmedMessage : error}</p>}
  </section>
}
