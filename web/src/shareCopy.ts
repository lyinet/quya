export const shareLanguages = ['en', 'zh', 'zh-Hant'] as const
export type ShareLanguage = typeof shareLanguages[number]
export const shareCopy = {
  en: {
    language: 'Language', project: 'Share project', version: 'Share version', close: 'Close sharing',
    projectScope: 'Anyone with the link can read all saved versions in this project, including future changes.',
    versionScope: 'Anyone with the link can read this version, including future saved changes.',
    privacy: 'Check the titles and lyrics for personal details before sharing. Moving the project to trash revokes its links.',
    duration: 'Link expires in', hour: '1 hour', day: '1 day', week: '7 days', month: '30 days',
    create: 'Create read-only link', once: 'Copy this link now. It will not be shown again after you close this panel.',
    link: 'Read-only link', copy: 'Copy link', copied: 'Copied', manual: 'Select the link to copy it manually.',
    active: 'Active links', empty: 'No active links.', created: 'Created', expires: 'Expires', revoke: 'Revoke',
    revoked: 'Link revoked.', failed: 'Could not update sharing. Try again.', retry: 'Retry',
    loading: 'Loading…', unavailable: 'This link is invalid, expired or revoked.',
    offline: 'Could not verify this link. Reload the page to try again.',
    title: 'Shared lyrics', readOnly: 'Read only', release: 'Release', revision: 'Revision',
    noLyrics: 'No saved lyrics.', noVersions: 'No saved versions.',
  },
  zh: {
    language: '语言', project: '分享项目', version: '分享版本', close: '关闭分享',
    projectScope: '持有链接的人可查看此项目的全部已保存版本，包括后续新增和修改的内容。',
    versionScope: '持有链接的人可查看此版本，包括后续保存的修改。',
    privacy: '分享前请检查标题和歌词中的个人信息。将项目移入回收站会撤销其全部链接。',
    duration: '链接有效期', hour: '1 小时', day: '1 天', week: '7 天', month: '30 天',
    create: '生成只读链接', once: '请立即复制此链接。关闭面板后将无法再次查看完整链接。',
    link: '只读链接', copy: '复制链接', copied: '已复制', manual: '请选择链接并手动复制。',
    active: '有效链接', empty: '暂无有效链接。', created: '创建于', expires: '过期于', revoke: '撤销',
    revoked: '链接已撤销。', failed: '无法更新分享，请重试。', retry: '重试',
    loading: '加载中…', unavailable: '链接无效、已过期或已撤销。',
    offline: '无法验证链接，请刷新页面重试。',
    title: '分享的歌词', readOnly: '只读', release: '正式版', revision: '修订',
    noLyrics: '暂无已保存的歌词。', noVersions: '暂无已保存的版本。',
  },
  'zh-Hant': {
    language: '語言', project: '分享專案', version: '分享版本', close: '關閉分享',
    projectScope: '持有連結的人可查看此專案的全部已儲存版本，包括後續新增和修改的內容。',
    versionScope: '持有連結的人可查看此版本，包括後續儲存的修改。',
    privacy: '分享前請檢查標題和歌詞中的個人資訊。將專案移入資源回收筒會撤銷其全部連結。',
    duration: '連結有效期', hour: '1 小時', day: '1 天', week: '7 天', month: '30 天',
    create: '產生唯讀連結', once: '請立即複製此連結。關閉面板後將無法再次查看完整連結。',
    link: '唯讀連結', copy: '複製連結', copied: '已複製', manual: '請選取連結並手動複製。',
    active: '有效連結', empty: '目前沒有有效連結。', created: '建立於', expires: '到期於', revoke: '撤銷',
    revoked: '連結已撤銷。', failed: '無法更新分享，請重試。', retry: '重試',
    loading: '載入中…', unavailable: '連結無效、已過期或已撤銷。',
    offline: '無法驗證連結，請重新整理頁面再試。',
    title: '分享的歌詞', readOnly: '唯讀', release: '正式版', revision: '修訂',
    noLyrics: '目前沒有已儲存的歌詞。', noVersions: '目前沒有已儲存的版本。',
  },
}

export function validShareToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}
