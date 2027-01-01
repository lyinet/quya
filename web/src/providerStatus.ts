export const providerStatusPath = '/api/providers/status'

const registeredProviders = [
  { id: 'mock', status: 'available', enabled: true },
  { id: 'live', status: 'unconfigured', enabled: false },
] as const

export type ProviderStatusResponse = {
  revision: number
  providers: readonly (typeof registeredProviders)[number][]
}

export const localProviderStatus: ProviderStatusResponse = {
  revision: 0,
  providers: registeredProviders,
}

export const providerStatusCopy = {
  en: {
    heading: 'Providers', checking: 'Checking provider status…',
    degraded: 'Provider status is unavailable. Simulated generation remains available.',
    provider: { mock: 'Simulated provider', live: 'Live provider' },
    available: 'Available', unconfigured: 'Not configured', disabled: 'Disabled',
  },
  zh: {
    heading: '供应商', checking: '正在检查供应商状态…',
    degraded: '供应商状态暂时不可用，仍可使用模拟生成。',
    provider: { mock: '模拟供应商', live: '真实供应商' },
    available: '可用', unconfigured: '未配置', disabled: '未启用',
  },
  'zh-Hant': {
    heading: '供應商', checking: '正在檢查供應商狀態…',
    degraded: '供應商狀態暫時無法使用，仍可使用模擬生成。',
    provider: { mock: '模擬供應商', live: '真實供應商' },
    available: '可用', unconfigured: '未設定', disabled: '未啟用',
  },
} as const

export function isProviderStatusResponse(value: unknown): value is ProviderStatusResponse {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
    !('revision' in value) || typeof value.revision !== 'number' ||
    !Number.isSafeInteger(value.revision) || value.revision < 0 ||
    !('providers' in value) || !Array.isArray(value.providers)) return false

  const providers = value.providers
  return providers.length === registeredProviders.length && registeredProviders.every(expected =>
    providers.some(item => item && typeof item === 'object' && Object.keys(item).length === 3 &&
      item.id === expected.id && item.status === expected.status && item.enabled === expected.enabled))
}

// An invalid response needs a warning. An older valid response leaves the panel unchanged.
export function acceptProviderStatus(current: ProviderStatusResponse | undefined, next: unknown) {
  if (!isProviderStatusResponse(next)) return undefined
  return current && next.revision < current.revision ? current : next
}
