-- Aggregate independent branches before combining them. A song with N versions
-- and M jobs must contribute N and M, never N*M rows.
WITH owned AS (
    SELECT id, user_id, updated_at FROM projects WHERE deleted_at IS NULL AND user_id = $1 AND id = $2
), project_songs AS (
    SELECT s.id, s.user_id, s.updated_at FROM songs s
    JOIN owned p ON p.id = s.project_id AND p.user_id = s.user_id
), versions AS (
    SELECT count(*) AS version_count, max(v.created_at) AS version_at, max(l.updated_at) AS lyrics_at
    FROM project_songs s JOIN song_versions v ON v.song_id = s.id
    LEFT JOIN lyrics l ON l.version_id = v.id
), jobs AS (
    SELECT count(*) AS job_count,
           count(*) FILTER (WHERE j.status = 'queued') AS queued,
           count(*) FILTER (WHERE j.status = 'running') AS running,
           count(*) FILTER (WHERE j.status = 'succeeded') AS succeeded,
           count(*) FILTER (WHERE j.status = 'failed') AS failed,
           count(*) FILTER (WHERE j.status = 'cancelled') AS cancelled,
           -- A hold has at most one closing entry. Its balance delta is the
           -- unused amount returned, even on a partial settlement.
           CAST(coalesce(sum(CASE
               WHEN j.status <> 'succeeded' THEN 0
               WHEN c.kind = 'settle' THEN -c.frozen_delta - c.balance_delta
               WHEN j.freeze_id IS NULL THEN j.cost_credits
               ELSE 0 END), 0) AS BIGINT) AS credits_spent,
           CAST(coalesce(sum(c.balance_delta), 0) AS BIGINT) AS credits_returned,
           max(j.updated_at) AS job_at, max(c.created_at) AS settled_at
    FROM project_songs s JOIN generation_jobs j ON j.song_id = s.id AND j.user_id = s.user_id
    LEFT JOIN credit_ledger c ON c.user_id = j.user_id AND c.freeze_id = j.freeze_id
        AND c.kind IN ('settle', 'refund')
)
SELECT p.id AS project_id, (SELECT count(*) FROM project_songs) AS song_count,
       v.version_count, j.job_count, j.queued, j.running, j.succeeded, j.failed, j.cancelled,
       j.credits_spent, j.credits_returned,
       greatest(p.updated_at, (SELECT max(updated_at) FROM project_songs),
                v.version_at, v.lyrics_at, j.job_at, j.settled_at,
                (SELECT max(b.played_at) FROM project_songs s
                 JOIN blind_results b ON b.song_id = s.id AND b.user_id = s.user_id)) AS last_activity_at
FROM owned p CROSS JOIN versions v CROSS JOIN jobs j
