import { previewNotice, previewRecovery, recoveryScenarios } from './generations'
import type { GenerationHistoryLanguage, Progress, RecoveryScenario } from './generations'
import './previewRecovery.css'

const en = {
  title: 'Test automatic recovery',
  note: 'Runs one simulated preview. All attempts share one 5-credit hold. A failed preview costs nothing.',
  retry_once: 'Simulate a retry', failover: 'Simulate failover', exhaust: 'Simulate repeated outages',
  mock_a: 'Mock A', mock_b: 'Mock B', mock_c: 'Mock C', attempt: 'Attempt',
  retry: 'Automatic retry', switch: 'Provider failover', wait: 'Backoff {n} s',
  active: 'Generating', retrying: 'Retry in progress', backup: 'Using backup provider',
  ended: 'Automatic retries exhausted', permanent: 'No automatic retry for this error',
  recovered: 'Recovered successfully', success: 'Completed',
}
const translations = {
  en,
  zh: {
    title: '测试自动恢复',
    note: '生成一次模拟试听。所有尝试共用一笔 5 积分预留，最终失败不扣费。',
    retry_once: '模拟自动重试', failover: '模拟供应商故障转移', exhaust: '模拟连续故障',
    mock_a: '模拟 A', mock_b: '模拟 B', mock_c: '模拟 C', attempt: '尝试',
    retry: '自动重试', switch: '供应商故障转移', wait: '退避 {n} 秒',
    active: '正在生成', retrying: '正在重试', backup: '正在使用备用供应商',
    ended: '已用尽自动重试次数', permanent: '此错误不会自动重试',
    recovered: '已恢复并生成成功', success: '已完成',
  },
  'zh-Hant': {
    title: '測試自動復原',
    note: '產生一次模擬試聽。所有嘗試共用一筆 5 點積分預留，最終失敗不扣點。',
    retry_once: '模擬自動重試', failover: '模擬供應商故障轉移', exhaust: '模擬連續故障',
    mock_a: '模擬 A', mock_b: '模擬 B', mock_c: '模擬 C', attempt: '嘗試',
    retry: '自動重試', switch: '供應商故障轉移', wait: '退避 {n} 秒',
    active: '正在產生', retrying: '正在重試', backup: '正在使用備用供應商',
    ended: '已用盡自動重試次數', permanent: '此錯誤不會自動重試',
    recovered: '已復原並產生成功', success: '已完成',
  },
} satisfies Record<GenerationHistoryLanguage, typeof en>

export function RecoveryControls({ lang, disabled, submit }: {
  lang: GenerationHistoryLanguage, disabled: boolean, submit: (scenario: RecoveryScenario) => void
}) {
  const copy = translations[lang]
  return <details className="recovery-controls">
    <summary>{copy.title}</summary>
    <p>{copy.note}</p>
    {recoveryScenarios.map(scenario =>
      <button key={scenario} type="button" className="secondary-button" disabled={disabled}
        onClick={() => submit(scenario)}>{copy[scenario]}</button>)}
  </details>
}

export function RecoveryNotice({ event, lang, showReason = false }: {
  event: Progress, lang: GenerationHistoryLanguage, showReason?: boolean
}) {
  const recovery = previewRecovery(event)
  if (!recovery) return null
  const { provider, next_provider: next, retryable, backoff_seconds: wait, max_attempts: limit } = recovery
  const copy = translations[lang]
  const switching = next && next !== provider
  const titles = {
    queued: switching ? copy.switch : copy.retry,
    running: provider !== 'mock_a' ? copy.backup : event.attempts > 1 ? copy.retrying : copy.active,
    failed: retryable ? copy.ended : copy.permanent,
    succeeded: event.attempts > 1 ? copy.recovered : copy.success,
    cancelled: '',
  }
  const reason = showReason && previewNotice({ mock: true, mock_reason: null, error_code: event.error_code }, lang).error
  return <div className="recovery-notice" lang={lang} data-status={event.status}>
    <strong>{titles[event.status]}</strong>
    <span>{copy[provider]}{switching && ` → ${copy[next]}`}</span>
    <span>{copy.attempt} {event.attempts}/{limit}{wait > 0 && ` · ${copy.wait.replace('{n}', String(wait))}`}</span>
    {reason && <span>{reason}</span>}
  </div>
}
