-- Project-level take rounds allow versions from different songs in one project.
CREATE TABLE project_take_rounds (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    round_id UUID NOT NULL DEFAULT gen_random_uuid(),
    a_version_id UUID NOT NULL REFERENCES song_versions(id) ON DELETE CASCADE,
    b_version_id UUID NOT NULL REFERENCES song_versions(id) ON DELETE CASCADE,
    winner_id UUID REFERENCES song_versions(id) ON DELETE CASCADE,
    loser_id UUID REFERENCES song_versions(id) ON DELETE CASCADE,
    played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    voted_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, round_id),
    CHECK (a_version_id <> b_version_id),
    CHECK ((winner_id IS NULL AND loser_id IS NULL) OR (winner_id IS NOT NULL AND loser_id IS NOT NULL AND winner_id <> loser_id))
);
CREATE INDEX project_take_rounds_history_idx ON project_take_rounds (user_id, project_id, played_at DESC, round_id DESC);
CREATE INDEX project_take_rounds_a_idx ON project_take_rounds (a_version_id);
CREATE INDEX project_take_rounds_b_idx ON project_take_rounds (b_version_id);
