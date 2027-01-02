ALTER TABLE projects ADD COLUMN deleted_at TIMESTAMPTZ;
CREATE INDEX projects_trash ON projects (user_id, deleted_at DESC, id DESC)
    WHERE deleted_at IS NOT NULL;

-- Keep child rows intact, including job attempts and priority slots. A
-- single base table on each view permits row locks and song updates.
CREATE VIEW active_songs AS
SELECT s.* FROM songs s WHERE EXISTS (
    SELECT 1 FROM projects p WHERE p.id = s.project_id
        AND p.user_id = s.user_id AND p.deleted_at IS NULL
);

CREATE VIEW active_generation_jobs AS
SELECT j.* FROM generation_jobs j WHERE j.song_id IS NULL OR EXISTS (
    SELECT 1 FROM active_songs s WHERE s.id = j.song_id AND s.user_id = j.user_id
);

-- Purge commits object keys together with the relational delete. The worker
-- retries file removal after a crash or a temporary storage error.
CREATE TABLE project_artifact_cleanup (
    job_id UUID PRIMARY KEY,
    attempt INTEGER NOT NULL CHECK (attempt > 0)
);

-- Keep the S75 formula, excluding trashed projects from samples and ranks.
CREATE OR REPLACE VIEW generation_queue_positions AS
WITH recent AS (
    SELECT EXTRACT(EPOCH FROM done.updated_at - started.updated_at) AS seconds
    FROM generation_job_events done
    JOIN generation_job_events started ON started.job_id = done.job_id
        AND started.sequence = done.sequence - 1 AND started.attempts = done.attempts
    JOIN active_generation_jobs j ON j.id = done.job_id
    WHERE done.status = 'succeeded' AND started.status = 'running'
        AND done.updated_at > started.updated_at AND j.freeze_id IS NOT NULL
    ORDER BY done.updated_at DESC, done.job_id
    LIMIT 20
), waiting AS (
    SELECT j.id, j.available_at, p.user_id IS NOT NULL AS paused,
           row_number() OVER priority AS queue_position,
           count(*) FILTER (WHERE p.user_id IS NULL) OVER priority AS dispatch_position
    FROM active_generation_jobs j
    LEFT JOIN generation_queue_pauses p ON p.user_id = j.user_id
    WHERE j.status = 'queued'
    WINDOW priority AS (ORDER BY j.queue_priority, j.available_at, j.created_at, j.id)
)
-- Keep a second for dispatch. Only work ahead consumes the rolling mean.
SELECT id, queue_position,
       CASE WHEN NOT paused THEN GREATEST(
           CEIL(EXTRACT(EPOCH FROM available_at - statement_timestamp()))::bigint,
           1 + CEIL((dispatch_position - 1 +
               (SELECT count(*) FROM active_generation_jobs WHERE status = 'running'))
               * (SELECT COALESCE(avg(seconds), 1) FROM recent))::bigint
       ) END AS estimated_wait_seconds
FROM waiting;
