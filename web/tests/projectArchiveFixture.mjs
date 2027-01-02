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

// Match the generation worker's separate draft and generated lyric rows.
export function releaseExample() {
  const docs = example()
  const versions = docs['versions.json']
  const lyrics = docs['lyrics.json']
  const jobs = docs['generations.json']
  const created_at = '2026-05-04T14:00:00Z'
  versions[1] = { ...versions[1], model: 'mock-music', is_release: true, created_at, audio_url: 'omit-audio' }
  jobs[0] = { ...jobs[0], kind: 'music', attempts: 2, provider: 'mock', provider_profile: 'balanced',
    source_revision: 3, created_at, result: 'omit-worker-result' }
  lyrics[0] = { version_id: 'one', revision: 9, sections: [{ kind: 'verse', text: 'omit-newer-draft' }] }
  lyrics.push({ version_id: 'two', revision: 1, forbidden_words: ['omit-list'],
    sections: [{ kind: 'verse', text: '  海風 🌙\n\n光  ', note: 'omit-annotation' }, { kind: 'chorus', text: 'Echo' }] })
  versions.push({ ...versions[1], id: 'three', version_number: 3, generation_job_id: 'latest', is_release: false })
  jobs.push({ ...jobs[0], id: 'latest', version_id: 'three', source_revision: 6, provider_profile: 'fast' })
  lyrics.push({ version_id: 'three', revision: 1, sections: [{ kind: 'bridge', text: 'Later' }] })
  docs['songs.json'].push({ id: 's2', project_id: 'p1', title: '雲 $&' })
  versions.push({ ...versions[0], id: 'base', song_id: 's2' },
    { ...versions[1], id: 'child', song_id: 's2', generation_job_id: 'b', parent_version_id: 'base', is_release: false })
  jobs.push({ ...jobs[0], id: 'b', song_id: 's2', source_version_id: 'base', version_id: 'child', source_revision: 1 })
  lyrics.push({ version_id: 'base', revision: 1, sections: [{ kind: 'chorus', text: 'Mist' }] },
    { version_id: 'child', revision: 1, sections: [{ kind: 'chorus', text: 'Mist' }] })
  return docs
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
