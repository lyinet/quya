-- A merge is a new branch off parent_revision (left) with a second source (right).
-- Both sources must be older snapshots of this same draft.
ALTER TABLE draft_snapshots ADD COLUMN merge_revision INTEGER
    CHECK (merge_revision IS NULL OR
        (fork AND parent_revision IS NOT NULL AND merge_revision <> parent_revision
         AND merge_revision > 0 AND merge_revision < revision));

ALTER TABLE draft_snapshots ADD FOREIGN KEY (draft_id, merge_revision)
    REFERENCES draft_snapshots(draft_id, revision);
