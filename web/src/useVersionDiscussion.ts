import { useState } from 'react'
import { useAction } from './WorkspaceApi'
import type { RequestApi } from './WorkspaceApi'
import { unresolved, validDiscussion } from './versionDiscussion'
import type { CommentAction, Discussion } from './versionDiscussion'

export function useVersionDiscussion(api: RequestApi, onCount: (id: string, count: number) => void) {
  const [selected, setSelected] = useState<string>()
  const [data, setData] = useState<Discussion>()
  const request = useAction()

  function load(id: string) {
    if (request.busy) return
    setSelected(id)
    setData(undefined)
    void request.run(async signal => {
      const value = await api<unknown>(`/api/versions/${id}/discussion`, { signal })
      if (!validDiscussion(value, id)) throw new TypeError('Invalid discussion')
      return value
    }, value => {
      setData(value)
      onCount(id, unresolved(value))
    })
  }

  function close() {
    if (request.busy) return
    setSelected(undefined)
    setData(undefined)
    request.clearError()
  }

  function save(change: CommentAction, done: () => void) {
    if (!data || request.busy) return
    const { version_id: id, revision } = data
    void request.run(async signal => {
      const value = await api<unknown>(`/api/versions/${id}/discussion`, {
        method: 'POST', body: JSON.stringify({ revision, change }), signal,
      })
      if (!validDiscussion(value, id) || value.revision !== revision + 1) {
        throw new TypeError('Unconfirmed discussion change')
      }
      return value
    }, value => {
      setData(value)
      onCount(id, unresolved(value))
      done()
    })
  }

  return { data, selected, load, close, save, busy: request.busy, error: request.error, status: request.errorStatus }
}
