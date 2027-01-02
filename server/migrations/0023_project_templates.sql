-- Templates are immutable snapshots. Their JSON contains project/song/version
-- structure and lyric snapshots, never generation jobs or credit ledger rows.
CREATE TABLE project_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) <= 120 AND name ~ '[^[:space:]]'),
    description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
    snapshot JSONB NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    song_count INTEGER NOT NULL CHECK (song_count >= 0),
    version_count INTEGER NOT NULL CHECK (version_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX project_templates_user_created_idx
    ON project_templates (user_id, created_at DESC, id DESC);
