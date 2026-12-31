-- A release is an explicit choice, independent of ratings and blind results.
ALTER TABLE song_versions ADD COLUMN is_release BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX song_versions_one_release_per_song ON song_versions (song_id)
    WHERE is_release;
