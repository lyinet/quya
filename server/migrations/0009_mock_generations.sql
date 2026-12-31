-- Legacy queue entries have no hold and retain the original worker behavior.
ALTER TABLE generation_jobs
    ADD COLUMN source_draft_id UUID REFERENCES lyrics(draft_id),
    ADD COLUMN source_revision INTEGER,
    ADD COLUMN freeze_id UUID UNIQUE REFERENCES credit_ledger(id),
    ADD CONSTRAINT generation_source CHECK (
        (source_draft_id IS NULL AND source_revision IS NULL AND freeze_id IS NULL)
        OR (source_draft_id IS NOT NULL AND source_revision IS NOT NULL
            AND source_revision > 0 AND freeze_id IS NOT NULL AND kind = 'music'
            AND song_id IS NOT NULL)
    );

-- The first submission of a revision wins. Only a failed job can be replaced.
CREATE UNIQUE INDEX generation_revision_once ON generation_jobs (source_draft_id, source_revision)
    WHERE source_draft_id IS NOT NULL AND status <> 'failed';
CREATE INDEX generation_draft_latest ON generation_jobs (source_draft_id, source_revision, created_at DESC, id DESC)
    WHERE source_draft_id IS NOT NULL;
CREATE UNIQUE INDEX song_version_per_generation ON song_versions (generation_job_id)
    WHERE generation_job_id IS NOT NULL;
