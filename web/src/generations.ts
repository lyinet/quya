import type { RequestApi } from './WorkspaceApi'
import type { Draft } from './drafts'

type Progress = {
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  attempts: number
}

export interface Generation extends Progress {
  id: string
  revision: number
  cost_credits: number
  version_id: string | null
  version_number: number | null
  audio_url: string | null
}

export function generationPayload(draft: Pick<Draft, 'id' | 'revision'>, previous?: Generation) {
  return {
    draft_id: draft.id,
    revision: draft.revision,
    ...(previous?.status === 'failed' ? { retry_of: previous.id } : {}),
  }
}

// Fetch uses the normal workspace authentication. Reconnect by replaying the
// short job history, then fetch the committed version on the terminal event.
export async function followGeneration(
  api: RequestApi, id: string, signal: AbortSignal, progress: (event: Progress) => void,
) {
  const stream = await api<ReadableStream<Uint8Array>>(`/api/jobs/${id}/events`, {
    signal, responseType: 'stream',
  })
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new TypeError('Incomplete job stream')
      pending += value
      const frames = pending.split(/\r?\n\r?\n/)
      pending = frames.pop()!
      for (const frame of frames) {
        if (!/^event: *job\r?$/m.test(frame)) continue
        const line = frame.split(/\r?\n/).find(l => l.startsWith('data:'))
        if (!line) continue
        const event = JSON.parse(line.slice(5))
        if (event.job_id !== id) continue
        if (event.status === 'succeeded' || event.status === 'failed') {
          return api<Generation>(`/api/generations/${id}`, { signal })
        }
        if (event.status === 'queued' || event.status === 'running') progress(event)
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
