import type { RequestApi } from './WorkspaceApi'

export type TrashItem = { id: string, name: string, description: string, deleted_at: string }
export type TrashAction = { kind: 'move', item: { id: string, name: string } }
  | { kind: 'restore' | 'purge', item: TrashItem }

export function validTrash(value: unknown): value is TrashItem[] {
  return Array.isArray(value) && value.length <= 21 && value.every(row => row &&
    typeof row.id === 'string' && /^[a-z0-9_-]+$/i.test(row.id) &&
    typeof row.name === 'string' && !!row.name.trim() && typeof row.description === 'string' &&
    typeof row.deleted_at === 'string' && Number.isFinite(Date.parse(row.deleted_at))) &&
    new Set(value.map(row => row.id)).size === value.length
}

export async function changeTrash(api: RequestApi, action: TrashAction, signal: AbortSignal) {
  const path = '/api/projects/' + encodeURIComponent(action.item.id)
  const suffix = action.kind === 'move' ? '' : '/' + action.kind
  // Pass the original timestamp, including database microseconds. A rounded
  // date might identify another removal of the same project.
  const body = action.kind === 'move' ? undefined : JSON.stringify({
    deleted_at: action.item.deleted_at, ...(action.kind === 'purge' ? { confirm: true } : {}),
  })
  const receipt = await api(path + suffix, { method: action.kind === 'restore' ? 'POST' : 'DELETE', signal, body })
  if (receipt !== undefined) throw new TypeError('Unexpected project change response')
}

export const trashCopy = {
  en: {
    title: 'Project trash', close: 'Close project trash', refresh: 'Refresh projects', move: 'Move to trash',
    moveWarning: 'Move “{name}” to trash? Queued jobs will wait and their credits will stay reserved until restoration or permanent deletion.',
    confirmMove: 'Confirm move to trash', loading: 'Loading project trash…', empty: 'Project trash is empty.',
    deleted: 'Deleted', restore: 'Restore project', purge: 'Delete permanently', confirmPurge: 'Confirm permanent deletion',
    warning: 'Permanently delete “{name}” and its songs, lyrics, versions, generation history and audio? This cannot be undone. Pending reservations will be refunded.',
    moved: 'Project moved to trash.', restored: 'Project restored.', purged: 'Project permanently deleted.',
    failed: 'Could not confirm the change. Refresh projects before trying again.',
    changed: 'This project changed or is unavailable. Refresh projects to check the list.',
    running: 'Wait for running jobs to finish or cancel them before moving this project to trash.',
    previous: 'Previous deleted projects', next: 'Next deleted projects',
  },
  'zh-CN': {
    title: '项目回收站', close: '关闭项目回收站', refresh: '刷新项目', move: '移入回收站',
    moveWarning: '将“{name}”移入回收站？排队任务将暂停，积分保持预扣，直到恢复或彻底删除。',
    confirmMove: '确认移入回收站', loading: '正在读取项目回收站…', empty: '项目回收站为空。',
    deleted: '删除时间', restore: '恢复项目', purge: '彻底删除', confirmPurge: '确认彻底删除',
    warning: '彻底删除“{name}”及其歌曲、歌词、版本、生成历史和音频？此操作不可撤销。待处理的预扣积分将退回。',
    moved: '项目已移入回收站。', restored: '项目已恢复。', purged: '项目已彻底删除。',
    failed: '无法确认操作结果，请刷新项目后再试。', changed: '项目已变更或不可用，请刷新项目核对列表。',
    running: '请等待运行中的任务完成或先取消任务，再将项目移入回收站。',
    previous: '上一页已删除项目', next: '下一页已删除项目',
  },
  'zh-TW': {
    title: '專案資源回收筒', close: '關閉專案資源回收筒', refresh: '重新整理專案', move: '移到資源回收筒',
    moveWarning: '將「{name}」移到資源回收筒？排隊任務將暫停，點數保持預扣，直到還原或永久刪除。',
    confirmMove: '確認移到資源回收筒', loading: '正在載入專案資源回收筒…', empty: '專案資源回收筒是空的。',
    deleted: '刪除時間', restore: '還原專案', purge: '永久刪除', confirmPurge: '確認永久刪除',
    warning: '永久刪除「{name}」及其歌曲、歌詞、版本、生成歷史和音訊？此操作無法復原。待處理的預扣點數將退回。',
    moved: '專案已移到資源回收筒。', restored: '專案已還原。', purged: '專案已永久刪除。',
    failed: '無法確認操作結果，請重新整理專案後再試。', changed: '專案已變更或無法使用，請重新整理專案以核對清單。',
    running: '請等待執行中的任務完成或先取消任務，再將專案移到資源回收筒。',
    previous: '上一頁已刪除專案', next: '下一頁已刪除專案',
  },
}
