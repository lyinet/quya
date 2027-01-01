import { useContext, useEffect, useEffectEvent, useState } from 'react'
import { Locale } from './locale'
import { searchVersions, tagLimit, validVersionTag, versionCopy } from './versions'
import type { VersionFilter, VersionNode } from './versions'
import type { RequestApi } from './WorkspaceApi'

const languages = ['en', 'zh', 'zh-Hant'] as const
type SearchLanguage = typeof languages[number]
const labels = {
  en: {
    language: 'Search and tag language', name: 'English', search: 'Search versions',
    hint: 'Version name, V number or saved lyrics', allTags: 'Match all selected tags',
    clear: 'Clear filters', empty: 'No versions match these filters.', searching: 'Searching versions…',
    invalidQuery: 'Use up to 200 characters without null characters.',
    failed: 'Could not search versions.', retry: 'Retry search', tags: 'Tags', input: 'New tag',
    add: 'Add tag', remove: 'Remove tag', duplicate: 'This tag already exists.',
    invalid: 'Use 1–32 characters without commas or control characters.', full: 'Limit of 12 tags reached.',
    saveFailed: 'Could not confirm the tag change. Retry it or reload versions before editing tags.',
    retryTags: 'Retry tag change',
  },
  zh: {
    language: '搜索与标签语言', name: '简体中文', search: '搜索版本',
    hint: '版本名、版本号或已保存的歌词', allTags: '匹配全部所选标签',
    clear: '清除筛选', empty: '没有符合筛选条件的版本。', searching: '正在搜索版本…',
    invalidQuery: '搜索词最多 200 个字符，不能含空字符。',
    failed: '无法搜索版本。', retry: '重试搜索', tags: '标签', input: '新标签',
    add: '添加标签', remove: '删除标签', duplicate: '该标签已存在。',
    invalid: '请输入 1 到 32 个字符，不能含逗号或控制字符。', full: '已达到 12 个标签的上限。',
    saveFailed: '无法确认标签是否已保存。请重试本次修改或重新加载版本后再编辑标签。',
    retryTags: '重试标签修改',
  },
  'zh-Hant': {
    language: '搜尋與標籤語言', name: '繁體中文', search: '搜尋版本',
    hint: '版本名稱、版本號或已儲存的歌詞', allTags: '符合所有已選標籤',
    clear: '清除篩選', empty: '沒有符合篩選條件的版本。', searching: '正在搜尋版本…',
    invalidQuery: '搜尋詞最多 200 個字元，不能含空字元。',
    failed: '無法搜尋版本。', retry: '重試搜尋', tags: '標籤', input: '新標籤',
    add: '新增標籤', remove: '刪除標籤', duplicate: '此標籤已存在。',
    invalid: '請輸入 1 到 32 個字元，不能含逗號或控制字元。', full: '已達 12 個標籤的上限。',
    saveFailed: '無法確認標籤是否已儲存。請重試本次修改或重新載入版本後再編輯標籤。',
    retryTags: '重試標籤修改',
  },
}

const noMatches = new Set<string>()

export function useVersionSearch(api: RequestApi, songId: string, snapshot: string) {
  const locale = useContext(Locale)
  const [selected, setSelected] = useState<SearchLanguage>()
  const [query, setQuery] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string, ids: Set<string> | null }>()
  const term = query.trim()
  const invalid = [...term].length > 200 || term.includes('\0')
  const key = JSON.stringify([songId, snapshot, term, attempt])
  const read = useEffectEvent((signal: AbortSignal) => searchVersions(api, songId, term, signal))
  useEffect(() => {
    if (!term || invalid) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      read(signal).then(ids => {
        if (!signal.aborted) setResult({ key, ids })
      }).catch(() => {
        if (!signal.aborted) setResult({ key, ids: null })
      })
    }, 200)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, term, invalid])

  const lang = selected ?? locale
  const ids = result?.key === key ? result.ids : undefined
  return {
    lang, setLanguage: (value: SearchLanguage) => setSelected(value === locale ? undefined : value),
    query, tags, invalid, active: !!term || tags.length > 0,
    matches: term ? ids ?? noMatches : undefined,
    pending: !!term && !invalid && ids === undefined,
    failed: ids === null,
    retry: () => setAttempt(value => value + 1),
    change(value: string) {
      if (value.trim() !== term) setResult(undefined)
      setQuery(value)
    },
    toggle(tag: string) {
      setTags(current => current.includes(tag) ? current.filter(item => item !== tag) : [...current, tag])
    },
    clear() {
      setQuery('')
      setResult(undefined)
      setTags([])
    },
  }
}

