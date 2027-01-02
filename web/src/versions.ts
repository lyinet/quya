import type { RequestApi } from './WorkspaceApi'
import type { Generation } from './generations'
import type { Language } from './language'

export const stars = [1, 2, 3, 4, 5] as const
export type Rating = typeof stars[number]
export const versionFilters = ['all', 'favorites', 'highRated', 'milestones'] as const
export const versionOrders = ['tree', 'highest', 'lowest', 'winRate'] as const
export type VersionFilter = typeof versionFilters[number]
export type VersionOrder = typeof versionOrders[number]

export interface VersionNode {
  id: string
  version_number: number
  change_summary?: string
  tags?: string[]
  parent_version_id: string | null
  has_lyrics?: boolean
  created_at: string
  is_draft: boolean
  status: Generation['status'] | null
  mock: boolean | null
  favorite: boolean
  milestone?: boolean
  unresolved_count?: number
  is_release: boolean
  rating: Rating | null
  blind_wins: number
  blind_total: number
}

export interface BlindResult {
  round_id: string
  song_id: string
  song_title: string
  winner_id: string
  winner_number: number
  loser_id: string
  loser_number: number
  played_at: string
}

export interface BlindPick {
  roundId: string
  winner_id: string
  loser_id: string
}

export type BlindScore = Pick<VersionNode, 'blind_wins' | 'blind_total'> & { version_id: string }

export interface BlindFeedback {
  busy: boolean
  clearing: boolean
  error: string
  record: (pick: BlindPick) => void
  retry: () => void
}

export type VersionChange = { rating: Rating | null } | { favorite: boolean }
export interface VersionFeedback {
  blind: BlindFeedback
  pending: 'loading' | 'saving' | null
  error: string
  update: (id: string, change: VersionChange) => void
}

