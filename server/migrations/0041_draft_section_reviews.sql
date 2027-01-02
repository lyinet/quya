-- Private, draft-scoped threads. A removed section keeps its discussion with a
-- null position. Purging the draft clears both threads and their badge counts.
CREATE TABLE draft_section_reviews (
    draft_id UUID PRIMARY KEY REFERENCES lyrics(draft_id) ON DELETE CASCADE,
    version BIGINT NOT NULL CHECK (version > 0),
    threads JSONB NOT NULL CHECK (
        jsonb_typeof(threads) = 'array' AND jsonb_array_length(threads) BETWEEN 1 AND 500
    ),
    counts JSONB NOT NULL CHECK (
        COALESCE(jsonb_typeof(counts->'sections'), '') = 'array'
        AND jsonb_array_length(counts->'sections') BETWEEN 1 AND 32
        AND COALESCE(CAST(counts->>'orphaned' AS INTEGER), -1) BETWEEN 0 AND jsonb_array_length(threads)
    )
);
