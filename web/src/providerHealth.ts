import type { ProjectLanguage } from './projects'

export const providerHealthPath = '/api/providers/health'

type ProviderModel = { id: string, capability: 'music' | 'text' | 'image' }
export type ProviderHealth = {
  provider: 'mock'
  status: 'connected' | 'failed' | 'timeout'
  checked_at: string
  latency_ms: number
  retryable: boolean
  models: ProviderModel[]
}

export function isProviderHealth(data: unknown): data is ProviderHealth {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 6) return false
  const report = data as Partial<ProviderHealth>
  if (report.provider !== 'mock' || typeof report.retryable !== 'boolean' ||
    typeof report.latency_ms !== 'number' || !Number.isSafeInteger(report.latency_ms) || report.latency_ms < 0 ||
    typeof report.checked_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(report.checked_at) ||
    !Number.isFinite(Date.parse(report.checked_at)) || !Array.isArray(report.models)) return false
  if (report.status !== 'connected') {
    return report.models.length === 0 && (report.status === 'failed' || (report.status === 'timeout' && report.retryable))
  }
  if (report.retryable) return false
  const seen = new Set<string>()
  for (const model of report.models) {
    if (!model || typeof model !== 'object' || Object.keys(model).length !== 2 ||
      typeof model.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(model.id) ||
      seen.has(model.id) || !['music', 'text', 'image'].includes(model.capability)) return false
    seen.add(model.id)
  }
  return true
}

const en = {
  link: 'Settings', title: 'Provider settings', language: 'Page language', name: 'English',
  provider: 'Simulated provider', note: 'This check runs locally without an API key and uses no credits.',
  connection: 'Connection', latency: 'Latency', checked: 'Last checked', checking: 'Checking connection…',
  connected: 'Connected', failed: 'Connection failed', timeout: 'Check timed out',
  network: 'Could not read the provider status.', permanent: 'Check the provider configuration before checking again.',
  refresh: 'Check again', retry: 'Retry check', catalog: 'Model catalog', empty: 'No models are available.',
  unavailable: 'The model catalog is unavailable until a check succeeds.',
  music: 'Music preview', text: 'Text generation', image: 'Image generation',
}

export const providerHealthCopy = {
  en,
  'zh-CN': {
    link: '设置', title: '供应商设置', language: '页面语言', name: '简体中文',
    provider: '模拟供应商', note: '检查在本地运行，无需 API 密钥，不消耗积分。',
    connection: '连接状态', latency: '延迟', checked: '最近检查时间', checking: '正在检查连接…',
    connected: '已连接', failed: '连接失败', timeout: '检查超时',
    network: '无法读取供应商状态。', permanent: '请先核对供应商配置，再重新检查。',
    refresh: '重新检查', retry: '重试检查', catalog: '模型目录', empty: '暂无可用模型。',
    unavailable: '检查成功后才能查看模型目录。',
    music: '音乐试听', text: '文本生成', image: '图像生成',
  },
  'zh-TW': {
    link: '設定', title: '供應商設定', language: '頁面語言', name: '繁體中文',
    provider: '模擬供應商', note: '檢查在本機執行，無需 API 金鑰，不消耗積分。',
    connection: '連線狀態', latency: '延遲', checked: '最近檢查時間', checking: '正在檢查連線…',
    connected: '已連線', failed: '連線失敗', timeout: '檢查逾時',
    network: '無法讀取供應商狀態。', permanent: '請先核對供應商設定，再重新檢查。',
    refresh: '重新檢查', retry: '重試檢查', catalog: '模型目錄', empty: '暫無可用模型。',
    unavailable: '檢查成功後才能查看模型目錄。',
    music: '音樂試聽', text: '文字生成', image: '影像生成',
  },
} satisfies Record<ProjectLanguage, typeof en>
