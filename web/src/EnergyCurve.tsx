import { densities, energyLevels, type SectionArrangement } from './drafts'
import type { GenerationHistoryLanguage } from './generations'
import { describeEnergy, sectionEnergyCopy } from './sectionEnergyCopy'

export function EnergyCurve({ curve, lang }: { curve: SectionArrangement[], lang: GenerationHistoryLanguage }) {
  const c = sectionEnergyCopy[lang]
  const x = (i: number) => (i + 0.5) * 100 / curve.length
  const y = (level: number) => 10 + (5 - level) * 20
  const labels = curve.map((point, i) => (i + 1) + ' · ' + describeEnergy(lang, point))
  const points = curve.map(({ level }, i) => x(i) + ',' + y(level)).join(' ')
  return <figure className="energy-chart">
    <figcaption><strong>{c.curve}</strong> · {c.help}</figcaption>
    <div role="img" aria-label={c.curve + ' · ' + labels.join(' / ')}>
      <div className="energy-line">
        {energyLevels.map(level => <span key={level} style={{ top: y(level) + '%' }}>{level}</span>)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.5"
            strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {curve.map(({ level }, i) => <i key={i} title={labels[i]}
          style={{ left: x(i) + '%', top: y(level) + '%' }} />)}
      </div>
      <div className="energy-bars">
        {curve.map(({ density }, i) => <div key={i} title={labels[i]}>
          <span style={{ height: (1 + densities.indexOf(density)) * 7 }} />
          <b>{i % Math.ceil(curve.length / 8) === 0 ? i + 1 : ''}</b>
        </div>)}
      </div>
    </div>
  </figure>
}
