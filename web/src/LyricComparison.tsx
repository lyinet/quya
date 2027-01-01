import { useContext, useMemo, useState } from 'react'
import { Locale } from './locale'
import { isLyricPair, lyricDiff } from './lyricDiff'
import type { LyricPair } from './lyricDiff'
import type { VersionNode } from './versions'
import { Load } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'

const languages = ['en', 'zh', 'zh-Hant'] as const
type DiffLanguage = typeof languages[number]
const labels = {
  en: {
    name: 'English', title: 'Lyric diff', language: 'Lyric diff language', lyrics: 'Lyrics', change: 'Change',
    scope: 'Read-only · Saved lyrics only',
    loading: 'Loading saved lyrics…', failed: 'Could not load saved lyrics.', retry: 'Retry lyric diff',
    added: 'Added', removed: 'Removed', unchanged: 'Unchanged', same: 'No differences.',
    empty: 'No saved lyrics.', bothEmpty: 'Neither version has saved lyrics.',
  },
  zh: {
    name: '简体中文', title: '歌词对比', language: '歌词对比语言', lyrics: '歌词', change: '变化',
    scope: '只读 · 仅对比已保存的歌词',
    loading: '正在读取已保存的歌词…', failed: '无法读取已保存的歌词。', retry: '重试歌词对比',
    added: '新增', removed: '删除', unchanged: '未变', same: '无差异。',
    empty: '没有已保存的歌词。', bothEmpty: '两个版本都没有已保存的歌词。',
  },
  'zh-Hant': {
    name: '繁體中文', title: '歌詞對比', language: '歌詞對比語言', lyrics: '歌詞', change: '變化',
    scope: '唯讀 · 僅對比已儲存的歌詞',
    loading: '正在讀取已儲存的歌詞…', failed: '無法讀取已儲存的歌詞。', retry: '重試歌詞對比',
    added: '新增', removed: '刪除', unchanged: '未變', same: '無差異。',
    empty: '沒有已儲存的歌詞。', bothEmpty: '兩個版本都沒有已儲存的歌詞。',
  },
}
const marks = { added: '+', removed: '−', unchanged: '=' }

export function LyricLines({ pair, lang }: { pair: LyricPair, lang: DiffLanguage }) {
  const copy = labels[lang]
  const rows = useMemo(() => lyricDiff(pair), [pair])
  if (!rows.length) return <p role="status">{copy.same} {copy.bothEmpty}</p>
  const counts = { added: 0, removed: 0, unchanged: 0 }
  for (const row of rows) counts[row.kind]++
  return <>
    <div className="lyric-summary" role="status">
      {!counts.added && !counts.removed && <b>{copy.same}</b>}
      {!counts.unchanged && !counts.removed && <b>A · {copy.empty}</b>}
      {!counts.unchanged && !counts.added && <b>B · {copy.empty}</b>}
      {(['added', 'removed', 'unchanged'] as const).map(kind =>
        <span key={kind}>{marks[kind]} {copy[kind]} {counts[kind]}</span>)}
    </div>
    <div className="lyric-lines" tabIndex={0} role="region" aria-label={copy.lyrics}>
      <table aria-label={copy.title}>
        <thead><tr>
          <th scope="col">A</th><th scope="col">B</th>
          <th scope="col">{copy.change}</th><th scope="col">{copy.lyrics}</th>
        </tr></thead>
        <tbody>{rows.map(row => (
          <tr key={`${row.a}:${row.b}`} className={row.kind}>
            <td>{row.a}</td><td>{row.b}</td>
            <th scope="row" aria-label={copy[row.kind]} title={copy[row.kind]}>{marks[row.kind]}</th>
            <td dir="auto">{row.text}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  </>
}

export function LyricComparison({ api, a, b, readKey }: {
  api: RequestApi, a: VersionNode, b: VersionNode, readKey: string
}) {
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<DiffLanguage>()
  const lang = selected ?? locale
  const copy = labels[lang]
  return <section className="lyric-diff" aria-label={copy.title} lang={lang}>
    <div className="version-toolbar">
      <div>
        <h3>{copy.title} · A · V{a.version_number} → B · V{b.version_number}</h3>
        <p>{copy.scope}</p>
      </div>
      <div className="version-filters" role="group" aria-label={copy.language}>
        {languages.map(value => <button key={value} type="button" lang={value} aria-pressed={value === lang}
          onClick={() => setSelected(value === locale ? undefined : value)}>{labels[value].name}</button>)}
      </div>
    </div>
    {/* Keep the panel language when the pair changes, but discard the previous read. */}
    <Load<LyricPair> key={readKey} api={api} url={`/api/versions/${a.id}/lyrics-diff/${b.id}`}
      loading={copy.loading} errorCopy={copy} validate={isLyricPair}>
      {pair => <LyricLines pair={pair} lang={lang} />}
    </Load>
  </section>
}