export function VersionSearch({ search, nodes, clear, filter, empty, retryTags }: {
  search: ReturnType<typeof useVersionSearch>
  nodes: VersionNode[]
  clear: () => void
  filter: VersionFilter
  empty: boolean
  retryTags?: { name: string, disabled: boolean, retry: () => void }
}) {
  const copy = labels[search.lang]
  const tree = search.lang === 'zh-Hant'
    ? { empty: '尚無版本。', none: '尚未收藏任何版本。', noHighRated: '尚無評分達 4 星的版本。' }
    : versionCopy[search.lang]
  const emptyMessage = search.active ? copy.empty : !nodes.length ? tree.empty
    : filter === 'favorites' ? tree.none : tree.noHighRated
  // A selected tag stays removable even when the last version carrying it changes.
  const choices = new Set([...nodes.flatMap(node => node.tags ?? []), ...search.tags])
  return <div className="version-search" lang={search.lang} role="search" aria-label={copy.search}>
    <div className="version-toolbar">
      <label>{copy.search}
        <input type="search" value={search.query} placeholder={copy.hint} autoComplete="off"
          onInput={event => search.change(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
          }} />
      </label>
      <button type="button" onClick={clear} disabled={filter === 'all' && !search.active && !search.query}>{copy.clear}</button>
      <label className="version-order">
        {copy.language}
        <select value={search.lang} onChange={event => search.setLanguage(event.target.value as SearchLanguage)}>
          {languages.map(lang => <option key={lang} lang={lang} value={lang}>{labels[lang].name}</option>)}
        </select>
      </label>
    </div>
    {choices.size > 0 && <div className="version-filters" role="group" aria-label={copy.allTags}>
      <span>{copy.allTags}</span>
      {[...choices].map(tag => <button type="button" key={tag} aria-pressed={search.tags.includes(tag)}
        onClick={() => search.toggle(tag)}><bdi>{tag}</bdi></button>)}
    </div>}
    {search.invalid && <p role="alert" className="form-error">{copy.invalidQuery}</p>}
    {search.failed && <p role="alert" className="form-error">{copy.failed}{' '}
      <button type="button" onClick={search.retry}>{copy.retry}</button>
    </p>}
    {search.pending && <p role="status">{copy.searching}</p>}
    {empty && !search.pending && !search.failed && !search.invalid && <p role="status">{emptyMessage}</p>}
    {retryTags && <p role="alert" className="form-error">{copy.saveFailed}{' '}
      <button type="button" disabled={retryTags.disabled} onClick={retryTags.retry}>
        {copy.retryTags} · {retryTags.name}
      </button>
    </p>}
  </div>
}

export function VersionTags({ name, tags = [], lang, disabled, save }: {
  name: string
  tags?: string[]
  lang: SearchLanguage
  disabled: boolean
  save: (next: string[], done?: (confirmed: string[]) => void) => void
}) {
  const copy = labels[lang]
  const [input, setInput] = useState('')
  const tag = input.trim()
  const full = tags.length >= tagLimit
  const problem = full ? copy.full : !input ? '' : !validVersionTag(tag) ? copy.invalid
    : tags.includes(tag) ? copy.duplicate : ''
  function add() {
    if (disabled || !tag || problem) return
    save([...tags, tag], confirmed => {
      if (confirmed.includes(tag)) setInput('')
    })
  }
  return <div className="version-tags" lang={lang} role="group" aria-label={`${name} · ${copy.tags}`}>
    {tags.map(item => <button type="button" key={item} disabled={disabled}
      aria-label={`${copy.remove} · ${name} · ${item}`} title={copy.remove}
      onClick={() => save(tags.filter(value => value !== item))}>
      <bdi>{item}</bdi> <span aria-hidden="true">×</span>
    </button>)}
    {!full && <>
      <input type="text" value={input} aria-label={`${copy.input} · ${name}`} placeholder={copy.input}
        disabled={disabled} onInput={event => setInput(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          add()
        }} />
      <button type="button" disabled={disabled || !tag || !!problem}
        aria-label={`${copy.add} · ${name}`} onClick={add}>{copy.add}</button>
    </>}
    {problem && <span role="status">{problem}</span>}
  </div>
}
