import type { RequestApi } from './WorkspaceApi'
import type { Generation } from './generations'
import type { Language } from './language'

export interface VersionNode {
  id: string
  version_number: number
  parent_version_id: string | null
  created_at: string
  is_draft: boolean
  status: Generation['status'] | null
  mock: boolean | null
  favorite: boolean
}

export const versionCopy = {
  en: {
    title: 'Version tree', current: 'Current draft', root: 'Root', parent: 'Parent',
    loading: 'Loading versions…', loadFailed: 'Could not load versions.', refresh: 'Reload versions',
    empty: 'No versions yet.', favorites: 'Favorites only', none: 'No favorites yet.',
    favorite: 'Add to favorites', remove: 'Remove from favorites', compare: 'Compare',
    selected: 'Selected', clear: 'Clear selection', hint: 'Use Compare on two versions to see differences or fuse genes.',
    comparison: 'Version comparison', created: 'Created', status: 'Status', mode: 'Mode',
    draft: 'Draft', manual: 'Manual', queued: 'Queued', running: 'Generating',
    succeeded: 'Succeeded', failed: 'Failed', mock: 'Simulation', live: 'Live', noMode: 'Not generated',
  },
  zh: {
    title: '版本树', current: '当前草稿', root: '根版本', parent: '父版本',
    loading: '正在读取版本…', loadFailed: '无法读取版本。', refresh: '重新加载版本',
    empty: '暂无版本。', favorites: '只看收藏', none: '还没有收藏的版本。',
    favorite: '收藏', remove: '取消收藏', compare: '对比',
    selected: '已选', clear: '清空选择', hint: '在两个版本上点击「对比」，即可查看差异或融合基因。',
    comparison: '版本对比', created: '创建时间', status: '状态', mode: '模式',
    draft: '草稿', manual: '手动版本', queued: '排队中', running: '生成中',
    succeeded: '已成功', failed: '已失败', mock: '模拟', live: '真实', noMode: '未生成',
  },
} as const

export function versionMetadata(node: VersionNode, lang: Language = 'en') {
  const copy = versionCopy[lang]
  const status = node.status === null ? (node.is_draft ? copy.draft : copy.manual) : copy[node.status]
  return {
    created: new Date(node.created_at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US'),
    status,
    mode: node.mock === null ? copy.noMode : node.mock ? copy.mock : copy.live,
  }
}

// Keep branches together, including when siblings or roots were created in between.
// Iterative traversal also bounds indentation work for very deep histories.
export function versionRows(nodes: VersionNode[]) {
  const ordered = [...nodes].sort((a, b) => a.version_number - b.version_number)
  const byId = new Map(ordered.map(node => [node.id, node]))
  const children = new Map<string | null, VersionNode[]>()
  for (const node of ordered) {
    const parent = node.parent_version_id && byId.has(node.parent_version_id) ? node.parent_version_id : null
    const siblings = children.get(parent) ?? []
    siblings.push(node)
    children.set(parent, siblings)
  }
  const rows: { node: VersionNode, depth: number, parent?: number }[] = []
  const stack = (children.get(null) ?? []).map(node => ({ node, depth: 0 })).reverse()
  while (stack.length) {
    const { node, depth } = stack.pop()!
    const parent = node.parent_version_id ? byId.get(node.parent_version_id)?.version_number : undefined
    rows.push({ node, depth, parent })
    const branch = children.get(node.id) ?? []
    for (let i = branch.length - 1; i >= 0; i--) stack.push({ node: branch[i], depth: depth + 1 })
  }
  return rows
}

export function toggleComparison(ids: string[], id: string) {
  if (ids.includes(id)) return ids.filter(item => item !== id)
  return ids.length < 2 ? [...ids, id] : ids
}

export interface VersionRead {
  key: string
  latest: number | null
  nodes: VersionNode[] | null
}

export function needsVersionRead(result: VersionRead | undefined, key: string, latest: number | null) {
  if (result?.key !== key) return true
  // A restored preview may already be listed. For a missing version, refresh
  // once and leave any further retries to the reload button.
  return latest !== null && latest !== result.latest && !result.nodes?.some(node => node.version_number === latest)
}

export async function loadVersions(api: RequestApi, songId: string, signal: AbortSignal) {
  const nodes: VersionNode[] = []
  const limit = 100
  for (;;) {
    signal.throwIfAborted()
    const page = await api<VersionNode[]>(
      `/api/songs/${songId}/version-tree?limit=${limit}&offset=${nodes.length}`, { signal },
    )
    nodes.push(...page)
    if (page.length < limit) return nodes
  }
}

export function saveFavorite(api: RequestApi, id: string, favorite: boolean, signal: AbortSignal) {
  return api<void>(`/api/versions/${id}/favorite`, {
    method: 'PUT', signal, body: JSON.stringify({ favorite }),
  })
}
