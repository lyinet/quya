-- The progress trigger records this terminal state in the same transaction as the refund.
ALTER TABLE generation_jobs
    DROP CONSTRAINT generation_jobs_status_check,
    ADD CONSTRAINT generation_jobs_status_check
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'));

-- Match the shared worker's dispatch order, including deferred retries. Rank before
-- filtering by account or song in the owner-scoped detail/history queries.
-- Allow one second per waiting/running job plus one for dispatch. A later
-- retry deadline sets a lower bound on time to dispatch.
CREATE VIEW generation_queue_positions AS
SELECT id, queue_position,
       GREATEST(
           CEIL(EXTRACT(EPOCH FROM available_at - statement_timestamp()))::bigint,
           queue_position + (SELECT count(*) FROM generation_jobs WHERE status = 'running')
       ) AS estimated_wait_seconds
FROM (
    SELECT id, available_at,
           row_number() OVER (ORDER BY available_at, created_at, id) AS queue_position
    FROM generation_jobs WHERE status = 'queued'
) AS waiting;
