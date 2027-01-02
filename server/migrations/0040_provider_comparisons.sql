-- Only the latest pair per draft needs audio. Counters include its vote.
CREATE TABLE provider_comparisons (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    draft_id UUID NOT NULL REFERENCES lyrics(draft_id) ON DELETE CASCADE,
    version BIGINT NOT NULL CHECK (version > 0),
    pair JSONB NOT NULL CHECK (
        COALESCE(pair->>'first', '') <> '' AND COALESCE(pair->>'second', '') <> ''
        AND pair->>'first' <> pair->>'second'
    ),
    wins_a INTEGER NOT NULL CHECK (wins_a >= 0),
    wins_b INTEGER NOT NULL CHECK (wins_b >= 0),
    ties INTEGER NOT NULL CHECK (ties >= 0),
    PRIMARY KEY (user_id, draft_id)
);
CREATE INDEX provider_comparisons_draft_idx ON provider_comparisons(draft_id);
