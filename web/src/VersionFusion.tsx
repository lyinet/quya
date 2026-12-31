import { useContext, useState } from 'react'
import { DirectionDetails } from './DirectionDetails'
import { fieldOptions, fusionCopy, geneFields, initialFusion, previewFusion } from './fusion'
import { Locale } from './locale'
import type { Direction } from './producers'
import type { ReuseChoice, VersionReuse } from './reuse'

interface Props {
  first: VersionReuse
  second: VersionReuse
  base: Direction
  choose: (choice: ReuseChoice) => void
}

function FusionEditor({ base, first, second, choose }: Props) {
  const lang = useContext(Locale)
  const copy = fusionCopy[lang]
  const [fields, setFields] = useState(() => initialFusion(first, second))
  const preview = previewFusion(base, first, second, fields)
  if ('issue' in preview && preview.issue === 'sources') return <p role="alert">{copy.sources}</p>
  const labels = {
    first: `V${first.source.version_number}`, second: `V${second.source.version_number}`,
    merge: copy.merge, base: copy.base,
  }
  return <>
    <p>{copy.hint}</p>
    {geneFields.map(key => (
      <fieldset className="fusion-field" key={key}>
        <legend>{copy[key]}</legend>
        <div>
          {fieldOptions(first, second, key).map(pick => {
            const value = { first: first.genes, second: second.genes, base, merge: null }[pick]?.[key]
            const selected = fields[key] === pick
            return <button type="button" key={pick} aria-pressed={selected}
              onClick={() => setFields({ ...fields, [key]: pick })}>
              {selected && <span aria-hidden="true">✓ </span>}{labels[pick]}
              {value && <span className="fusion-value">
                {Array.isArray(value) ? value.join(lang === 'en' ? ', ' : '、') : value}
              </span>}
            </button>
          })}
        </div>
      </fieldset>
    ))}
    <div className="fusion-preview" aria-live="polite">
      <h3>{copy.preview} · {base.title}</h3>
      {'issue' in preview
        ? <p role="alert" className="form-error">
          {'field' in preview && `${copy[preview.field]} · `}{copy[preview.issue]}
        </p>
        : <DirectionDetails item={preview.direction} />}
    </div>
    <button type="button" className="primary-button" disabled={'issue' in preview}
      onClick={() => 'choice' in preview && choose(preview.choice)}>{copy.create}</button>
  </>
}

export function VersionFusion({ disabled, ...props }: Props & { disabled: boolean }) {
  const copy = fusionCopy[useContext(Locale)]
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="fusion-toggle" aria-expanded={open} disabled={disabled}
      onClick={() => setOpen(!open)}>{open ? copy.close : copy.open}</button>
    {open && <fieldset className="version-reuse" disabled={disabled} aria-label={copy.open}>
      <FusionEditor {...props} />
    </fieldset>}
  </>
}
