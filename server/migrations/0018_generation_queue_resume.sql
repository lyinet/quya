-- The worker removes due rows under the queue lock before selecting a job.
-- The 0017 view and the account snapshot therefore change at the same commit.
-- NULL preserves S29 manual pauses. Each account owns just one current deadline.
ALTER TABLE generation_queue_pauses ADD COLUMN resume_at TIMESTAMPTZ;
CREATE INDEX generation_queue_resume_due ON generation_queue_pauses (resume_at)
    WHERE resume_at IS NOT NULL;
