-- Existing and newly created versions start untagged. Tags belong to this version only.
ALTER TABLE song_versions ADD COLUMN tags TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(tags) <= 12);
