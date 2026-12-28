export function isQuyaHealthy(data: unknown): boolean {
  return (
    typeof data === 'object' && data !== null &&
    'status' in data && data.status === 'ok' &&
    'service' in data && data.service === 'quya-server' &&
    'version' in data && typeof data.version === 'string' && data.version.trim() !== ''
  )
}
