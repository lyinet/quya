-- For queued jobs this is the retry time, for running jobs the lease deadline.
-- Unfinished jobs predating this migration are immediately eligible.
ALTER TABLE generation_jobs
    ADD COLUMN available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN error_code TEXT;
CREATE INDEX generation_jobs_ready_idx ON generation_jobs (available_at, created_at, id)
    WHERE status IN ('queued', 'running');

-- Retain every state change, including very fast mock calls and retries, without
-- copying params, result blobs or owner details into the SSE history.
CREATE TABLE generation_job_events (
    job_id UUID NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
    sequence BIGINT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    cost_credits BIGINT NOT NULL,
    error_code TEXT,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (job_id, sequence)
);

INSERT INTO generation_job_events
    SELECT id, 1, status, attempts, cost_credits, error_code, updated_at
    FROM generation_jobs;

CREATE FUNCTION record_job_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = NEW.status THEN
        RETURN NEW;
    END IF;

    -- The write lock on the parent serializes sequence allocation per job.
    INSERT INTO generation_job_events
        SELECT NEW.id, coalesce(max(sequence), 0) + 1, NEW.status,
               NEW.attempts, NEW.cost_credits, NEW.error_code, NEW.updated_at
        FROM generation_job_events WHERE job_id = NEW.id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER generation_job_progress
    AFTER INSERT OR UPDATE OF status ON generation_jobs
    FOR EACH ROW EXECUTE FUNCTION record_job_event();
