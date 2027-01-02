import { backupFiles, checkBackupRows, readBackup, BackupError, type BackupReceipt, type BackupRow } from './projectBackup'

// Re-key every relation, including the inverse output link and history attachments.
// There is no workspace API or queue in a restore namespace.
const references: Record<string, string>[] = [
  { id: 'project' },
  { id: 'song', project_id: 'project' },
  { id: 'version', song_id: 'song', parent_version_id: 'version', generation_job_id: 'job' },
  { version_id: 'version' },
  { id: 'job', song_id: 'song', source_version_id: 'version', version_id: 'version' },
  { version_id: 'version', attached_version_id: 'version' },
]

function translate(row: BackupRow, table: number, scope: string, reverse = false) {
  const copy = { ...row }
  for (const [field, kind] of Object.entries(references[table])) {
    const value = row[field]
    if (value === null) continue
    const prefix = scope + '/' + kind + '/'
    if (typeof value !== 'string' || (reverse && !value.startsWith(prefix))) throw new BackupError('corrupt')
    copy[field] = reverse ? value.slice(prefix.length) : prefix + value
  }
  return copy
}

export type RestoreDrill = Awaited<ReturnType<typeof restoreBackup>>

export async function restoreBackup(file: Blob, expected: BackupReceipt, signal: AbortSignal) {
  // A selected disk file can change between verification and the restore click.
  const { rows, receipt } = await readBackup(file, expected.projectId, signal)
  if (receipt.digest !== expected.digest) throw new BackupError('corrupt')
  signal.throwIfAborted()
  const namespace = 'drill-' + crypto.randomUUID()
  const tables = backupFiles.map(() => new Map<string, BackupRow>())
  for (const [table, records] of rows.entries()) {
    for (const source of records) {
      const row = translate(source, table, namespace)
      const key = table === 5 ? JSON.stringify([row.version_id, row.revision]) : String(table === 3 ? row.version_id : row.id)
      if (tables[table].has(key)) throw new BackupError('corrupt')
      tables[table].set(key, row)
    }
  }

  // Verify the restored graph under the new identifiers, then round-trip all
  // fields before publishing the sandbox. A failed staging area is unreachable.
  const restored = tables.map(table => [...table.values()])
  const projectId = String(restored[0][0].id)
  const summary = checkBackupRows(projectId, restored)
  for (const [table, records] of restored.entries()) {
    if (records.length !== receipt.entries[table].records || records.some((row, index) =>
      JSON.stringify(translate(row, table, namespace, true)) !== JSON.stringify(rows[table][index]))) {
      throw new BackupError('corrupt')
    }
  }

  return {
    namespace, projectId, ...summary,
    get counts() { return tables.map(table => table.size) },
    get total() { return tables.reduce((n, table) => n + table.size, 0) },
    get versions() {
      return Array.from(tables[2].values(), version => ({
        id: String(version.id), number: Number(version.version_number),
        title: String(tables[1].get(String(version.song_id))?.title),
      }))
    },
    inspect(id: string) {
      const version = tables[2].get(id)
      if (!version) return
      const lyric = tables[3].get(id)
      const job = tables[4].get(String(version.generation_job_id))
      const history = Array.from(tables[5].values()).filter(node => node.version_id === id)
      return structuredClone({ version, lyric, job, history })
    },
    undo() {
      const removed = this.total
      for (const table of tables) table.clear()
      return removed
    },
  }
}
