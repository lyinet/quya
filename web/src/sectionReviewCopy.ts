import type { GenerationHistoryLanguage } from './generations'

const en = {
  title: 'Section comments', removed: 'Removed sections', close: 'Close comments',
  hint: 'Saving a removal moves the comments and replies to Removed sections. Copies start without comments.',
  detached: 'The original section was removed or could no longer be matched. Its saved text and replies remain here.',
  dirty: 'Save your changes to review sections.', filter: 'Filter comments', all: 'All', open: 'Unresolved',
  resolved: 'Resolved', empty: 'No comments in this view.', add: 'Add comment', new: 'New section comment',
  reply: 'Reply', send: 'Post reply', cancel: 'Cancel reply', resolve: 'Resolve', reopen: 'Reopen',
  original: 'Original section', refresh: 'Refresh comments', pending: 'Updating comments…',
  failed: 'Could not confirm the review. Refresh to check what was saved.',
  changed: 'The draft or comments changed. Refresh comments or reopen the latest draft.',
  limit: 'Use 1–2,000 characters.', full: 'This draft has reached the limit of 500 messages.',
}

export const reviewCopy = {
  en,
  zh: {
    title: '段落批注', removed: '已移除段落', close: '关闭批注',
    hint: '删除段落并保存后，批注和回复会移至“已移除段落”。复制段落时不复制批注。',
    detached: '原段落已移除或无法确定对应段落。原文和回复保留在这里。',
    dirty: '请先保存修改，再评审段落。', filter: '筛选批注', all: '全部', open: '未解决',
    resolved: '已解决', empty: '当前筛选下没有批注。', add: '添加批注', new: '新段落批注',
    reply: '回复', send: '发送回复', cancel: '取消回复', resolve: '标记已解决', reopen: '重开',
    original: '原段落', refresh: '刷新批注', pending: '正在更新批注…',
    failed: '无法确认评审结果，请刷新核对已保存的内容。',
    changed: '草稿或批注已变更，请刷新批注或重新打开最新草稿。',
    limit: '请输入 1 至 2000 个字符。', full: '此草稿已达到 500 条消息上限。',
  },
  'zh-Hant': {
    title: '段落批註', removed: '已移除段落', close: '關閉批註',
    hint: '刪除段落並儲存後，批註和回覆會移至「已移除段落」。複製段落時不複製批註。',
    detached: '原段落已移除或無法確認對應段落。原文和回覆會保留在這裡。',
    dirty: '請先儲存變更，再評審段落。', filter: '篩選批註', all: '全部', open: '未解決',
    resolved: '已解決', empty: '目前的篩選條件下沒有批註。', add: '新增批註', new: '新段落批註',
    reply: '回覆', send: '送出回覆', cancel: '取消回覆', resolve: '標記為已解決', reopen: '重新開啟',
    original: '原段落', refresh: '重新整理批註', pending: '正在更新批註…',
    failed: '無法確認評審結果，請重新整理以核對已儲存的內容。',
    changed: '草稿或批註已變更，請重新整理批註或重新開啟最新草稿。',
    limit: '請輸入 1 至 2000 個字元。', full: '此草稿已達 500 則訊息上限。',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>
