import type { RequestApi } from './WorkspaceApi'

export const batchLimit = 100
const accepted = {
  favorite: ['favorited', 'unavailable'],
  unfavorite: ['unfavorited', 'unavailable'],
  preview_delete: ['ready', 'has_children', 'in_use', 'unavailable'],
  delete: ['deleted', 'has_children', 'in_use', 'unavailable'],
} as const
export type BatchAction = keyof typeof accepted
type BatchStatus = typeof accepted[BatchAction][number]
export type VersionOutcome = { version_id: string, status: BatchStatus }

export async function sendVersionBatch(api: RequestApi, songId: string, action: BatchAction, ids: string[], signal: AbortSignal) {
  if (!ids.length || ids.length > batchLimit || new Set(ids).size !== ids.length) {
    throw new TypeError('Invalid selection')
  }
  const response = await api<VersionOutcome[]>(`/api/songs/${songId}/versions/batch`, {
    method: 'POST', body: JSON.stringify({ action, version_ids: ids }), signal,
  })
  // Require one ordered, action-specific outcome per requested version before
  // changing the local tree or offering a destructive confirmation.
  const allowed: readonly string[] = accepted[action]
  if (!Array.isArray(response) || response.length !== ids.length ||
    response.some((row, index) => row?.version_id !== ids[index] || !allowed.includes(row.status))) {
    throw new TypeError('Incomplete version batch')
  }
  return response
}

export const batchCopy = {
  en: {
    title: 'Batch actions', select: 'Select', clear: 'Clear selection', selected: 'Selected',
    empty: 'Select versions to edit them together.', noVersions: 'No versions available for batch actions.',
    limit: 'You can select up to 100 versions.', favorite: 'Favorite selected', unfavorite: 'Unfavorite selected',
    preview: 'Preview deletion', review: 'Review selected versions', cancel: 'Cancel deletion', confirm: 'Delete listed leaves',
    warning: 'Only versions marked for deletion will be removed, including their lyrics and blind results. This cannot be undone.',
    none: 'No selected versions can be deleted.', dirty: 'Save the current draft before deleting it.',
    pending: 'Checking versions…', results: 'Batch results', failed: 'Could not confirm the results. Reload versions before trying again.',
    ready: 'Will be deleted', has_children: 'Kept because it has child versions', in_use: 'Kept because generation history uses this draft',
    unavailable: 'Version unavailable', favorited: 'Added to favorites', unfavorited: 'Removed from favorites', deleted: 'Deleted',
    removedDraft: 'This draft was deleted. Return to the draft library to continue.',
  },
  zh: {
    title: '批量操作', select: '选择', clear: '清空选择', selected: '已选',
    empty: '选择版本后即可批量操作。', noVersions: '暂无可批量操作的版本。',
    limit: '最多可选择 100 个版本。', favorite: '批量收藏', unfavorite: '批量取消收藏',
    preview: '预览删除清单', review: '核对所选版本', cancel: '取消删除', confirm: '确认删除清单中的叶子版本',
    warning: '仅删除标记为待删除的版本及其歌词和盲听战绩。此操作无法撤销。',
    none: '所选版本均不可删除。', dirty: '请先保存当前草稿再删除。',
    pending: '正在核对版本…', results: '批量操作结果', failed: '无法确认操作结果，请重新加载版本后再试。',
    ready: '待删除', has_children: '有子版本，已保留', in_use: '生成记录引用了此草稿，已保留',
    unavailable: '版本不可用', favorited: '已收藏', unfavorited: '已取消收藏', deleted: '已删除',
    removedDraft: '此草稿已删除，请返回草稿库继续操作。',
  },
  'zh-Hant': {
    title: '批次操作', select: '選取', clear: '清除選取', selected: '已選取',
    empty: '選取版本後即可批次操作。', noVersions: '目前沒有可批次操作的版本。',
    limit: '最多可選取 100 個版本。', favorite: '批次加入收藏', unfavorite: '批次取消收藏',
    preview: '預覽刪除清單', review: '核對所選版本', cancel: '取消刪除', confirm: '確認刪除清單中的葉節點版本',
    warning: '只會刪除標示為待刪除的版本及其歌詞和盲聽戰績。此操作無法復原。',
    none: '所選版本均無法刪除。', dirty: '請先儲存目前的草稿再刪除。',
    pending: '正在核對版本…', results: '批次操作結果', failed: '無法確認操作結果，請重新載入版本後再試。',
    ready: '待刪除', has_children: '有子版本，已保留', in_use: '生成記錄引用了此草稿，已保留',
    unavailable: '版本無法使用', favorited: '已加入收藏', unfavorited: '已取消收藏', deleted: '已刪除',
    removedDraft: '此草稿已刪除，請返回草稿庫繼續操作。',
  },
} as const
