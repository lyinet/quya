import { useState } from 'react'
import { densities, energyLevels, kinds, sameArrangement, type EnergyPlan, type Section } from './drafts'
import { EnergyCurve } from './EnergyCurve'
import type { GenerationHistoryLanguage } from './generations'
import { applyEnergy, energyCurve, undoEnergy, type EnergyUndo } from './sectionEnergy'
import { describeEnergy, sectionEnergyCopy } from './sectionEnergyCopy'
import './sectionEnergy.css'

type Props = {
  lang: GenerationHistoryLanguage
  sections: Section[]
  sectionKeys: number[]
  busy: boolean
  update: (next: Section[]) => void
}

export function SectionEnergyPanel({ lang, sections, sectionKeys, busy, update }: Props) {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<EnergyUndo[]>([])
  const c = sectionEnergyCopy[lang]
  const toggle = <button type="button" className="secondary-button" aria-expanded={open}
    onClick={() => setOpen(!open)}>{c.title}</button>
  const curve = open ? energyCurve(sections) : []
  const pending = curve.filter((point, i) => !sameArrangement(point, sections[i].arrangement)).length
  const undo = open && undoEnergy(sections, sectionKeys, history)

  function edit(i: number, change: Partial<EnergyPlan>) {
    const { level, density } = curve[i]
    const plan = { level, density, ...change }
    if (busy || (plan.level === level && plan.density === density)) return
    update(sections.map((s, j) => j === i ? { ...s, energy_plan: plan } : s))
  }

  return <div className="energy-panel">
    {toggle}
    {open && <>
      <EnergyCurve curve={curve} lang={lang} />
      <div className="energy-rows">
        {sections.map((section, i) => {
          const { level, density, cue } = curve[i]
          const name = kinds[section.kind][lang === 'en' ? 0 : lang === 'zh' ? 1 : 2]
          return <div className="energy-row" key={sectionKeys[i]}>
            <div className="energy-controls">
              <strong>{i + 1} · {name}</strong>
              <label>{c.level}
                <select aria-label={c.level + ' ' + (i + 1)} value={level} disabled={busy}
                  onChange={e => edit(i, { level: Number(e.target.value) as EnergyPlan['level'] })}>
                  {energyLevels.map(n => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label>{c.density}
                <select aria-label={c.density + ' ' + (i + 1)} value={density} disabled={busy}
                  onChange={e => edit(i, { density: e.target.value as EnergyPlan['density'] })}>
                  {densities.map(value => <option key={value} value={value}>{c[value]}</option>)}
                </select>
              </label>
            </div>
            <p><strong>{c.suggestion}</strong> · {c[cue]} {c[`${density}Tip`]}</p>
            <p>{c.applied} · {describeEnergy(lang, section.arrangement)}</p>
          </div>
        })}
      </div>
      <p className="structure-note">{c.save} {c.scope}</p>
      <div className="energy-actions">
        <button type="button" className="secondary-button" disabled={busy || !pending} onClick={() => {
          const applied = applyEnergy(sections, sectionKeys)
          if (!applied.undo.size || busy) return
          setHistory([...history, applied.undo])
          update(applied.next)
        }}>{c.apply}</button>
        {undo && <button type="button" className="secondary-button" disabled={busy} onClick={() => {
          setHistory(undo.history)
          update(undo.next)
        }}>{c.undo}</button>}
        <span role="status">{pending ? c.pending + ' · ' + pending : c.matched}</span>
      </div>
    </>}
  </div>
}
