import type { Generation, GenerationHistoryLanguage } from './generations'
import type { RequestApi } from './WorkspaceApi'

export type SelectionAction = 'retry' | 'cancel'
type Outcome = 'ready' | 'unavailable' | 'superseded' | 'unsettled' | 'insufficient' | 'changed' |
  'failed' | 'retried' | 'cancelled'
export type JobSelection = {
  action: SelectionAction, queue_version: number, job_ids: string[], confirmed_credits?: number[],
}
export type JobReceipt = {
  action: SelectionAction, preview: boolean, queue_version: number,
  items: { job_id: string, credits: number, status: Outcome, replacement_id?: string }[],
}

export function selectionAction(status: Generation['status']): SelectionAction | undefined {
  if (status === 'failed') return 'retry'
  if (status === 'queued' || status === 'running') return 'cancel'
}

export const jobLimit = 50

export async function sendJobSelection(api: RequestApi, songId: string, input: JobSelection,
  existing: Set<string>, signal: AbortSignal): Promise<JobReceipt> {
  const { action, job_ids: ids, confirmed_credits: approved } = input
  const preview = approved === undefined
  const amount = (n: number) => Number.isSafeInteger(n) && n >= 0
  if (!ids.length || ids.length > jobLimit || new Set(ids).size !== ids.length ||
    !ids.every(id => existing.has(id)) || !amount(input.queue_version) ||
    (approved && (approved.length !== ids.length || !approved.every(amount) || !approved.some(n => n > 0)))) {
    throw new TypeError('Invalid generation selection')
  }
  const receipt = await api<JobReceipt>(`/api/songs/${songId}/generations/batch`, {
    method: 'POST', signal, body: JSON.stringify(input),
  })
  const invalid = new TypeError('Invalid generation batch receipt')
  if (!receipt || receipt.action !== action || receipt.preview !== preview ||
    !Array.isArray(receipt.items) || receipt.items.length !== ids.length) throw invalid

  const replacements = new Set<string>()
  let total = 0
  for (const [index, item] of receipt.items.entries()) {
    if (!item || item.job_id !== ids[index] || !amount(item.credits)) throw invalid
    const { status, replacement_id: next, credits } = item
    const success = preview ? 'ready' : action === 'retry' ? 'retried' : 'cancelled'
    if (status === success) {
      if (!credits || (approved && credits !== approved[index])) throw invalid
      total += credits
    } else {
      const skipped = status === 'unavailable' || status === 'unsettled' ||
        (action === 'retry' && (status === 'insufficient' || status === 'superseded')) ||
        (!preview && (status === 'changed' || status === 'failed'))
      if (!skipped || credits !== 0) throw invalid
    }
    if (status === 'retried') {
      if (typeof next !== 'string' || !/^[a-z0-9_-]+$/i.test(next) || existing.has(next) || replacements.has(next)) {
        throw invalid
      }
      replacements.add(next)
    } else if (next !== undefined) throw invalid
  }
  if (!amount(total) || !amount(receipt.queue_version) ||
    receipt.queue_version !== input.queue_version + Number(!preview && total > 0)) throw invalid
  return receipt
}

export const jobBatchCopy = {
  en: {
    title: 'Selected jobs', select: 'Select job', clear: 'Clear job selection',
    empty: 'No failed, queued or running jobs in this view.',
    hint: 'Select failed jobs to retry, or queued and running jobs to cancel. Up to 50 per batch.',
    limit: '50 jobs selected. Remove one to select another.',
    previewRetry: 'Preview selected retries', previewCancel: 'Preview selected cancellations',
    confirmRetry: 'Confirm selected retries', confirmCancel: 'Confirm selected cancellations',
    checking: 'Checking credit impact…', executing: 'Processing selected jobs…',
    reserve: 'Credits to reserve', refund: 'Credits to refund', reserved: 'Credits reserved', refunded: 'Credits refunded',
    review: 'Review every selected job, including those hidden by filters. Only ready jobs will run, in selection order.',
    stale: 'Jobs or queue changed. Review your selection and preview again.',
    error: 'Could not load the credit preview. Try again.',
    unknown: 'Could not verify the result. Check the refreshed history before trying again.',
    none: 'No selected jobs can proceed.', results: 'Batch results',
    ready: 'Ready', unavailable: 'Unavailable or no longer eligible', superseded: 'A later attempt exists',
    unsettled: 'Credit reservation or refund unverified', insufficient: 'Insufficient credits',
    changed: 'Credit impact changed', failed: 'Operation failed', retried: 'Retry queued', cancelled: 'Cancelled',
  },
  zh: {
    title: '已选任务', select: '选择任务', clear: '清空任务选择',
    empty: '当前结果中没有失败、排队中或生成中的任务。',
    hint: '选择失败任务重试，或选择排队中和生成中的任务取消。每批最多 50 项。',
    limit: '已选 50 项，请先移除一项再选择。',
    previewRetry: '预览所选重试', previewCancel: '预览所选取消',
    confirmRetry: '确认重试所选任务', confirmCancel: '确认取消所选任务',
    checking: '正在核对积分影响…', executing: '正在处理所选任务…',
    reserve: '预计冻结积分', refund: '预计退还积分', reserved: '已冻结积分', refunded: '已退还积分',
    review: '请核对所有已选任务，包括筛选隐藏的任务。仅按选择顺序执行可处理项。',
    stale: '任务或队列已变化。请核对选择并重新预览。',
    error: '无法预览积分影响，请重试。',
    unknown: '无法确认执行结果。请先检查刷新后的历史记录再重试。',
    none: '没有可处理的已选任务。', results: '批量处理结果',
    ready: '可处理', unavailable: '不可用或状态已变更', superseded: '已有更新的尝试',
    unsettled: '冻结或退款未核实', insufficient: '可用积分不足',
    changed: '积分影响已变化', failed: '操作失败', retried: '重试已排队', cancelled: '已取消',
  },
  'zh-Hant': {
    title: '已選任務', select: '選取任務', clear: '清空任務選取',
    empty: '目前結果中沒有失敗、排隊中或生成中的任務。',
    hint: '選取失敗任務重試，或選取排隊中和生成中的任務取消。每批最多 50 項。',
    limit: '已選 50 項，請先移除一項再選取。',
    previewRetry: '預覽所選重試', previewCancel: '預覽所選取消',
    confirmRetry: '確認重試所選任務', confirmCancel: '確認取消所選任務',
    checking: '正在核對積分影響…', executing: '正在處理所選任務…',
    reserve: '預計凍結積分', refund: '預計退還積分', reserved: '已凍結積分', refunded: '已退還積分',
    review: '請核對所有已選任務，包括篩選隱藏的任務。僅依選取順序執行可處理項目。',
    stale: '任務或佇列已變更。請核對選取項目並重新預覽。',
    error: '無法預覽積分影響，請重試。',
    unknown: '無法確認執行結果。請先檢查重新整理後的歷史記錄再重試。',
    none: '沒有可處理的已選任務。', results: '批次處理結果',
    ready: '可處理', unavailable: '無法使用或狀態已變更', superseded: '已有較新的嘗試',
    unsettled: '凍結或退款未核實', insufficient: '可用積分不足',
    changed: '積分影響已變更', failed: '操作失敗', retried: '重試已排隊', cancelled: '已取消',
  },
} satisfies Record<GenerationHistoryLanguage, Record<Outcome, string> & Record<string, string>>
