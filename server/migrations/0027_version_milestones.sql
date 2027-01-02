-- Multiple milestones may coexist on a song, independently of its release.
ALTER TABLE song_versions ADD COLUMN milestone BOOLEAN NOT NULL DEFAULT FALSE;