export const versionCopy = {
  en: {
    language: 'Version tree language', name: 'English',
    title: 'Version tree', current: 'Current draft', root: 'Root', parent: 'Parent',
    loading: 'Loading versions…', loadFailed: 'Could not load versions.', refresh: 'Reload versions',
    refreshFailed: 'Could not refresh versions. Showing the last saved list. Reload versions to retry.',
    genes: 'Musical genes',
    blind: 'Blind listening', exitBlind: 'Exit blind listening', clip: 'Clip',
    blindScore: 'Blind wins / rounds', history: 'Recent blind results', hideHistory: 'Hide blind results',
    historyScope: 'Your 20 most recent rounds across all songs.', historyLoading: 'Loading blind results…',
    noResults: 'No blind results yet.', won: 'Winner', lost: 'Loser',
    recording: 'Saving blind result…', recorded: 'Blind result saved.', retryResult: 'Retry saving result',
    recordFailed: 'Could not confirm this result.', clearHistory: 'Clear my blind results',
    clearWarning: 'Delete your entire blind history for all songs? This cannot be undone.',
    confirmClear: 'Delete all my results', cancelClear: 'Cancel', clearing: 'Clearing blind results…',
    clearFailed: 'Could not clear your blind results.',
    needAudio: 'Blind listening needs two saved previews.',
    listenBoth: 'The clips are shuffled. Listen to both, then pick one. Your choice saves this round to your account.',
    heard: 'Heard', prefer: 'I prefer this one', winner: 'Your pick',
    saving: 'Saving…', savedFavorite: 'In favorites', fiveStars: 'Give 5 stars', savedStars: 'Rated 5 stars',
    empty: 'No versions yet.', none: 'No favorites yet.', noHighRated: 'No versions rated 4 stars or higher.',
    filter: 'Filter versions', all: 'All', favorites: 'Favorites', highRated: 'Rating ≥ 4',
    milestones: 'Milestones', pinned: 'Pinned milestones', noMilestones: 'No milestones yet.',
    mark: 'Mark milestone', unmark: 'Remove milestone', marking: 'Saving milestone…',
    markFailed: 'Could not confirm the milestone change. Try again or reload versions.',
    sort: 'Sort by', tree: 'Tree order', highest: 'Highest rating', lowest: 'Lowest rating',
    winRate: 'Blind win rate', recommended: 'Recommended winner',
    recommendationHint: 'Highest blind win rate among versions with at least 3 rounds.',
    release: 'Release', setRelease: 'Set as release', clearRelease: 'Clear release',
    rating: 'Rating', unrated: 'Unrated', clearRating: 'Clear rating',
    favoriteStatus: 'Favorite', yes: 'Yes', no: 'No',
    favorite: 'Add to favorites', remove: 'Remove from favorites', assign: 'Set as',
    clear: 'Clear comparison', hint: 'Set two different versions as A and B to compare or fuse them.',
    restoreEmpty: 'This version has no saved lyrics to restore.', restoreConflict: 'Could not confirm the restored version. Refresh the version tree before trying again.',
    restoreCreated: 'Restored lyrics as a new version.',
    comparison: 'A/B comparison', created: 'Created', status: 'Status', mode: 'Mode',
    compareVersions: 'Compare versions', closeDiff: 'Close version comparison', selectVersion: 'Choose version',
    compareEmpty: 'No saved versions to compare.', needTwo: 'Save another version of this song to compare.',
    sameVersion: 'Choose two different versions.', differentSongs: 'Choose versions of the same song.',
    compareLoading: 'Loading saved versions…', compareRetry: 'Retry comparison',
    compareFailed: 'Could not load this comparison.', compareMissing: 'A version is unavailable. Reload the version tree.',
    spent: 'Credits spent', model: 'Model', parameters: 'Generation parameters', lyrics: 'Lyrics',
    noParameters: 'No saved generation parameters.', sameParameters: 'Generation parameters are identical.',
    changedParameters: 'Changed parameters · {count}',
    source: 'Source', preview: 'Generated preview', same: 'Same', different: 'Different', missing: 'Not set',
    play: 'Play', noAudio: 'No preview', free: 'Plays saved audio at no extra cost.',
    blocked: 'Press play in the audio controls to start playback.',
    draft: 'Draft', manual: 'Manual', queued: 'Queued', running: 'Generating',
    succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled', mock: 'Simulated provider', live: 'Live', noMode: 'Not generated',
  },
  zh: {
    language: '版本树语言', name: '简体中文',
    title: '版本树', current: '当前草稿', root: '根版本', parent: '父版本',
    loading: '正在读取版本…', loadFailed: '无法读取版本。', refresh: '重新加载版本',
    refreshFailed: '刷新失败，仍显示上次确认的版本。请点击「重新加载版本」重试。',
    genes: '音乐基因',
    blind: '盲听选优', exitBlind: '退出盲听', clip: '片段',
    blindScore: '盲听胜场 / 总场次', history: '最近盲听战绩', hideHistory: '收起盲听战绩',
    historyScope: '显示本账号所有歌曲最近 20 场盲听。', historyLoading: '正在读取盲听战绩…',
    noResults: '暂无盲听战绩。', won: '胜', lost: '负',
    recording: '正在保存盲听战绩…', recorded: '盲听战绩已保存。', retryResult: '重试保存战绩',
    recordFailed: '未能确认本轮战绩。', clearHistory: '清空我的盲听战绩',
    clearWarning: '确定清空本账号所有歌曲的全部盲听战绩？此操作无法撤销。',
    confirmClear: '确认清空全部战绩', cancelClear: '取消', clearing: '正在清空盲听战绩…',
    clearFailed: '无法清空盲听战绩。',
    needAudio: '盲听需要两个版本都有已保存的试听音频。',
    listenBoth: '顺序已随机打乱。试听两个片段后，选出你更喜欢的一个。选定后，本轮战绩会保存到你的账号。',
    heard: '已试听', prefer: '更喜欢这个', winner: '你的选择',
    saving: '正在保存…', savedFavorite: '已收藏', fiveStars: '给 5 星', savedStars: '已评 5 星',
    empty: '暂无版本。', none: '还没有收藏的版本。', noHighRated: '还没有评分达到 4 星的版本。',
    filter: '筛选版本', all: '全部', favorites: '已收藏', highRated: '评分 ≥ 4',
    milestones: '只看里程碑', pinned: '置顶里程碑', noMilestones: '还没有里程碑。',
    mark: '标记里程碑', unmark: '取消里程碑', marking: '正在保存里程碑…',
    markFailed: '无法确认里程碑修改。请重试或重新加载版本。',
    sort: '排序', tree: '版本树顺序', highest: '评分从高到低', lowest: '评分从低到高',
    winRate: '盲听胜率', recommended: '推荐胜者',
    recommendationHint: '在至少参加 3 场盲听的版本中胜率最高。',
    release: '正式版', setRelease: '设为正式版', clearRelease: '取消正式版',
    rating: '评分', unrated: '未评分', clearRating: '清除评分',
    favoriteStatus: '收藏状态', yes: '已收藏', no: '未收藏',
    favorite: '收藏', remove: '取消收藏', assign: '设为',
    clear: '清除对比', hint: '将两个不同版本分别设为 A 和 B，即可对比或融合基因。',
    restoreEmpty: '此版本没有可恢复的已保存歌词。', restoreConflict: '无法确认恢复后的版本，请刷新版本树后再试。',
    restoreCreated: '已将歌词恢复为新版本。',
    comparison: 'A/B 版本对比', created: '创建时间', status: '状态', mode: '模式',
    compareVersions: '版本对比', closeDiff: '关闭版本对比', selectVersion: '选择版本',
    compareEmpty: '没有可对比的已保存版本。', needTwo: '再保存一个同曲版本即可对比。',
    sameVersion: '请选择两个不同版本。', differentSongs: '请选择同一首歌的版本。',
    compareLoading: '正在读取已保存版本…', compareRetry: '重试版本对比',
    compareFailed: '无法读取版本对比。', compareMissing: '版本不可用，请重新加载版本树。',
    spent: '消耗积分', model: '模型', parameters: '生成参数', lyrics: '歌词',
    noParameters: '没有已保存的生成参数。', sameParameters: '生成参数完全相同。',
    changedParameters: '有差异的参数 · {count}',
    source: '来源', preview: '生成试听', same: '相同', different: '不同', missing: '未设置',
    play: '试听', noAudio: '暂无试听音频', free: '播放已保存的音频，不额外扣积分。',
    blocked: '请点击音频控件中的播放按钮开始试听。',
    draft: '草稿', manual: '手动版本', queued: '排队中', running: '生成中',
    succeeded: '已成功', failed: '已失败', cancelled: '已取消', mock: '模拟供应商', live: '真实', noMode: '未生成',
  },
  'zh-Hant': {
    language: '版本樹語言', name: '繁體中文',
    title: '版本樹', current: '目前草稿', root: '根版本', parent: '父版本',
    loading: '正在讀取版本…', loadFailed: '無法讀取版本。', refresh: '重新載入版本',
    refreshFailed: '重新整理失敗，仍顯示上次確認的版本。請點選「重新載入版本」重試。',
    genes: '音樂基因',
    blind: '盲聽選優', exitBlind: '退出盲聽', clip: '片段',
    blindScore: '盲聽勝場 / 總場次', history: '最近盲聽戰績', hideHistory: '收起盲聽戰績',
    historyScope: '顯示此帳號所有歌曲最近 20 場盲聽。', historyLoading: '正在讀取盲聽戰績…',
    noResults: '尚無盲聽戰績。', won: '勝', lost: '負',
    recording: '正在儲存盲聽戰績…', recorded: '盲聽戰績已儲存。', retryResult: '重試儲存戰績',
    recordFailed: '未能確認本輪戰績。', clearHistory: '清除我的盲聽戰績',
    clearWarning: '確定清除此帳號所有歌曲的全部盲聽戰績？此操作無法復原。',
    confirmClear: '確認清除全部戰績', cancelClear: '取消', clearing: '正在清除盲聽戰績…',
    clearFailed: '無法清除盲聽戰績。',
    needAudio: '盲聽需要兩個版本都有已儲存的試聽音訊。',
    listenBoth: '順序已隨機打亂。試聽兩個片段後，選出你較喜歡的一個。選定後，本輪戰績會儲存到你的帳號。',
    heard: '已試聽', prefer: '較喜歡這個', winner: '你的選擇',
    saving: '正在儲存…', savedFavorite: '已收藏', fiveStars: '給 5 星', savedStars: '已評 5 星',
    empty: '尚無版本。', none: '尚未收藏任何版本。', noHighRated: '尚無評分達 4 星的版本。',
    filter: '篩選版本', all: '全部', favorites: '已收藏', highRated: '評分 ≥ 4',
    milestones: '只看里程碑', pinned: '置頂里程碑', noMilestones: '尚無里程碑。',
    mark: '標記里程碑', unmark: '取消里程碑', marking: '正在儲存里程碑…',
    markFailed: '無法確認里程碑變更。請重試或重新載入版本。',
    sort: '排序', tree: '版本樹順序', highest: '評分由高至低', lowest: '評分由低至高',
    winRate: '盲聽勝率', recommended: '推薦勝者',
    recommendationHint: '在至少參加 3 場盲聽的版本中勝率最高。',
    release: '正式版', setRelease: '設為正式版', clearRelease: '取消正式版',
    rating: '評分', unrated: '未評分', clearRating: '清除評分',
    favoriteStatus: '收藏狀態', yes: '已收藏', no: '未收藏',
    favorite: '收藏', remove: '取消收藏', assign: '設為',
    clear: '清除比較', hint: '將兩個不同版本分別設為 A 和 B，即可比較或融合基因。',
    restoreEmpty: '此版本沒有可恢復的已儲存歌詞。', restoreConflict: '無法確認恢復後的版本，請重新整理版本樹後再試。',
    restoreCreated: '已將歌詞恢復為新版本。',
    comparison: 'A/B 版本比較', created: '建立時間', status: '狀態', mode: '模式',
    compareVersions: '版本比較', closeDiff: '關閉版本比較', selectVersion: '選擇版本',
    compareEmpty: '沒有可比較的已儲存版本。', needTwo: '再儲存一個同曲版本即可比較。',
    sameVersion: '請選擇兩個不同版本。', differentSongs: '請選擇同一首歌的版本。',
    compareLoading: '正在讀取已儲存版本…', compareRetry: '重試版本比較',
    compareFailed: '無法讀取版本比較。', compareMissing: '版本無法使用，請重新載入版本樹。',
    spent: '消耗點數', model: '模型', parameters: '生成參數', lyrics: '歌詞',
    noParameters: '沒有已儲存的生成參數。', sameParameters: '生成參數完全相同。',
    changedParameters: '有差異的參數 · {count}',
    source: '來源', preview: '生成試聽', same: '相同', different: '不同', missing: '未設定',
    play: '試聽', noAudio: '尚無試聽音訊', free: '播放已儲存的音訊，不額外扣除積分。',
    blocked: '請點選音訊控制項中的播放按鈕開始試聽。',
    draft: '草稿', manual: '手動版本', queued: '排隊中', running: '生成中',
    succeeded: '已成功', failed: '已失敗', cancelled: '已取消', mock: '模擬供應商', live: '真實', noMode: '未生成',
  },
} as const

