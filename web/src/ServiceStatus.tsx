import { useText } from './locale'
import { useEffect, useState } from 'react'
import { isQuyaHealthy } from './health'

const english = { checking: 'Connecting', online: 'Online', offline: 'Offline' }
const labels = {
  checking: '连接中',
  online: '服务在线',
  offline: '连接失败',
}

export function ServiceStatus() {
  const t = useText()
  const [status, setStatus] = useState<keyof typeof labels>('checking')

  useEffect(() => {
    if (status !== 'checking') return

    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
      setStatus('offline')
    }, 5000)

    async function check() {
      try {
        const response = await fetch('/api/health', {
          signal: controller.signal,
          cache: 'no-store',
        })
        const data: unknown = response.ok ? await response.json() : null
        if (!controller.signal.aborted) {
          setStatus(isQuyaHealthy(data) ? 'online' : 'offline')
        }
      } catch {
        if (!controller.signal.aborted) setStatus('offline')
      } finally {
        window.clearTimeout(timeout)
      }
    }

    void check()
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [status])

  return (
    <div className="flex items-center gap-2.5 text-sm" role="status">
      <span className={`indicator ${status}`} aria-hidden="true" />
      {t(english[status], labels[status])}
      {status === 'offline' && (
        <button className="underline underline-offset-4" onClick={() => setStatus('checking')}>{t('Retry', '重试')}</button>
      )}
    </div>
  )
}
