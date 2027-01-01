-- Keep one active generation per draft revision while allowing completed
-- generations to remain in history and be replayed from their snapshots.
DROP INDEX generation_revision_once;
CREATE UNIQUE INDEX generation_revision_active ON generation_jobs (source_draft_id, source_revision)
    WHERE source_draft_id IS NOT NULL AND status IN ('queued', 'running');
CREATE INDEX generation_song_history ON generation_jobs (user_id, song_id, created_at DESC, id DESC)
    WHERE source_draft_id IS NOT NULL;
