import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

export function example(id = 'p1') {
  return {
    'project.json': { id, name: 'Synthetic project' },
    'songs.json': [{ id: 'song', project_id: id, title: 'Morning' }],
    'versions.json': [
      { id: 'one', song_id: 'song', version_number: 1, parent_version_id: null, generation_job_id: null, tags: ['海'], milestone: true },
      { id: 'two', song_id: 'song', version_number: 2, parent_version_id: 'one', generation_job_id: 'job' },
    ],
    'lyrics.json': [{ version_id: 'one', sections: [{ kind: 'verse', text: '海風'.repeat(120) }] }],
    'generations.json': [{ id: 'job', song_id: 'song', source_version_id: 'one', version_id: 'two', status: 'succeeded' }],
  }
}

export function archive(docs = example(), edit = () => {}) {
  const parts = []
  const manifest = { format: 'quya-project', version: 1, project_id: docs['project.json'].id, files: [] }
  function add(path, data) {
    const body = Buffer.from(JSON.stringify(data))
    const header = Buffer.alloc(512)
    header.write(path)
    header.write('0000600', 100)
    header.write(body.length.toString(8).padStart(11, '0'), 124)
    header.fill(32, 148, 156)
    header[156] = 48
    header.write('ustar\x0000', 257)
    const sum = header.reduce((total, byte) => total + byte, 0)
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    parts.push(header, body, Buffer.alloc((512 - body.length % 512) % 512))
    return { path, records: Array.isArray(data) ? data.length : 1, bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex') }
  }
  for (const [path, data] of Object.entries(docs)) manifest.files.push(add(path, data))
  edit(manifest)
  add('manifest.json', manifest)
  return new globalThis.Blob([...parts, Buffer.alloc(1024)], { type: 'application/x-tar' })
}
