-- Existing lyrics are not editable drafts. Only the draft workflow sets this ID.
ALTER TABLE lyrics
    ADD COLUMN draft_id UUID UNIQUE,
    ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
