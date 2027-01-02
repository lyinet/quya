import { useContext, useRef, useState } from 'react'
import {
  duplicateSection, kinds, moveSection, nextSection, planStructure, sectionLimit, structureTemplates, validSections,
} from './drafts'
import type { Section, StructureTemplate } from './drafts'
import { generationHistoryCopy, generationHistoryLanguages, generationLanguage } from './generations'
import type { GenerationHistoryLanguage } from './generations'
import { Locale } from './locale'
import { LyricAnalysisPanel } from './LyricAnalysisPanel'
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
  lockedSection?: Section
  revision?: number
  analysisLanguage?: GenerationHistoryLanguage
  editNumber: number
  dirty: boolean
  busy: boolean
  canSave: boolean
  error: string
}

export function LyricStructureEditor({
  sections, update, api, lockedSection, revision, analysisLanguage, editNumber, dirty, busy, canSave, error,
}: EditorProps) {
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<GenerationHistoryLanguage>()
  const lang = selected ?? locale
  const copy = structureCopy[lang]
  const paper = useRef<HTMLElement>(null)
  const [keys, setKeys] = useState(() => sections.map((_, i) => i))
  const full = sections.length >= sectionLimit
  const invalid = sections.map(s => !validSections([s]))

  // Keep each textarea and its controls with the section on structural edits.
  // Typing changes an object in place in the order, so patch keeps the keys.
  function arrange(next: Section[]) {
    if (next === sections) return
    const existing = new Map(sections.map((section, i) => [section, keys[i]]))
    let nextKey = Math.max(...keys) + 1
    setKeys(next.map(section => existing.get(section) ?? nextKey++))
    update(next)
  }

  function patch(index: number, change: Partial<Section>) {
    if (sections[index] === lockedSection) return
    update(sections.map((section, i) => i === index ? { ...section, ...change } : section))
  }

  function jump(section: number, line?: number) {
    const field = paper.current?.querySelectorAll('textarea')[section - 1]
    if (!field) return
    field.focus()
    if (line !== undefined) {
      // The DOM normalizes CRLF. Use the textarea's own UTF-16 offsets.
      const lines = field.value.split('\n')
      const start = lines.slice(0, line - 1).reduce((n, text) => n + text.length + 1, 0)
      field.setSelectionRange(start, start + lines[line - 1].length)
    }
  }

  return <section className="draft-paper" lang={lang} ref={paper} aria-label={copy.title}>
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
    {full && <p className="structure-note" role="status">{copy.full}</p>}
    {sections.map((section, i) => {
      const { kind, text } = section
      const locked = section === lockedSection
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
        <textarea required={!locked} readOnly={locked} rows={4} value={text} onChange={e => patch(i, { text: e.target.value })}
          placeholder={copy.placeholder} aria-label={copy.title + ' ' + (i + 1)} />
        <p className={text && invalid[i] ? 'form-error' : ''}>{[...text].length} / 4000</p>
      </div>
    })}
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
    {error && <p role="alert" className="form-error">{error}</p>}
  </section>
}
