import assert from 'node:assert/strict'
import test from 'node:test'
import { followGeneration, generationPayload } from '../src/generations.ts'

const { AbortController, ReadableStream, TextEncoder } = globalThis

const id = '00000000-0000-4000-8000-000000000010'
const draft = { id: '00000000-0000-4000-8000-000000000011', revision: 2, sections: ['private sample'] }

test('generation targets only the saved revision, with explicit retries for failed jobs', () => {
  const body = { draft_id: draft.id, revision: 2 }
  assert.deepEqual(generationPayload(draft), body)
  for (const status of ['queued', 'running', 'succeeded']) {
    assert.deepEqual(generationPayload(draft, { id, status }), body)
  }
  assert.deepEqual(generationPayload(draft, { id, status: 'failed' }), { ...body, retry_of: id })
})

function frame(status, attempts, job = id) {
  return 'event: job\r\ndata: ' + JSON.stringify({ job_id: job, status, attempts }) + '\r\n\r\n'
}

function bytes(data, size) {
  const encoded = new TextEncoder().encode(data)
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < encoded.length; i += size) controller.enqueue(encoded.slice(i, i + size))
      controller.close()
    },
  })
}

test('SSE handles fragmented frames, heartbeat, automatic retries and terminal replay', async () => {
  const signal = new AbortController().signal
  for (const size of [1, 17, 4096]) {
    const progress = []
    const calls = []
    const api = async (path, opts) => {
      assert.equal(opts.signal, signal)
      calls.push(path)
      if (opts.responseType === 'stream') {
        return bytes(': heartbeat\n\n' + frame('succeeded', 1, draft.id) +
          frame('queued', 0) + frame('running', 1) + frame('queued', 1) + frame('running', 2) +
          frame('succeeded', 2).replaceAll('\r', ''), size)
      }
      return { id, status: 'succeeded', version_number: 4 }
    }
    const job = await followGeneration(api, id, signal, event => progress.push([event.status, event.attempts]))
    assert.equal(job.version_number, 4)
    assert.deepEqual(progress, [['queued', 0], ['running', 1], ['queued', 1], ['running', 2]])
    assert.deepEqual(calls, [`/api/jobs/${id}/events`, `/api/generations/${id}`])
  }
})

test('a dropped stream can reconnect and retrieve a failure without another submission', async () => {
  let tries = 0
  const api = async (path, opts) => {
    assert.equal(opts.method, undefined)
    if (path.endsWith('/events')) return bytes(++tries === 1 ? 'event: job\n' : frame('failed', 3), 3)
    return { id, status: 'failed', attempts: 3 }
  }
  const watch = () => followGeneration(api, id, new AbortController().signal, assert.fail)
  await assert.rejects(watch, TypeError)
  assert.equal((await watch()).status, 'failed')
  assert.equal(tries, 2)
})
