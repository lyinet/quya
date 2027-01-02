-- The server derives line counts and bar occupancy from the same saved sections.
ALTER TABLE lyrics ADD COLUMN alignment JSONB
    CHECK (alignment IS NULL OR jsonb_typeof(alignment) = 'object');
