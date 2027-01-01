-- Persist the shared generation queue order and serialize explicit reorders.
CREATE TABLE generation_queue_state (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    version BIGINT NOT NULL DEFAULT 0
);

INSERT INTO generation_queue_state (id, version) VALUES (TRUE, 0);

ALTER TABLE generation_jobs
    ADD COLUMN queue_priority BIGINT NOT NULL DEFAULT 0;

-- Preserve S25's worker order while giving every existing queued row a stable rank.
WITH ranked AS (
    SELECT id, row_number() OVER (ORDER BY available_at, created_at, id) AS priority
    FROM generation_jobs
    WHERE status = 'queued'
)
UPDATE generation_jobs AS j
SET queue_priority = ranked.priority
FROM ranked
WHERE j.id = ranked.id;

CREATE INDEX generation_jobs_queue_priority_idx
    ON generation_jobs (queue_priority, available_at, created_at, id)
    WHERE status = 'queued';

-- Keep the response contract from 0015 while ranking by the persisted priority.
CREATE OR REPLACE VIEW generation_queue_positions AS
SELECT id, queue_position,
       GREATEST(
           CEIL(EXTRACT(EPOCH FROM available_at - statement_timestamp()))::bigint,
           queue_position + (SELECT count(*) FROM generation_jobs WHERE status = 'running')
       ) AS estimated_wait_seconds
FROM (
    SELECT id, available_at,
           row_number() OVER (
               ORDER BY queue_priority, available_at, created_at, id
           ) AS queue_position
    FROM generation_jobs WHERE status = 'queued'
) AS waiting;
