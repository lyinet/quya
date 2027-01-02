-- An attachment selects an existing output for one immutable draft snapshot.
-- Undoing it never deletes the generated version or changes the editable head.
CREATE TABLE draft_generation_attachments (
    draft_id UUID NOT NULL,
    revision INTEGER NOT NULL,
    version_id UUID NOT NULL UNIQUE REFERENCES song_versions(id) ON DELETE CASCADE,
    PRIMARY KEY (draft_id, revision),
    FOREIGN KEY (draft_id, revision) REFERENCES draft_snapshots(draft_id, revision) ON DELETE CASCADE
);

-- Recover progress from the durable worker checkpoints, including after a restart.
-- A new claim or a queued retry must never inherit a previous attempt's stage.
CREATE VIEW generation_tasks AS
SELECT j.*, h.revision AS snapshot_revision, a.version_id AS attached_version_id, e.stage,
       CASE WHEN j.status = 'succeeded' THEN 100
            WHEN j.status <> 'running' THEN 0
            WHEN e.stage = 'saving' THEN 90
            WHEN e.stage = 'rendering' THEN 60
            WHEN e.stage = 'preparing' THEN 25
            ELSE 10 END AS progress_percent
FROM active_generation_jobs j
LEFT JOIN draft_snapshots h ON h.draft_id = j.source_draft_id
    AND h.revision = COALESCE(CAST(j.params->>'source_head_revision' AS INTEGER), j.source_revision)
LEFT JOIN draft_generation_attachments a ON a.draft_id = h.draft_id AND a.revision = h.revision
LEFT JOIN generation_job_events e ON j.status = 'running' AND e.job_id = j.id
    AND e.attempts = j.attempts AND e.status = 'running'
    AND e.sequence = (SELECT max(last_event.sequence) FROM generation_job_events last_event
                      WHERE last_event.job_id = j.id)
WHERE j.source_draft_id IS NOT NULL;
