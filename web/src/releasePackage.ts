import { validSections } from './drafts'
import type { Section } from './drafts'
import type { ProjectSnapshot } from './projectExport'

type Version = ProjectSnapshot['versions'][number]
type Job = ProjectSnapshot['jobs'][number]
type Lyrics = ProjectSnapshot['lyrics'][number]
export type ReleaseEdits = ReadonlyMap<string, { versionId?: string, prompt?: string }>
export type ReleaseIssue = 'missingTitle' | 'missingVersion' | 'missingLyrics' | 'missingJob' |
  'missingMetadata' | 'missingPrompt' | 'invalidPrompt'
export const promptLimit = 2000

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0')
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

// A generated version owns a snapshot. The source draft may have changed since
// then, so never substitute its lyrics, even when both revisions happen to match.
function lyricSnapshot(row?: Lyrics) {
  if (!row || !positive(row.revision)) return
  const sections: Section[] = []
  for (const entry of row.sections) {
    const section = entry as Partial<Section> | null
    if (typeof section?.kind !== 'string' || typeof section.text !== 'string') return
    sections.push({ kind: section.kind, text: section.text })
  }
  if (validSections(sections)) return { version_id: row.version_id, revision: row.revision, sections }
}

function generation(version: Version, job: Job | undefined, source?: Lyrics) {
  if (!job || job.id !== version.generation_job_id || job.song_id !== version.song_id ||
      job.version_id !== version.id || job.status !== 'succeeded' || job.kind !== 'music') return
  const profile = job.provider_profile
  if (!text(version.model) || !text(job.provider) ||
      (profile !== 'fast' && profile !== 'balanced' && profile !== 'high_quality') ||
      !positive(job.attempts) || !positive(job.source_revision) || !text(job.source_version_id) ||
      job.source_version_id !== version.parent_version_id) return
  // A draft can advance after generation. Its current revision bounds the
  // job's source revision, independently of the output's own lyric revision.
  if (!positive(source?.revision) || job.source_revision > source.revision) return
  return {
    id: job.id, song_id: job.song_id, version_id: job.version_id, kind: job.kind, status: job.status,
    provider: job.provider, model: version.model, provider_profile: profile, attempts: job.attempts,
    source_version_id: job.source_version_id, source_revision: job.source_revision,
    created_at: text(job.created_at) ? job.created_at : null,
  }
}

function releaseOption(version: Version, lyrics: ReadonlyMap<string, Lyrics>, job?: Job) {
  const generated = job?.kind === 'music' && job.status === 'succeeded'
  const info = {
    version_id: version.id, song_id: version.song_id, version_number: version.version_number,
    parent_version_id: version.parent_version_id, generation_job_id: version.generation_job_id,
    is_release: version.is_release === true,
    created_at: text(version.created_at) ? version.created_at : null,
  }
  const source = version.parent_version_id ? lyrics.get(version.parent_version_id) : undefined
  return { info, generated, lyrics: lyricSnapshot(lyrics.get(version.id)), job: generation(version, job, source) }
}

// Build once per verified project. All output fields are explicitly projected.
export function releaseCatalog(snapshot: ProjectSnapshot) {
  const lyrics = new Map(snapshot.lyrics.map(row => [row.version_id, row]))
  const jobs = new Map(snapshot.jobs.map(row => [row.id, row]))
  const grouped = new Map<string, ReturnType<typeof releaseOption>[]>()
  for (const version of snapshot.versions) {
    const options = grouped.get(version.song_id) ?? []
    const job = version.generation_job_id ? jobs.get(version.generation_job_id) : undefined
    options.push(releaseOption(version, lyrics, job))
    grouped.set(version.song_id, options)
  }
  const songs = snapshot.songs.map(({ id, title }) => {
    const versions = grouped.get(id) ?? []
    versions.sort((a, b) => b.info.version_number - a.info.version_number)
    const marked = versions.filter(v => v.info.is_release)
    if (marked.length > 1) throw new TypeError('Conflicting release versions')
    const initial = marked[0] ?? versions.find(v => v.generated) ?? versions[0]
    return { id, title, versions, initial }
  })
  return { project: { id: snapshot.project.id, name: snapshot.project.name }, songs }
}

export type ReleaseCatalog = ReturnType<typeof releaseCatalog>

export function checkRelease(catalog: ReleaseCatalog, edits: ReleaseEdits) {
  const tracks = catalog.songs.map(song => {
    const edit = edits.get(song.id)
    const selected = edit?.versionId === undefined ? song.initial
      : song.versions.find(v => v.info.version_id === edit.versionId)
    const prompt = edit?.prompt ?? ''
    const issues: ReleaseIssue[] = []
    if (!text(song.title)) issues.push('missingTitle')
    if (!selected) issues.push('missingVersion')
    else {
      if (!selected.lyrics) issues.push('missingLyrics')
      if (!selected.generated) issues.push('missingJob')
      else if (!selected.job) issues.push('missingMetadata')
    }
    if (!prompt.trim()) issues.push('missingPrompt')
    else if (!text(prompt) || [...prompt].length > promptLimit) issues.push('invalidPrompt')
    return { song, selected, prompt, issues }
  })
  const named = text(catalog.project.name)
  const complete = tracks.filter(t => !t.issues.length).length
  return { tracks, named, complete, ready: named && complete > 0 && complete === tracks.length }
}

export function releaseDocuments(catalog: ReleaseCatalog, edits: ReleaseEdits) {
  const { tracks, ready } = checkRelease(catalog, edits)
  if (!ready) throw new TypeError('Incomplete project release')
  const rows = tracks.map(({ selected, song, prompt }) => {
    if (!selected?.job || !selected.lyrics) throw new TypeError('Incomplete release track')
    const { info, lyrics, job } = selected
    return {
      track: { song_id: song.id, title: song.title, version_id: info.version_id,
        version_number: info.version_number, lyric_revision: lyrics.revision, generation_job_id: job.id },
      info, lyrics, job, cover: { song_id: song.id, version_id: info.version_id, prompt },
    }
  })
  return {
    project: catalog.project,
    tracks: rows.map(row => row.track),
    files: {
      'versions.json': rows.map(row => row.info),
      'lyrics.json': rows.map(row => row.lyrics),
      'generations.json': rows.map(row => row.job),
      'cover-prompts.json': rows.map(row => row.cover),
    },
  }
}
