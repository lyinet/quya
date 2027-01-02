-- Status transitions (including the initial claim) keep a NULL stage.
-- The parent row lock serializes these checkpoints with record_job_event().
ALTER TABLE generation_job_events ADD COLUMN stage TEXT
    CHECK (stage IS NULL OR (status = 'running' AND attempts > 0
        AND stage IN ('preparing', 'rendering', 'saving')));

-- Measure from the claim, even when intermediate steps precede success.
CREATE OR REPLACE VIEW generation_queue_positions AS
WITH recent AS (
    SELECT EXTRACT(EPOCH FROM done.updated_at - started.updated_at) AS seconds
    FROM generation_job_events done
    JOIN generation_job_events started ON started.job_id = done.job_id
        AND started.attempts = done.attempts AND started.sequence < done.sequence
        AND started.stage IS NULL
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
