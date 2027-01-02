import { useState } from 'react'
import { isHistoryTimestamp } from './generations'
import { LyricLines } from './LyricComparison'
import { parameterDiff } from './parameterDiff'
import { sides, versionCopy } from './versions'
import type { Side, VersionLanguage, VersionNode } from './versions'
import { Load } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'

type Snapshot = Pick<VersionNode, 'id' | 'version_number' | 'created_at'> & {
  song_id: string, cost_credits: number, model: string | null, lyrics: string[], params: Record<string, unknown>
}
type Pair = { a: Snapshot, b: Snapshot }

function isSnapshot(value: unknown): value is Snapshot {
  const row = value as Partial<Snapshot> | null
  return !!row && typeof row.id === 'string' && typeof row.song_id === 'string' &&
    Number.isSafeInteger(row.version_number) && (row.version_number ?? 0) > 0 && isHistoryTimestamp(row.created_at) &&
    Number.isSafeInteger(row.cost_credits) && (row.cost_credits ?? -1) >= 0 &&
    (row.model === null || typeof row.model === 'string') &&
    Array.isArray(row.lyrics) && row.lyrics.every(text => typeof text === 'string') &&
    !!row.params && typeof row.params === 'object' && !Array.isArray(row.params)
}

function isPair(value: unknown): value is Pair {
  return !!value && typeof value === 'object' && 'a' in value && 'b' in value &&
    isSnapshot(value.a) && isSnapshot(value.b)
}

function DifferenceTables({ pair: { a, b }, lang }: { pair: Pair, lang: VersionLanguage }) {
  const copy = versionCopy[lang]
  const names: [string, string] = [`A · V${a.version_number}`, `B · V${b.version_number}`]
  const fields = parameterDiff(a.params, b.params)
  const changed = fields.filter(field => field.changed).length
  const heading = (title: string) => <thead><tr>
    <th scope="col">{title}</th>{names.map(name => <th key={name} scope="col">{name}</th>)}
  </tr></thead>
  return <>
    <table className="version-comparison" aria-label={copy.compareVersions}>
      {heading(copy.compareVersions)}
      <tbody>
        <tr className={a.created_at === b.created_at ? undefined : 'different'}>
          <th scope="row">{copy.created}</th>
          {[a, b].map(row => <td key={row.id}><time dateTime={row.created_at} title={row.created_at}>
            {new Date(row.created_at).toLocaleString(lang)}
          </time></td>)}
        </tr>
        <tr className={a.cost_credits === b.cost_credits ? undefined : 'different'}>
          <th scope="row">{copy.spent}</th><td>{a.cost_credits}</td><td>{b.cost_credits}</td>
        </tr>
        <tr className={a.model === b.model ? undefined : 'different'}>
          <th scope="row">{copy.model}</th><td>{a.model ?? copy.missing}</td><td>{b.model ?? copy.missing}</td>
        </tr>
      </tbody>
    </table>
    <h4>{copy.lyrics}</h4>
    <LyricLines pair={{ a: a.lyrics, b: b.lyrics }} columns={names} lang={lang} />
    <h4>{copy.parameters}</h4>
    <p role="status">{!fields.length ? copy.noParameters : !changed ? copy.sameParameters
      : copy.changedParameters.replace('{count}', String(changed))}</p>
    {fields.length > 0 && <table className="version-comparison" aria-label={copy.parameters}>
      {heading(copy.parameters)}
      <tbody>{fields.map(field => (
        <tr key={field.name} className={field.changed ? 'different' : undefined}>
          <th scope="row">{field.name}<span>{field.changed ? copy.different : copy.same}</span></th>
          <td>{field.a ?? <em>{copy.missing}</em>}</td>
          <td>{field.b ?? <em>{copy.missing}</em>}</td>
        </tr>
      ))}</tbody>
    </table>}
  </>
}

export function VersionDiff({ api, songId, lang, nodes, a, b, readKey, toggle }: {
  api: RequestApi, songId: string, lang: VersionLanguage, nodes: VersionNode[],
  a?: VersionNode, b?: VersionNode, readKey: string, toggle: (side: Side, id: string) => void,
}) {
  const copy = versionCopy[lang]
  const [duplicate, setDuplicate] = useState<Side>()
  const selected = { A: a, B: b }
  return <section className="version-diff" lang={lang} aria-label={copy.compareVersions}>
    <h3>{copy.compareVersions}</h3>
    {nodes.length < 2 ? <p role="status">{nodes.length ? copy.needTwo : copy.compareEmpty}</p> : <>
      <div className="version-pickers">
        {sides.map(side => {
          const current = selected[side]?.id
          return <label key={side}>{copy.selectVersion} {side}
            <select aria-label={`${copy.selectVersion} ${side}`} value={duplicate === side ? '' : current ?? ''}
              onChange={event => {
                const id = event.target.value
                if (id && id === selected[side === 'A' ? 'B' : 'A']?.id) return setDuplicate(side)
                setDuplicate(undefined)
                const target = id || current
                if (id !== current && target) toggle(side, target)
              }}>
              <option value="">{copy.selectVersion}</option>
              {nodes.map(node => <option key={node.id} value={node.id}>V{node.version_number}</option>)}
            </select>
          </label>
        })}
      </div>
      {duplicate || (a && a.id === b?.id) ? <p role="alert">{copy.sameVersion}</p>
        : !a || !b ? <p role="status">{copy.hint}</p>
        : <Load<Pair> key={readKey} api={api} validate={isPair} loading={copy.compareLoading}
          url={`/api/versions/${a.id}/compare/${b.id}`}
          errorCopy={{ failed: copy.compareFailed, retry: copy.compareRetry,
            byStatus: { 400: copy.sameVersion, 404: copy.compareMissing, 409: copy.differentSongs } }}>
          {pair => {
            if (pair.a.song_id !== songId || pair.b.song_id !== songId) return <p role="alert">{copy.differentSongs}</p>
            if (pair.a.id !== a.id || pair.b.id !== b.id ||
              pair.a.version_number !== a.version_number || pair.b.version_number !== b.version_number) {
              return <p role="alert">{copy.compareMissing}</p>
            }
            return <DifferenceTables pair={pair} lang={lang} />
          }}
        </Load>}
    </>}
  </section>
}
