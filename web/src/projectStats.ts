export const jobStates = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const
export const metrics = ['song_count', 'version_count', 'job_count', 'credits_spent', 'credits_returned'] as const
export type ProjectStats = Record<typeof jobStates[number] | typeof metrics[number], number> & {
  project_id: string
  last_activity_at: string
}

export function validStats(value: unknown, projectId: string): value is ProjectStats {
  if (!value || typeof value !== 'object') return false
  const stats = value as ProjectStats
  return stats.project_id === projectId && typeof stats.last_activity_at === 'string'
    && Number.isFinite(Date.parse(stats.last_activity_at))
    && [...jobStates, ...metrics].every(key => Number.isSafeInteger(stats[key]) && stats[key] >= 0)
    && jobStates.reduce((sum, key) => sum + stats[key], 0) === stats.job_count
    && (stats.song_count > 0 || (stats.version_count === 0 && stats.job_count === 0))
    && (stats.job_count > 0 || (stats.credits_spent === 0 && stats.credits_returned === 0))
}

export const statsCopy = {
  en: {
    stats: 'Project statistics', details: 'Project details', open: 'View statistics', close: 'Close statistics',
    closeDetails: 'Close details', refresh: 'Refresh statistics', retry: 'Retry', loading: 'Loading statistics…',
    readError: 'Could not verify the statistics. Reload to check the latest totals.',
    detailError: 'This project could not be opened.', loadingDetails: 'Loading project details…',
    empty: 'This project has no songs yet. Save a draft here to get started.',
    noJobs: 'No generation jobs for this project yet.', created: 'Created', songList: 'Songs in this project',
    song_count: 'Songs', version_count: 'Versions', job_count: 'Generation jobs',
    credits_spent: 'Credits spent', credits_returned: 'Credits returned', activity: 'Last activity',
    queued: 'Queued', running: 'Running', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled',
    note: 'Pending holds are excluded. Refunds for cancelled jobs count only as returned credits.',
    previous: 'Previous projects', next: 'Next projects', previousSongs: 'Previous songs', nextSongs: 'Next songs',
  },
  'zh-CN': {
    stats: '项目统计', details: '项目详情', open: '查看统计', close: '关闭统计',
    closeDetails: '关闭详情', refresh: '刷新统计', retry: '重试', loading: '正在读取统计…',
    readError: '无法核对统计数据，请重新加载以查看最新汇总。',
    detailError: '无法打开此项目。', loadingDetails: '正在读取项目详情…',
    empty: '此项目还没有歌曲。保存一份草稿即可开始。',
    noJobs: '此项目还没有生成任务。', created: '创建时间', songList: '项目歌曲',
    song_count: '歌曲数', version_count: '版本数', job_count: '生成任务数',
    credits_spent: '消耗积分', credits_returned: '退还积分', activity: '最近活动',
    queued: '排队中', running: '运行中', succeeded: '已成功', failed: '已失败', cancelled: '已取消',
    note: '未结算的预扣不计入统计。取消任务的退款只计入退还积分。',
    previous: '上一页项目', next: '下一页项目', previousSongs: '上一页歌曲', nextSongs: '下一页歌曲',
  },
  'zh-TW': {
    stats: '專案統計', details: '專案詳情', open: '查看統計', close: '關閉統計',
    closeDetails: '關閉詳情', refresh: '重新整理統計', retry: '重試', loading: '正在載入統計…',
    readError: '無法核對統計資料，請重新載入以查看最新總計。',
    detailError: '無法開啟此專案。', loadingDetails: '正在載入專案詳情…',
    empty: '此專案還沒有歌曲。儲存一份草稿即可開始。',
    noJobs: '此專案還沒有生成任務。', created: '建立時間', songList: '專案歌曲',
    song_count: '歌曲數', version_count: '版本數', job_count: '生成任務數',
    credits_spent: '消耗點數', credits_returned: '退還點數', activity: '最近活動',
    queued: '排隊中', running: '執行中', succeeded: '已成功', failed: '已失敗', cancelled: '已取消',
    note: '未結算的預扣不列入統計。取消任務的退款只計入退還點數。',
    previous: '上一頁專案', next: '下一頁專案', previousSongs: '上一頁歌曲', nextSongs: '下一頁歌曲',
  },
} as const
