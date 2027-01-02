import { densities, sameArrangement, type EnergyPlan, type Section, type SectionArrangement } from './drafts'

const defaults: Record<Section['kind'], EnergyPlan> = {
  intro: { level: 1, density: 'sparse' },
  verse: { level: 2, density: 'sparse' },
  pre_chorus: { level: 3, density: 'medium' },
  chorus: { level: 5, density: 'dense' },
  bridge: { level: 3, density: 'medium' },
  outro: { level: 1, density: 'sparse' },
}

function cue(point: EnergyPlan, previous?: EnergyPlan): SectionArrangement['cue'] {
  if (previous) {
    const delta = point.level - previous.level
    if (delta >= 2) return 'lift'
    if (delta === 1) return 'build'
    if (delta < 0) return 'drop'
    const layers = densities.indexOf(point.density) - densities.indexOf(previous.density)
    if (layers !== 0) return layers > 0 ? 'layer' : 'thin'
  }
  return point.level <= 2 ? 'space' : point.level >= 4 ? 'drive' : 'pulse'
}

export function energyCurve(sections: Section[]): SectionArrangement[] {
  const points = sections.map(s => s.energy_plan ?? defaults[s.kind])
  return points.map((point, i) => ({ ...point, cue: cue(point, points[i - 1]) }))
}

// Store just the fields changed by Apply. Editor keys follow moves and never
// transfer to a duplicate, a template insertion or a newly created section.
export type EnergyUndo = Map<number, { before?: SectionArrangement, after: SectionArrangement }>

export function applyEnergy(sections: Section[], keys: number[]) {
  const curve = energyCurve(sections)
  const undo: EnergyUndo = new Map()
  const next = sections.map((section, i) => {
    const after = curve[i]
    if (sameArrangement(section.arrangement, after)) return section
    undo.set(keys[i], { before: section.arrangement, after })
    return { ...section, arrangement: after }
  })
  return { next, undo }
}

export function undoEnergy(sections: Section[], keys: number[], history: EnergyUndo[]) {
  for (let i = history.length - 1; i >= 0; i--) {
    const frame = history[i]
    let changed = false
    const next = sections.map((section, index) => {
      const entry = frame.get(keys[index])
      if (!entry || !sameArrangement(section.arrangement, entry.after)) return section
      changed = true
      const restored = { ...section }
      if (entry.before) restored.arrangement = entry.before
      else delete restored.arrangement
      return restored
    })
    if (changed) return { next, history: history.slice(0, i) }
  }
}
