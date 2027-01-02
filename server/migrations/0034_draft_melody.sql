-- One ordered melody per draft, saved atomically with its lyrics and revision.
ALTER TABLE lyrics ADD COLUMN melody JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(melody) = 'array' AND jsonb_array_length(melody) <= 512);
