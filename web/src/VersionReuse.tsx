import { useContext, useState } from 'react'
import { fieldSources, fusionCopy } from './fusion'
import { Locale } from './locale'
import { DirectionDetails } from './DirectionDetails'
import { chooseReuse, draftNavigationLabels, draftSourceLabels, hasMusicalFields, reuseCopy } from './reuse'
import type { DraftReuse, ReuseChoice, VersionReuse } from './reuse'
import type { VersionNode } from './versions'
import { Load } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'

type Choose = (choice: ReuseChoice) => void

function ChorusPicker({ genes, lyrics, choose }: {
  genes: VersionReuse | null, lyrics: VersionReuse, choose: Choose
}) {
  const copy = reuseCopy[useContext(Locale)]
  const [index, setIndex] = useState<number | null>(null)
  const choice = chooseReuse(genes, lyrics, index)
  return <>
    {lyrics.choruses.length ? <label>{copy.chorus}
      <select value={index ?? ''} onChange={e => setIndex(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">{copy.none}</option>
        {lyrics.choruses.map(({ section_index, text }) => (
          <option key={section_index} value={section_index}>
            {copy.section} {section_index + 1} · {Array.from(text.trim()).slice(0, 42).join('')}
          </option>
        ))}
      </select>
    </label> : <p>{copy.noChorus}</p>}
    {choice?.section && <blockquote>{choice.section.text}</blockquote>}
    <button type="button" className="primary-button" disabled={!choice}
      onClick={() => choice && choose(choice)}>{copy.create}</button>
  </>
}

function ReuseOptions({ api, version, nodes, choose }: {
  api: RequestApi, version: VersionReuse, nodes: VersionNode[], choose: Choose
}) {
  const copy = reuseCopy[useContext(Locale)]
  const [lyricsId, setLyricsId] = useState(version.source.version_id)
  const [inherit, setInherit] = useState(true)
  const genes = version.genes
  const hasGenes = hasMusicalFields(genes)
  const selected = inherit && hasGenes ? version : null
  return <>
    {hasGenes ? <div>
      <button type="button" aria-pressed={inherit} onClick={() => setInherit(!inherit)}>
        {inherit && '✓ '}{copy.inherit} · V{version.source.version_number}
      </button>
      <DirectionDetails item={genes} />
      <p>{inherit ? copy.fallback : copy.keep}</p>
    </div> : <p>{copy.noGenes}</p>}
    <label>{copy.chorusSource}
      <select value={lyricsId} onChange={e => setLyricsId(e.target.value)}>
        {nodes.map(node => <option key={node.id} value={node.id}>V{node.version_number}</option>)}
      </select>
    </label>
    {lyricsId === version.source.version_id
      ? <ChorusPicker genes={selected} lyrics={version} choose={choose} />
      : <Load<VersionReuse> key={lyricsId} api={api} url={`/api/versions/${lyricsId}/reuse`} loading={copy.load}>
        {lyrics => <ChorusPicker genes={selected} lyrics={lyrics} choose={choose} />}
      </Load>}
  </>
}

export function ReusePanel({ api, id, nodes, choose, disabled }: {
  api: RequestApi, id: string, nodes: VersionNode[], choose: Choose, disabled: boolean
}) {
  const copy = reuseCopy[useContext(Locale)]
  return (
    <fieldset className="version-reuse" disabled={disabled}>
      <Load<VersionReuse> key={id} api={api} url={`/api/versions/${id}/reuse`} loading={copy.load}>
        {version => <ReuseOptions api={api} version={version} nodes={nodes} choose={choose} />}
      </Load>
    </fieldset>
  )
}

export function DraftSources({ reuse, open }: { reuse: DraftReuse, open?: () => void }) {
  const lang = useContext(Locale)
  const copy = reuseCopy[lang]
  const labels = draftSourceLabels(reuse, lang)
  const { genes, fusion, chorus } = reuse
  return <section className="draft-target draft-sources">
    <h2>{copy.sources}</h2>
    {genes && <p title={fusion ? `${genes.version_id} + ${fusion.source.version_id}` : genes.version_id}>
      {labels.genes}
    </p>}
    {genes && fusion && <details>
      <summary>{fusionCopy[lang].origin}</summary>
      {fieldSources(genes, fusion, lang).map(({ label, source }) =>
        <p key={label}>{label} · {source}</p>)}
    </details>}
    {chorus && <p title={chorus.source.version_id}>{labels.chorus}</p>}
    {open && <button type="button" className="secondary-button" onClick={open}>
      {draftNavigationLabels(reuse, lang).open}
    </button>}
  </section>
}
