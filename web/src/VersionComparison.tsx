import { useContext } from 'react'
import { ComparisonAudio } from './AudioPreview'
import { compareGenes, fusionCopy } from './fusion'
import { Locale } from './locale'
import type { Direction } from './producers'
import type { ReuseChoice, VersionReuse } from './reuse'
import { VersionFusion } from './VersionFusion'
import { versionCopy, versionMetadata, versionSource } from './versions'
import type { VersionNode } from './versions'
import { Load } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'

type Row = { node: VersionNode, parent?: number }
interface Props {
  api: RequestApi
  a: Row
  b: Row
  base: Direction
  disabled: boolean
  choose: (choice: ReuseChoice) => void
}

function FieldValue({ value }: { value?: string | string[] }) {
  const copy = versionCopy[useContext(Locale)]
  if (value === undefined) return <span className="missing-value">{copy.missing}</span>
  return Array.isArray(value) ? <ul>{value.map(item => <li key={item}>{item}</li>)}</ul> : value
}

// The comparison and fusion editor share exactly the same two snapshots.
export function VersionComparison({ api, a, b, ...props }: Props) {
  const lang = useContext(Locale)
  const copy = versionCopy[lang]
  const fields = fusionCopy[lang]
  const names = { A: `A · V${a.node.version_number}`, B: `B · V${b.node.version_number}` }
  const values = [a, b].map(({ node, parent }) => ({
    ...versionMetadata(node, lang), source: versionSource(node, parent, lang),
  }))
  return <Load<VersionReuse> api={api} url={`/api/versions/${a.node.id}/reuse`} loading={fields.load}>
    {first => <Load<VersionReuse> api={api} url={`/api/versions/${b.node.id}/reuse`} loading={fields.load}>
      {second => <>
        <ComparisonAudio api={api} names={names} paths={{ A: first.audio_url, B: second.audio_url }} />
        <table className="version-comparison" aria-label={copy.comparison}>
          <thead><tr>
            <th scope="col">{copy.comparison}</th>
            <th scope="col">{names.A}</th>
            <th scope="col">{names.B}</th>
          </tr></thead>
          <tbody>
            {(['source', 'created', 'status', 'mode'] as const).map(key => (
              <tr key={key} className={values[0][key] !== values[1][key] ? 'different' : undefined}>
                <th scope="row">{copy[key]}</th>
                <td>{values[0][key]}</td>
                <td>{values[1][key]}</td>
              </tr>
            ))}
            {compareGenes(first.genes, second.genes).map(({ key, left, right, same }) => (
              <tr key={key} className={same ? undefined : 'different'}>
                <th scope="row">{fields[key]} <span>{same ? copy.same : copy.different}</span></th>
                <td><FieldValue value={left} /></td>
                <td><FieldValue value={right} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <VersionFusion {...props} first={first} second={second} />
      </>}
    </Load>}
  </Load>
}
