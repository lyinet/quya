-- Each version belongs to exactly one song and therefore one workspace owner.
ALTER TABLE song_versions ADD COLUMN favorite BOOLEAN NOT NULL DEFAULT FALSE;
