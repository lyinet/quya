-- Private review notes stay with the original version, outside lyric snapshots,
-- generation inputs, templates and release exports. Trashing keeps the rows.
CREATE TABLE version_discussions (
    version_id UUID PRIMARY KEY REFERENCES song_versions(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    threads JSONB NOT NULL CHECK (jsonb_typeof(threads) = 'array'),
    unresolved_count INTEGER NOT NULL CHECK (unresolved_count BETWEEN 0 AND jsonb_array_length(threads))
);

CREATE VIEW projects_with_discussions AS
SELECT p.*, COALESCE((
    SELECT SUM(d.unresolved_count)
    FROM songs s JOIN song_versions v ON v.song_id = s.id
    JOIN version_discussions d ON d.version_id = v.id
    WHERE s.project_id = p.id AND s.user_id = p.user_id
), 0) AS unresolved_count
FROM projects p;
