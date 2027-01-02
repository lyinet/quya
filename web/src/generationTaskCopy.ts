import type { GenerationHistoryLanguage } from './generations'

const en = {
  title: 'Generation task center', tasks: 'Tasks for this draft', empty: 'No tasks for this draft yet.',
  hint: 'Attach one result per saved snapshot. Undo keeps the generated version and audio.',
  attach: 'Attach result', undo: 'Undo attachment', attached: 'Attached', occupied: 'Already attached',
  unavailable: 'Source snapshot unavailable', pending: 'Updating attachment…',
  conflict: 'Another result is attached. Undo that attachment before choosing a different version.',
  unconfirmed: 'Could not confirm the attachment. Refresh the task list before trying again.',
  refresh: 'Refresh tasks', saveGenerate: 'Save and generate',
  savedOnly: 'Draft saved. Submission could not be confirmed. Check the task list before retrying.',
}

export const generationTaskCopy = {
  en,
  zh: {
    title: '生成任务中心', tasks: '本草稿的任务', empty: '本草稿还没有生成任务。',
    hint: '每个已保存的快照可挂载一个结果。撤销挂载会保留生成版本和音频。',
    attach: '挂载结果', undo: '撤销挂载', attached: '已挂载', occupied: '已挂载其他版本',
    unavailable: '来源快照不可用', pending: '正在更新挂载…',
    conflict: '此快照已挂载其他结果。请先撤销该挂载，再选择其他版本。',
    unconfirmed: '无法确认挂载状态。请刷新任务列表后再试。',
    refresh: '刷新任务', saveGenerate: '保存并生成',
    savedOnly: '草稿已保存，无法确认任务是否已提交。请先查看任务列表再重试。',
  },
  'zh-Hant': {
    title: '生成任務中心', tasks: '本草稿的任務', empty: '本草稿還沒有生成任務。',
    hint: '每個已儲存的快照可掛載一個結果。復原掛載會保留產生的版本與音訊。',
    attach: '掛載結果', undo: '復原掛載', attached: '已掛載', occupied: '已掛載其他版本',
    unavailable: '來源快照無法使用', pending: '正在更新掛載…',
    conflict: '此快照已掛載其他結果。請先復原該掛載，再選擇其他版本。',
    unconfirmed: '無法確認掛載狀態。請重新整理任務清單後再試。',
    refresh: '重新整理任務', saveGenerate: '儲存並生成',
    savedOnly: '草稿已儲存，無法確認任務是否已提交。請先查看任務清單再重試。',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>
