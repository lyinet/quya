-- One decision per status transition. The worker enriches the status trigger's
-- new row under the same job lock and transaction, before it becomes visible.
ALTER TABLE generation_job_events ADD COLUMN recovery JSONB
    CHECK (recovery IS NULL OR (stage IS NULL AND jsonb_typeof(recovery) = 'object'));

-- Checkpoints do not supersede a claim. A later cancellation, even without a
-- decision, must supersede a scheduled retry. The primary key supports this scan.
CREATE FUNCTION preview_recovery(target UUID) RETURNS JSONB
    LANGUAGE SQL STABLE AS $$
    SELECT recovery FROM generation_job_events
    WHERE job_id = target AND stage IS NULL
    ORDER BY sequence DESC LIMIT 1
$$;