export const versionLanguages = ['en', 'zh', 'zh-Hant'] as const
export type VersionLanguage = typeof versionLanguages[number]

export function versionMetadata(node: VersionNode, lang: VersionLanguage = 'en') {
  const copy = versionCopy[lang]
  const status = node.status === null ? (node.is_draft ? copy.draft : copy.manual) : copy[node.status]
  return {
    created: new Date(node.created_at).toLocaleString(lang === 'zh' ? 'zh-CN' : lang === 'zh-Hant' ? 'zh-Hant' : 'en-US'),
    status,
    mode: node.mock === null ? copy.noMode : node.mock ? copy.mock : copy.live,
    rating: node.rating == null ? copy.unrated : `${node.rating} / 5`,
    blindScore: `${node.blind_wins ?? 0} / ${node.blind_total ?? 0}`,
    favoriteStatus: node.favorite ? copy.yes : copy.no,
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

export function blindWinRate({ blind_wins, blind_total }: Pick<VersionNode, 'blind_wins' | 'blind_total'>) {
  if (!Number.isSafeInteger(blind_total) || blind_total <= 0
    || !Number.isSafeInteger(blind_wins) || blind_wins < 0 || blind_wins > blind_total) return null
  return blind_wins / blind_total
}

// Compare the underlying rates, even when two displayed percentages round to the same value.
function compareWinRate(a: VersionNode, b: VersionNode) {
  return (blindWinRate(b) ?? -1) - (blindWinRate(a) ?? -1) || a.version_number - b.version_number
}

export function recommendedVersionId(nodes: VersionNode[]) {
  let best: VersionNode | undefined
  for (const node of nodes) {
    if (node.blind_total < 3 || blindWinRate(node) === null) continue
    if (!best || compareWinRate(node, best) < 0) best = node
  }
  return best?.id
}

// Resolve parents and the A/B pair from the full tree before narrowing the list.
export function visibleVersionRows(
  rows: ReturnType<typeof versionRows>, filter: VersionFilter, order: VersionOrder,
  tags: readonly string[] = [], matches?: ReadonlySet<string>,
) {
  const visible = rows.filter(({ node }) => {
    if (matches && !matches.has(node.id)) return false
    if (!tags.every(tag => node.tags?.includes(tag))) return false
    if (filter === 'favorites') return node.favorite
    if (filter === 'milestones') return node.milestone === true
    if (filter === 'highRated') return (node.rating ?? 0) >= 4
    return true
  })
  if (order === 'tree') return visible
  return visible.sort(({ node: a }, { node: b }) => {
    if (order === 'winRate') return compareWinRate(a, b)
    const left = a.rating ?? null
    const right = b.rating ?? null
    if (left === right) return a.version_number - b.version_number
    if (left === null) return 1
    if (right === null) return -1
    return order === 'highest' ? right - left : left - right
  })
}

export const sides = ['A', 'B'] as const
export type Side = typeof sides[number]
type Selection = Record<Side, string | null>
type ComparisonAction = { side: Side, id: string } | { removed: ReadonlySet<string> } | 'clear'
export const emptyComparison: Selection = { A: null, B: null }

export function comparisonReducer(selection: Selection, action: ComparisonAction): Selection {
  if (action === 'clear') return emptyComparison
  // A/B can change while the deletion request is in flight.
  if ('removed' in action) {
    return sides.some(side => action.removed.has(selection[side] ?? '')) ? emptyComparison : selection
  }
  const { side, id } = action
  if (selection[side === 'A' ? 'B' : 'A'] === id) return selection
  return { ...selection, [side]: selection[side] === id ? null : id }
}

export function versionSource(node: VersionNode, parent: number | undefined, lang: Language = 'en') {
  const copy = versionCopy[lang]
  const kind = node.status !== null ? copy.preview : node.is_draft ? copy.draft : copy.manual
  return `${kind} · ${parent === undefined ? copy.root : `${copy.parent} V${parent}`}`
}

export interface VersionRead {
  key: string
  latest: number | null
  nodes: VersionNode[] | null
  // Only a successful explicit reload should replace an unchanged pair's player.
  snapshotKey: string
  refreshFailed?: boolean
}

export function needsVersionRead(result: VersionRead | undefined, key: string, latest: number | null) {
  if (result?.key !== key) return true
  // A restored preview may already be listed. For a missing version, refresh
  // once and leave any further retries to the reload button.
  return latest !== null && latest !== result.latest && !result.nodes?.some(node => node.version_number === latest)
}

export const tagLimit = 12

// Older Rust writers trimmed Unicode White_Space, which leaves U+FEFF intact.
function validStoredTag(tag: string) {
  return !!tag && [...tag].length <= 32 && !/[,，\p{Cc}]|^\p{White_Space}|\p{White_Space}$/u.test(tag)
}

export function validVersionTag(tag: string) {
  return tag === tag.trim() && validStoredTag(tag)
}

function validTags(tags: string[], check = validVersionTag) {
  return Array.isArray(tags) && tags.length <= tagLimit && new Set(tags).size === tags.length
    && tags.every(tag => typeof tag === 'string' && check(tag))
}

export function saveTags(api: RequestApi, id: string, tags: string[], signal: AbortSignal) {
  if (!validTags(tags)) throw new RangeError('Invalid version tags')
  return api<void>(`/api/versions/${id}/tags`, {
    method: 'PUT', signal, body: JSON.stringify({ tags }),
  })
}

export async function searchVersions(api: RequestApi, songId: string, query: string, signal: AbortSignal) {
  const ids = await api<string[]>(`/api/songs/${songId}/version-search`, {
    method: 'POST', signal, body: JSON.stringify({ query }),
  })
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new TypeError('Invalid matches')
  return new Set(ids)
}

export async function loadVersions(api: RequestApi, songId: string, signal: AbortSignal) {
  const nodes: VersionNode[] = []
  const limit = 100
  for (;;) {
    signal.throwIfAborted()
    const page = await api<VersionNode[]>(
      `/api/songs/${songId}/version-tree?limit=${limit}&offset=${nodes.length}`, { signal },
    )
    for (const node of page) {
      if ((node.tags !== undefined && !validTags(node.tags, validStoredTag))
        || (node.unresolved_count !== undefined &&
          (!Number.isSafeInteger(node.unresolved_count) || node.unresolved_count < 0))
        || (node.milestone !== undefined && typeof node.milestone !== 'boolean')
        || (node.change_summary !== undefined && typeof node.change_summary !== 'string')) {
        throw new TypeError('Invalid version metadata')
      }
      // Trimming legacy BOMs can collapse two distinct labels or leave an empty label.
      nodes.push(node.tags === undefined ? node : {
        ...node, tags: [...new Set(node.tags.map(tag => tag.trim()).filter(Boolean))],
      })
    }
    if (page.length < limit) {
      // A switch between page requests can put both choices in one snapshot.
      if (nodes.filter(node => node.is_release).length > 1) throw new TypeError('Conflicting releases')
      return nodes
    }
  }
}

export function saveMilestone(api: RequestApi, id: string, milestone: boolean, signal: AbortSignal) {
  return api<void>(`/api/versions/${id}/milestone`, {
    method: 'PUT', signal, body: JSON.stringify({ milestone }),
  })
}

export function saveFavorite(api: RequestApi, id: string, favorite: boolean, signal: AbortSignal) {
  return api<void>(`/api/versions/${id}/favorite`, {
    method: 'PUT', signal, body: JSON.stringify({ favorite }),
  })
}

export function saveRelease(api: RequestApi, id: string, release: boolean, signal: AbortSignal) {
  return api<void>(`/api/versions/${id}/release`, {
    method: 'PUT', signal, body: JSON.stringify({ release }),
  })
}

export function restoreLyricsPath(id: string) {
  return `/api/versions/${id}/restore-lyrics`
}

export function isRestoredVersion(value: unknown): value is {
  id: string, version_number: number, parent_version_id: string | null
} {
  return !!value && typeof value === 'object' &&
    'id' in value && typeof value.id === 'string' &&
    'version_number' in value && typeof value.version_number === 'number' &&
    Number.isSafeInteger(value.version_number) && value.version_number > 0 &&
    'parent_version_id' in value && (value.parent_version_id === null || typeof value.parent_version_id === 'string')
}

export async function saveRating(api: RequestApi, id: string, rating: Rating | null, signal: AbortSignal) {
  if (rating !== null && !stars.includes(rating)) throw new RangeError('Invalid version rating')
  await api<void>(`/api/versions/${id}/rating`, {
    method: 'PUT', signal, body: JSON.stringify({ rating }),
  })
}

export const blindResultsUrl = '/api/blind-results'

function matchesBlindPick(scores: BlindScore[], { winner_id, loser_id }: BlindPick) {
  // The server may return either order, but the counts must include this win and this loss.
  if (!Array.isArray(scores) || scores.length !== 2 || winner_id === loser_id) return false
  const winner = scores.find(score => score?.version_id === winner_id)
  const loser = scores.find(score => score?.version_id === loser_id)
  return winner && loser && blindWinRate(winner) !== null && blindWinRate(loser) !== null
    && winner.blind_wins > 0 && loser.blind_wins < loser.blind_total
}

export async function saveBlindResult(api: RequestApi, pick: BlindPick, signal: AbortSignal) {
  const { roundId, winner_id, loser_id } = pick
  const scores = await api<BlindScore[]>(`${blindResultsUrl}/${roundId}`, {
    method: 'PUT', signal, body: JSON.stringify({ winner_id, loser_id }),
  })
  if (!matchesBlindPick(scores, pick)) throw new TypeError('Invalid blind result scores')
  return scores
}

export const versionSearchCopy = {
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
