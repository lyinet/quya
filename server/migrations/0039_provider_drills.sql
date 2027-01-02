-- One bounded drill log per account. The first entry is the dispatch decision.
-- No job, hold or draft is rewritten when routing changes.
CREATE TABLE provider_drills (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    revision BIGINT NOT NULL CHECK (revision > 0),
    records JSONB NOT NULL CHECK (
        jsonb_array_length(records) BETWEEN 1 AND 20
        AND COALESCE(records->0->>'active', '') IN ('mock_a','mock_b')
    )
);
