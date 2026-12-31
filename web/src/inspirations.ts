export const kinds = {
  text: '文字', voice: '语音', photo: '照片', story: '故事', humming: '哼唱',
  ambient: '环境声', video: '视频', dream: '梦境', diary: '日记',
}

export type Kind = keyof typeof kinds
export type InboxRoute = '/inspirations' | `/inspirations/${string}`

export function isInboxRoute(path: unknown): path is InboxRoute {
  return typeof path === 'string' && /^\/inspirations(?:\/(?:new|[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}))?$/.test(path)
}

export interface Inspiration {
  id: string
  kind: Kind
  content: string
  tags: string[]
  created_at: string
  updated_at: string
}

export interface Analysis {
  category: string
  emotion: string
  mock: boolean
}

export interface Filters {
  q: string
  kind: Kind | ''
  tag: string
  page: number
}

export const emptyFilters: Filters = { q: '', kind: '', tag: '', page: 0 }
export const pageSize = 12

function validateTag(tag: string) {
  if ([...tag].length > 32 || /[,，\p{Cc}]/u.test(tag)) {
    throw new Error('每个标签最多 32 个字符，不能含逗号或控制字符')
  }
}

export function searchFilters(kind: Filters['kind'], query: string, label: string): Filters {
  const q = query.trim()
  const tag = label.trim()
  if ([...q].length > 200 || q.includes('\0')) {
    throw new Error('搜索词最多 200 个字符，不能含空字符')
  }
  validateTag(tag)
  return { kind, q, tag, page: 0 }
}

// Paging reloads the results without resetting the search form's unsent edits.
export function searchFormKey({ kind, q, tag }: Filters) {
  return JSON.stringify([kind, q, tag])
}

export function listPath(filters: Filters): string {
  // Request one extra item to distinguish a full last page from a page with more results.
  const params = new URLSearchParams({
    limit: String(pageSize + 1),
    offset: String(pageSize * filters.page),
  })
  if (filters.q.trim()) params.set('q', filters.q.trim())
  if (filters.kind) params.set('kind', filters.kind)
  if (filters.tag.trim()) params.set('tag', filters.tag.trim())
  return `/api/inspirations?${params}`
}

export function draft(kind: Kind, text: string, labels: string) {
  const content = text.trim()
  const tags = [...new Set(labels.split(/[,，]/).map(item => item.trim()).filter(Boolean))]
  if (!content || [...content].length > 10000 || content.includes('\0')) {
    throw new Error('请填写 1 到 10000 个字符的灵感内容')
  }
  if (tags.length > 12) throw new Error('每条灵感最多 12 个标签')
  tags.forEach(validateTag)
  return { kind, content, tags }
}
