import { kinds, sectionLimit, type Draft, type Section } from './drafts'
import { validMessage, type VersionComment } from './versionDiscussion'

export type SectionThread = {
  section: number | null
  original_section: number
  source_revision: number
  source_kind: Section['kind']
  quote: string
  comment: VersionComment
  replies: VersionComment[]
  resolved: boolean
}

export type Review = { draft_id: string, revision: number, version: number, threads: SectionThread[] }
export type ReviewChange =
  | { kind: 'add', section: number, body: string }
  | { kind: 'reply', thread_id: string, body: string }
  | { kind: 'resolve', thread_id: string, resolved: boolean }

function position(n: number, max: number) {
  return Number.isSafeInteger(n) && n >= 1 && n <= max
}

export function validReview(value: unknown, draft: Draft): value is Review {
  const review = value as Review
  if (review?.draft_id !== draft.id || review.revision !== draft.revision || !Number.isSafeInteger(review.version) ||
      !Array.isArray(review.threads) || review.version < review.threads.length) return false
  const ids = new Set<string>()
  return review.threads.every(thread => {
    if (!thread || typeof thread.resolved !== 'boolean' ||
        (thread.section !== null && !position(thread.section, draft.sections.length)) ||
        !position(thread.source_revision, draft.revision) || !position(thread.original_section, sectionLimit) ||
        !Object.hasOwn(kinds, thread.source_kind) || typeof thread.quote !== 'string' ||
        !thread.quote.trim() || [...thread.quote].length > 4000 ||
        !validMessage(thread.comment, ids) || !Array.isArray(thread.replies) ||
        !thread.replies.every(reply => validMessage(reply, ids))) return false
    if (thread.source_revision < draft.revision) return true
    const section = draft.sections[thread.original_section - 1]
    return thread.section === thread.original_section && thread.quote === section?.text && thread.source_kind === section.kind
  }) && ids.size <= 500 && review.version >= ids.size
}

function sameMessage(a: VersionComment, b: VersionComment) {
  return a.id === b.id && a.body === b.body && a.created_at === b.created_at && a.edited === b.edited
}

// Only clear an input once the server confirms this exact mutation.
export function confirmsReview(previous: Review, next: Review, change: ReviewChange) {
  if (next.version !== previous.version + 1 ||
      next.threads.length !== previous.threads.length + Number(change.kind === 'add')) return false
  if (change.kind === 'add') {
    const added = next.threads.at(-1)
    if (!added || added.section !== change.section || added.source_revision !== next.revision ||
        added.comment.body !== change.body || added.resolved || added.replies.length) return false
  } else if (!previous.threads.some(t => t.comment.id === change.thread_id)) return false
  return previous.threads.every((old, i) => {
    const current = next.threads[i]
    const target = change.kind !== 'add' && change.thread_id === old.comment.id
    const reply = target && change.kind === 'reply'
    const resolved = target && change.kind === 'resolve' ? change.resolved : old.resolved
    return current.section === old.section && current.source_revision === old.source_revision &&
      current.original_section === old.original_section && current.source_kind === old.source_kind &&
      current.quote === old.quote && sameMessage(current.comment, old.comment) && current.resolved === resolved &&
      current.replies.length === old.replies.length + Number(reply) &&
      old.replies.every((m, index) => sameMessage(current.replies[index], m)) &&
      (!reply || current.replies.at(-1)?.body === change.body)
  })
}
