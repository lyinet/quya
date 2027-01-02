import type { VersionLanguage } from './versions'

export interface LyricLine {
  lyric_revision: number
  section: number
  line: number
}

export interface VersionComment {
  id: string
  body: string
  created_at: string
  edited: boolean
}

export interface CommentThread {
  comment: VersionComment
  anchor: { position: LyricLine, quote: string } | null
  resolved: boolean
  replies: VersionComment[]
}

export interface Discussion {
  version_id: string
  revision: number
  lyric_revision: number
  sections: string[]
  threads: CommentThread[]
}

export type CommentAction =
  | { kind: 'add', body: string, line: LyricLine | null }
  | { kind: 'edit', id: string, body: string }
  | { kind: 'reply', thread_id: string, body: string }
  | { kind: 'delete', id: string }
  | { kind: 'resolve', thread_id: string, resolved: boolean }

export function savedLines(d: Discussion) {
  return d.sections.flatMap((text, index) => text.split(/\r?\n/).flatMap((quote, line) =>
    quote.trim() ? [{ quote, position: { lyric_revision: d.lyric_revision, section: index + 1, line: line + 1 } }] : []))
}

export function validComment(body: string) {
  return typeof body === 'string' && !!body.trim() && !body.includes('\0') && [...body.trim()].length <= 2000
}

function natural(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

export function validMessage(m: VersionComment, ids: Set<string>) {
  if (!m || typeof m.id !== 'string' || !m.id || ids.has(m.id) || !validComment(m.body) ||
      typeof m.edited !== 'boolean' || typeof m.created_at !== 'string' ||
      !Number.isFinite(Date.parse(m.created_at))) return false
  ids.add(m.id)
  return true
}

export function validDiscussion(value: unknown, id: string): value is Discussion {
  const d = value as Discussion
  if (d?.version_id !== id || !natural(d.revision) || !natural(d.lyric_revision) ||
      !Array.isArray(d.sections) || !d.sections.every(text => typeof text === 'string') ||
      (!d.lyric_revision && d.sections.length) || !Array.isArray(d.threads)) return false
  const ids = new Set<string>()
  const message = (m: VersionComment) => validMessage(m, ids)
  return d.threads.every(t => {
    if (!t || typeof t.resolved !== 'boolean' || !message(t.comment) ||
        !Array.isArray(t.replies) || !t.replies.every(message)) return false
    if (t.anchor === null) return true
    const p = t.anchor?.position
    if (!p || ![p.section, p.line, p.lyric_revision].every(n => natural(n) && n > 0) ||
        p.lyric_revision > d.lyric_revision || typeof t.anchor.quote !== 'string' || !t.anchor.quote.trim()) return false
    // A historical quotation is independent of the current section order.
    return p.lyric_revision !== d.lyric_revision ||
      d.sections[p.section - 1]?.split(/\r?\n/)[p.line - 1] === t.anchor.quote
  }) && ids.size <= 500
}

export function unresolved(d: Discussion) {
  return d.threads.filter(t => !t.resolved).length
}

const en = {
  title: 'Discussion', unresolved: 'Unresolved comments', close: 'Close discussion', reload: 'Reload discussion',
  loading: 'Loading discussion…', saving: 'Saving comment…', failed: 'Could not load the discussion.',
  writeFailed: 'Change unconfirmed. Reload to check the saved discussion.', retry: 'Retry',
  changed: 'The discussion or lyrics changed. Copy your text before reloading.',
  full: 'This version has 500 messages. Delete a message before adding another.',
  empty: 'No comments yet.', target: 'Comment on', whole: 'Whole version', line: 'Lyric line',
  saved: 'Saved lyrics', revision: 'Revision', older: 'Earlier revision',
  reselect: 'Choose the target again. The lyric revision changed.',
  stale: 'The saved lyrics changed. Reload to select a line.',
  comment: 'New comment', add: 'Add comment', reply: 'Reply', send: 'Post reply',
  edit: 'Edit', editText: 'Edit message', save: 'Save changes', edited: 'Edited',
  remove: 'Delete', confirm: 'Confirm deletion', deleteThread: 'Delete this comment and all replies?',
  deleteReply: 'Delete this reply?', cancel: 'Cancel', limit: 'Use 1–2,000 characters.',
  resolve: 'Resolve', reopen: 'Reopen', resolved: 'Resolved', open: 'Open',
}

export const discussionCopy: Record<VersionLanguage, typeof en> = {
  en,
  zh: {
    title: '批注与讨论', unresolved: '未解决批注', close: '关闭讨论', reload: '重新加载讨论',
    loading: '正在加载讨论…', saving: '正在保存批注…', failed: '无法加载讨论。',
    writeFailed: '未能确认更改，请重新加载核对已保存的讨论。', retry: '重试',
    changed: '讨论或歌词已变更，请先复制输入的文字再重新加载。',
    full: '此版本已有 500 条消息，请先删除一条再添加。',
    empty: '还没有批注。', target: '批注位置', whole: '整个版本', line: '歌词行',
    saved: '已保存歌词', revision: '修订', older: '历史修订',
    reselect: '歌词修订已更新，请重新选择批注位置。',
    stale: '已保存歌词发生变化，请重新加载后选择歌词行。',
    comment: '新批注', add: '添加批注', reply: '回复', send: '发送回复',
    edit: '编辑', editText: '编辑消息', save: '保存修改', edited: '已编辑',
    remove: '删除', confirm: '确认删除', deleteThread: '删除此批注及全部回复？',
    deleteReply: '删除此回复？', cancel: '取消', limit: '请输入 1 至 2000 个字符。',
    resolve: '标记已解决', reopen: '重开', resolved: '已解决', open: '未解决',
  },
  'zh-Hant': {
    title: '批註與討論', unresolved: '未解決批註', close: '關閉討論', reload: '重新載入討論',
    loading: '正在載入討論…', saving: '正在儲存批註…', failed: '無法載入討論。',
    writeFailed: '無法確認變更，請重新載入並核對已儲存的討論。', retry: '重試',
    changed: '討論或歌詞已變更，請先複製輸入的文字再重新載入。',
    full: '此版本已有 500 則訊息，請先刪除一則再新增。',
    empty: '尚無批註。', target: '批註位置', whole: '整個版本', line: '歌詞行',
    saved: '已儲存歌詞', revision: '修訂', older: '歷史修訂',
    reselect: '歌詞修訂已更新，請重新選取批註位置。',
    stale: '已儲存歌詞發生變化，請重新載入後選取歌詞行。',
    comment: '新增批註內容', add: '新增批註', reply: '回覆', send: '送出回覆',
    edit: '編輯', editText: '編輯訊息', save: '儲存變更', edited: '已編輯',
    remove: '刪除', confirm: '確認刪除', deleteThread: '刪除此批註及全部回覆？',
    deleteReply: '刪除此回覆？', cancel: '取消', limit: '請輸入 1 至 2000 個字元。',
    resolve: '標記為已解決', reopen: '重新開啟', resolved: '已解決', open: '未解決',
  },
}
