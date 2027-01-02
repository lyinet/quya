-- The write revision advances on checkout as well as on save. The head points
-- at a saved snapshot and may move backwards without reusing a write revision.
ALTER TABLE lyrics ADD COLUMN head_revision INTEGER NOT NULL DEFAULT 1
    CHECK (head_revision > 0 AND head_revision <= revision);

CREATE TABLE draft_snapshots (
    draft_id UUID NOT NULL REFERENCES lyrics(draft_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    parent_revision INTEGER CHECK (parent_revision > 0 AND parent_revision < revision),
    fork BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT fork OR parent_revision IS NOT NULL),
    sections JSONB NOT NULL,
    melody JSONB NOT NULL,
    alignment JSONB,
    PRIMARY KEY (draft_id, revision),
    FOREIGN KEY (draft_id, parent_revision) REFERENCES draft_snapshots(draft_id, revision)
);

-- Earlier edits were overwritten in place. Only the last saved state exists.
UPDATE lyrics SET head_revision = revision WHERE draft_id IS NOT NULL;
INSERT INTO draft_snapshots (draft_id, revision, sections, melody, alignment)
    SELECT draft_id, revision, sections, melody, alignment FROM lyrics WHERE draft_id IS NOT NULL;
