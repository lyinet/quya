import type { ProjectLanguage } from './projects'

export type ProjectTake = {
  id: string
  song_id: string
  song_title: string
  version_number: number
  created_at: string
  audio_url: string
  params: Record<string, unknown>
  lyrics: string[]
  wins: number
  rounds: number
}

export type ProjectTakeComparison = { round_id: string, project_id: string, a: ProjectTake, b: ProjectTake }
export type ProjectTakeHistory = {
  round_id: string, a_id: string, b_id: string, a_song_title: string, b_song_title: string,
  a_version_number: number, b_version_number: number, winner_id: string, played_at: string
}

export function takePath(projectId: string) {
  return `/api/projects/${encodeURIComponent(projectId)}/take-comparison/takes`
}
export function startTakePath(projectId: string) {
  return `/api/projects/${encodeURIComponent(projectId)}/take-comparison`
}
export function takeHistoryPath(projectId: string) {
  return `/api/projects/${encodeURIComponent(projectId)}/take-comparison/history`
}
export function voteTakePath(projectId: string, roundId: string) {
  return `/api/projects/${encodeURIComponent(projectId)}/take-comparison/${encodeURIComponent(roundId)}`
}

function validTake(row: unknown): row is ProjectTake {
  const take = row as Partial<ProjectTake> | null
  return !!take && typeof take.id === 'string' && typeof take.song_id === 'string' && typeof take.song_title === 'string' &&
    Number.isSafeInteger(take.version_number) && (take.version_number ?? 0) > 0 && typeof take.audio_url === 'string' &&
    Number.isFinite(Date.parse(take.created_at ?? '')) && !!take.params && typeof take.params === 'object' &&
    !Array.isArray(take.params) && Array.isArray(take.lyrics) && take.lyrics.every(value => typeof value === 'string') &&
    Number.isSafeInteger(take.wins) && Number.isSafeInteger(take.rounds) && (take.wins ?? -1) >= 0 && (take.rounds ?? -1) >= 0
}

export function validProjectTakes(value: unknown): value is ProjectTake[] {
  return Array.isArray(value) && value.every(validTake)
}

export function validProjectTakeComparison(value: unknown, projectId: string): value is ProjectTakeComparison {
  const pair = value as Partial<ProjectTakeComparison> | null
  return !!pair && pair.project_id === projectId && typeof pair.round_id === 'string' && validTake(pair.a) && validTake(pair.b) && pair.a.id !== pair.b.id
}

export function validProjectTakeHistory(value: unknown): value is ProjectTakeHistory[] {
  return Array.isArray(value) && value.every(row => {
    const item = row as Partial<ProjectTakeHistory>
    return typeof item.round_id === 'string' && typeof item.a_id === 'string' && typeof item.b_id === 'string' &&
      typeof item.a_song_title === 'string' && typeof item.b_song_title === 'string' &&
      Number.isSafeInteger(item.a_version_number) && Number.isSafeInteger(item.b_version_number) &&
      typeof item.winner_id === 'string' && Number.isFinite(Date.parse(item.played_at ?? ''))
  })
}

export type TakeLanguage = ProjectLanguage
