import { readTarEntries, sha256 } from './projectExport'
import { releaseDocuments } from './releasePackage'
import type { ReleaseCatalog, ReleaseEdits } from './releasePackage'

const encoder = new TextEncoder()
const block = 512
const paths = ['versions.json', 'lyrics.json', 'generations.json', 'cover-prompts.json'] as const
const allPaths = [...paths, 'manifest.json', 'SHA256SUMS'] as const

function json(value: unknown) {
  return encoder.encode(JSON.stringify(value, null, 2) + '\n')
}

// Fixed ASCII file names only. Timestamps and ownership are intentionally
// constant so the same project snapshot and prompts yield identical bytes.
function append(parts: BlobPart[], path: typeof allPaths[number], data: Uint8Array<ArrayBuffer>) {
  const header = new Uint8Array(block)
  const write = (offset: number, value: string) => header.set(encoder.encode(value), offset)
  const size = data.length.toString(8).padStart(11, '0')
  if (size.length !== 11) throw new RangeError('Release file too large')
  write(0, path)
  write(100, '0000600\0' + '0000000\0' + '0000000\0')
  write(124, size + '\0')
  write(136, '00000000000\0')
  header.fill(32, 148, 156)
  write(156, '0')
  write(257, 'ustar\x0000')
  const sum = header.reduce((total, byte) => total + byte, 0)
  write(148, sum.toString(8).padStart(6, '0') + '\0 ')
  parts.push(header, data, new Uint8Array((block - data.length % block) % block))
}

type Entry = { path: typeof paths[number], records: number, bytes: number, sha256: string }

function sums(files: Entry[], digest: string) {
  return [...files.map(f => `${f.sha256}  ${f.path}`), digest + '  manifest.json'].join('\n') + '\n'
}

// Compare the completed TAR against the manifest digest retained outside it.
export async function verifyReleaseArchive(file: Blob, digest: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const entries = readTarEntries(new Uint8Array(await file.arrayBuffer()), allPaths)
  const body = entries.get('manifest.json')!
  const decoder = new TextDecoder('utf-8', { fatal: true })
  if (await sha256(body, signal) !== digest) throw new TypeError('Release manifest mismatch')
  const manifest = JSON.parse(decoder.decode(body))
  if (manifest?.format !== 'quya-release' || manifest.version !== 1 || !Array.isArray(manifest.tracks) ||
      !manifest.tracks.length || !Array.isArray(manifest.files) || manifest.files.length !== paths.length) {
    throw new TypeError('Invalid release manifest')
  }
  for (const [index, path] of paths.entries()) {
    const data = entries.get(path)!
    const expected = manifest.files[index]
    if (expected?.path !== path || expected.bytes !== data.length || expected.records !== manifest.tracks.length ||
        expected.sha256 !== await sha256(data, signal)) throw new TypeError('Release file mismatch')
  }
  if (decoder.decode(entries.get('SHA256SUMS')) !== sums(manifest.files, digest)) {
    throw new TypeError('Release checksum list mismatch')
  }
}

export async function buildReleaseArchive(catalog: ReleaseCatalog, edits: ReleaseEdits, signal: AbortSignal) {
  signal.throwIfAborted()
  const documents = releaseDocuments(catalog, edits)
  const parts: BlobPart[] = []
  const files: Entry[] = []
  for (const path of paths) {
    const rows = documents.files[path]
    const bytes = json(rows)
    files.push({ path, records: rows.length, bytes: bytes.length, sha256: await sha256(bytes, signal) })
    append(parts, path, bytes)
  }
  const manifest = {
    format: 'quya-release', version: 1, project_id: documents.project.id, project_name: documents.project.name,
    tracks: documents.tracks, files,
  }
  const body = json(manifest)
  const digest = await sha256(body, signal)
  append(parts, 'manifest.json', body)
  append(parts, 'SHA256SUMS', encoder.encode(sums(files, digest)))
  parts.push(new Uint8Array(block * 2))
  const file = new Blob(parts, { type: 'application/x-tar' })
  await verifyReleaseArchive(file, digest, signal)
  return { file, digest, manifest }
}
