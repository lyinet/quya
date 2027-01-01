-- An absent row means dispatch is enabled, including for existing accounts.
CREATE TABLE generation_queue_pauses (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
);

-- Preserve the shared positions used by reordering. Paused jobs have no ETA
-- and add no waiting time for other accounts. Running work still counts.
CREATE OR REPLACE VIEW generation_queue_positions AS
SELECT id, queue_position,
       CASE WHEN NOT paused THEN GREATEST(
           CEIL(EXTRACT(EPOCH FROM available_at - statement_timestamp()))::bigint,
           dispatch_position + (SELECT count(*) FROM generation_jobs WHERE status = 'running')
       ) END AS estimated_wait_seconds
FROM (
    SELECT j.id, j.available_at, p.user_id IS NOT NULL AS paused,
           row_number() OVER priority AS queue_position,
           count(*) FILTER (WHERE p.user_id IS NULL) OVER priority AS dispatch_position
    FROM generation_jobs j
    LEFT JOIN generation_queue_pauses p ON p.user_id = j.user_id
    WHERE j.status = 'queued'
    WINDOW priority AS (ORDER BY j.queue_priority, j.available_at, j.created_at, j.id)
) AS waiting;
