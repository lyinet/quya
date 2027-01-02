import { generationStatuses } from './generations'
import type { ProjectLanguage } from './projects'

export const providerDrillPath = '/api/providers/drill'
export type DrillAction = 'check' | 'timeout' | 'http503' | 'undo'
type Probe = { status: 'healthy' | 'timeout' | 'http503', latency_ms: number }
type DrillRecord = {
  action: DrillAction
  checked_at: string
  primary: Probe
  standby: Probe
  active: 'mock_a' | 'mock_b'
}
type DrillTask = {
  id: string
  status: typeof generationStatuses[number]
  progress_percent: number
  provider: 'mock_a' | 'mock_b' | 'mock_c' | null
}
export type DrillReport = { revision: number, records: DrillRecord[], tasks: DrillTask[] }

function probe(value: Probe) {
  return value && Object.keys(value).length === 2 &&
    ['healthy', 'timeout', 'http503'].includes(value.status) &&
    Number.isSafeInteger(value.latency_ms) && value.latency_ms >= 0
}

function validRecord(record: DrillRecord, previous?: DrillRecord) {
  if (!record || Object.keys(record).length !== 5 ||
    !probe(record.primary) || !probe(record.standby) || record.standby.status !== 'healthy' ||
    typeof record.checked_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(record.checked_at) ||
    !Number.isFinite(Date.parse(record.checked_at))) return false
  const status = record.primary.status
  if (record.active !== (status === 'healthy' ? 'mock_a' : 'mock_b')) return false
  switch (record.action) {
    case 'undo': return status === 'healthy' && (!previous || previous.active === 'mock_b')
    case 'check': return !previous || status === previous.primary?.status
    case 'timeout':
    case 'http503': return status === record.action && (!previous || previous.active === 'mock_a')
    default: return false
  }
}

function validTask(task: DrillTask) {
  if (!task || Object.keys(task).length !== 4 ||
    typeof task.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(task.id) ||
    !generationStatuses.includes(task.status)) return false
  if (task.status === 'succeeded') {
    return task.progress_percent === 100 && (task.provider === null || ['mock_a', 'mock_b', 'mock_c'].includes(task.provider))
  }
  return task.provider === null && (task.status === 'running'
    ? [10, 25, 60, 90].includes(task.progress_percent) : task.progress_percent === 0)
}

export function isDrillReport(value: unknown, previous?: DrillReport, action?: DrillAction): value is DrillReport {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false
  const { revision, records, tasks } = value as DrillReport
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(records) ||
    records.length !== Math.min(revision, 20) || !records.every((item, i) => validRecord(item, records[i + 1])) ||
    !Array.isArray(tasks) || tasks.length > 8 || !tasks.every(validTask) ||
    new Set(tasks.map(task => task.id)).size !== tasks.length) return false
  if (!action) return !previous || revision >= previous.revision
  return records[0]?.action === action && (!previous || revision === previous.revision + 1)
}

const en = {
  title: 'Provider failover drill', check: 'Run health checks', refresh: 'Refresh drill',
  scope: 'Local simulation for this account. A primary failure switches ordinary previews to the standby until you undo it. Checks use no credits.',
  timing: 'Queued and running tasks keep their IDs and credit holds. Previews already dispatched finish on their current provider. Automatic recovery tests keep their own routes.',
  primary: 'Primary', standby: 'Standby', active: 'Active provider', healthy: 'Healthy',
  timeout: 'Timed out', http503: 'HTTP 503 · Service unavailable', reason: 'Failure reason',
  injectTimeout: 'Simulate timeout', inject503: 'Simulate HTTP 503', undo: 'Undo switch',
  checking: 'Updating drill…', history: 'Drill history', checked: 'Health check', restored: 'Primary restored',
  switched: 'Switched to standby', tasks: 'Recent preview tasks', empty: 'No ordinary previews yet.',
  queued: 'Queued', running: 'Running', succeeded: 'Completed', cancelled: 'Cancelled', failed: 'Failed',
  error: 'Could not confirm the route. Refresh the drill to check the latest result.',
  conflict: 'The drill changed. Refresh before switching again.',
}
export const providerDrillCopy = {
  en,
  'zh-CN': {
    title: '供应商故障切换演练台', check: '运行健康检查', refresh: '刷新演练',
    scope: '仅在本账户内进行本地模拟。主供应商故障后，普通试听自动切换到备用供应商，直到撤销。检查不消耗积分。',
    timing: '排队中和运行中的任务保留原编号和预留积分。已派发的试听由当前供应商完成。自动恢复测试保留独立路线。',
    primary: '主供应商', standby: '备用供应商', active: '当前供应商', healthy: '健康',
    timeout: '请求超时', http503: 'HTTP 503 · 服务不可用', reason: '失败原因',
    injectTimeout: '模拟超时', inject503: '模拟 HTTP 503', undo: '撤销切换',
    checking: '正在更新演练…', history: '演练记录', checked: '健康检查', restored: '已恢复主供应商',
    switched: '已切换到备用供应商', tasks: '最近的试听任务', empty: '暂无普通试听任务。',
    queued: '排队中', running: '运行中', succeeded: '已完成', cancelled: '已取消', failed: '失败',
    error: '无法确认当前路线，请刷新演练查看最新结果。', conflict: '演练状态已变化，请刷新后再切换。',
  },
  'zh-TW': {
    title: '供應商故障切換演練台', check: '執行健康檢查', refresh: '重新整理演練',
    scope: '僅在本帳號內進行本機模擬。主要供應商故障後，普通試聽自動切換到備用供應商，直到復原。檢查不消耗點數。',
    timing: '排隊中和執行中的任務保留原編號和預留點數。已派發的試聽由目前供應商完成。自動復原測試保留獨立路線。',
    primary: '主要供應商', standby: '備用供應商', active: '目前供應商', healthy: '健康',
    timeout: '請求逾時', http503: 'HTTP 503 · 服務無法使用', reason: '失敗原因',
    injectTimeout: '模擬逾時', inject503: '模擬 HTTP 503', undo: '復原切換',
    checking: '正在更新演練…', history: '演練記錄', checked: '健康檢查', restored: '已復原主要供應商',
    switched: '已切換到備用供應商', tasks: '最近的試聽任務', empty: '暫無普通試聽任務。',
    queued: '排隊中', running: '執行中', succeeded: '已完成', cancelled: '已取消', failed: '失敗',
    error: '無法確認目前路線，請重新整理演練查看最新結果。', conflict: '演練狀態已變更，請重新整理後再切換。',
  },
} satisfies Record<ProjectLanguage, typeof en>
