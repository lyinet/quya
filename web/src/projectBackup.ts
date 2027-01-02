import { alignSections, meters, sameAlignment, type LyricAlignment } from './alignment'
import { kinds, validSections, type Section } from './drafts'
import { generationStatuses } from './generations'
import { validMelody } from './melody'
import { checkLinks, projectFiles, readTarEntries, sha256 } from './projectExport'

export const backupFiles = [...projectFiles, 'history.json'] as const
export type BackupRow = Record<string, unknown>
type Entry = { path: typeof backupFiles[number], bytes: number, records: number, sha256: string }
export type BackupReceipt = {
  id: string, captured: string, projectId: string, digest: string, entries: Entry[],
  name: string, total: number, drafts: number, attachments: number,
}

export class BackupError extends Error {
  readonly reason: 'corrupt' | 'incompatible' | 'wrongProject'
  constructor(reason: BackupError['reason']) {
    super(reason)
    this.reason = reason
  }
}

function check(value: unknown): asserts value {
  if (!value) throw new BackupError('corrupt')
}

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validateMusic(row: BackupRow, editable: boolean) {
  const sections = row.sections as Section[]
  check(Array.isArray(sections) && validMelody(row.melody))
  // Template copies can contain section labels with empty texts.
  check(editable ? validSections(sections) : sections.every(s =>
    s && Object.hasOwn(kinds, s.kind) && typeof s.text === 'string'))
  if (row.alignment !== null) {
    const alignment = row.alignment as LyricAlignment
    const settings = alignment?.settings
    check(settings && Object.hasOwn(meters, settings.meter) &&
      revision(settings.bars_per_line) && settings.bars_per_line <= 4)
    check(sameAlignment(alignSections(sections, settings), alignment))
  }
}

export function checkBackupRows(projectId: string, rows: BackupRow[][]) {
  const { project, lyrics, jobs, versions } = checkLinks(projectId, rows)
  const [metadata] = rows[0]
  check(project.name.trim() && typeof metadata.description === 'string' &&
    typeof metadata.budget_credits === 'string' && /^(0|[1-9]\d*)$/.test(metadata.budget_credits))
  const byVersion = new Map(versions.map(v => [v.id, v]))
  const byJob = new Map(jobs.map(j => [j.id, j]))
  for (const job of jobs) {
    check(generationStatuses.some(status => status === job.status))
    if (job.version_id !== null) check(job.status === 'succeeded')
  }
  const drafts = new Map<string, Map<number, BackupRow>>()
  const byLyric = new Map(lyrics.map(l => [l.version_id, l]))
  for (const lyric of lyrics) {
    check(typeof lyric.editable === 'boolean' && revision(lyric.revision) && revision(lyric.head_revision) &&
      lyric.head_revision <= lyric.revision && Array.isArray(lyric.forbidden_words) &&
      lyric.forbidden_words.every(word => typeof word === 'string'))
    validateMusic(lyric, lyric.editable)
    if (lyric.editable) drafts.set(lyric.version_id, new Map())
  }

  const attached = new Set<string>()
  for (const node of rows[5]) {
    const { version_id: source, revision: number, attached_version_id: target } = node
    check(typeof source === 'string' && revision(number))
    const branch = drafts.get(source)
    check(branch && !branch.has(number) && number <= Number(byLyric.get(source)?.revision))
    validateMusic(node, true)
    branch.set(number, node)
    if (target !== null) {
      check(typeof target === 'string' && !attached.has(target))
      const jobId = byVersion.get(target)?.generation_job_id
      const job = jobId && byJob.get(jobId)
      check(job && job.source_version_id === source && job.source_snapshot_revision === number)
      attached.add(target)
    }
  }
  for (const job of jobs) {
    const { source_version_id: source, source_revision: write, source_snapshot_revision: snapshot } = job
    if (source !== null) check(drafts.has(source) && revision(write) && write <= Number(byLyric.get(source)?.revision))
    if (snapshot !== null) check(source && revision(snapshot) && revision(write) &&
      snapshot <= write && drafts.get(source)?.has(snapshot))
  }
  for (const [id, branch] of drafts) {
    const lyric = byLyric.get(id)!
    const head = branch.get(Number(lyric.head_revision))
    check(head && ['sections', 'melody', 'alignment'].every(key =>
      JSON.stringify(head[key]) === JSON.stringify(lyric[key])))
    // A migration can retain a first revision greater than one. All parent
    // links go strictly backwards, so a single root connects the entire draft.
    let roots = 0
    for (const [number, node] of branch) {
      const { parent_revision: parent, merge_revision: merge, fork } = node
      const earlier = (n: unknown) => revision(n) && n < number && branch.has(n)
      check(typeof fork === 'boolean' && (parent === null ? !fork : earlier(parent)))
      check(merge === null || (fork && merge !== parent && earlier(merge)))
      if (parent === null) roots++
    }
    check(roots === 1)
  }
  return { name: project.name, drafts: drafts.size, attachments: attached.size }
}

// Validate every byte and reference before exposing any rows to the restore store.
export async function readBackup(file: Blob, projectId: string, signal: AbortSignal) {
  try {
    signal.throwIfAborted()
    const bytes = new Uint8Array(await file.arrayBuffer())
    signal.throwIfAborted()
    const files = readTarEntries(bytes, [...backupFiles, 'manifest.json', 'SHA256SUMS'])
    const decode = new TextDecoder('utf-8', { fatal: true })
    const body = files.get('manifest.json')!
    const digest = await sha256(body, signal)
    check(decode.decode(files.get('SHA256SUMS')) === digest + '  manifest.json\n')
    const manifest = JSON.parse(decode.decode(body))
    check(manifest?.format === 'quya-backup' && revision(manifest.version))
    if (manifest.version !== 1) throw new BackupError('incompatible')
    if (manifest.project_id !== projectId) throw new BackupError('wrongProject')
    const id = manifest.snapshot_id
    const captured = manifest.captured_at
    check(typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) &&
      typeof captured === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(captured) && Number.isFinite(Date.parse(captured)))
    const entries: Entry[] = manifest.files
    check(Array.isArray(entries) && entries.length === backupFiles.length)
    const rows: BackupRow[][] = []
    for (const [i, path] of backupFiles.entries()) {
      const entry = entries[i]
      const data = files.get(path)!
      check(entry?.path === path && entry.bytes === data.length && entry.sha256 === await sha256(data, signal))
      const doc = JSON.parse(decode.decode(data), (_, value) => {
        if (typeof value === 'number') check(Number.isSafeInteger(value))
        return value
      })
      const list = i === 0 ? [doc] : doc
      check(Array.isArray(list) && entry.records === list.length &&
        list.every(row => row && typeof row === 'object' && !Array.isArray(row)))
      rows.push(list)
    }
    const total = rows.reduce((sum, list) => sum + list.length, 0)
    const receipt: BackupReceipt = {
      id, captured, projectId, digest, entries, total, ...checkBackupRows(projectId, rows),
    }
    return { rows, receipt }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof BackupError) throw error
    throw new BackupError('corrupt')
  }
}
