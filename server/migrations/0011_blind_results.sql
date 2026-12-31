-- A round belongs to one listener. Both previews must belong to the same song.
CREATE TABLE blind_results (
    user_id UUID NOT NULL,
    round_id UUID NOT NULL,
    song_id UUID NOT NULL,
    winner_id UUID NOT NULL,
    loser_id UUID NOT NULL,
    played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, round_id),
    CHECK (winner_id <> loser_id),
    FOREIGN KEY (user_id, song_id) REFERENCES songs(user_id, id) ON DELETE CASCADE,
    FOREIGN KEY (song_id, winner_id) REFERENCES song_versions(song_id, id) ON DELETE CASCADE,
    FOREIGN KEY (song_id, loser_id) REFERENCES song_versions(song_id, id) ON DELETE CASCADE
);
CREATE INDEX blind_results_recent_idx ON blind_results (user_id, played_at DESC, round_id DESC);
CREATE INDEX blind_results_winner_idx ON blind_results (user_id, song_id, winner_id);
CREATE INDEX blind_results_loser_idx ON blind_results (user_id, song_id, loser_id);

-- Derive totals from all rounds, independently of the recent history limit.
CREATE VIEW blind_scores AS
SELECT user_id, song_id, version_id, count(*) FILTER (WHERE won) AS blind_wins, count(*) AS blind_total
FROM (
    SELECT user_id, song_id, winner_id AS version_id, TRUE AS won FROM blind_results
    UNION ALL
    SELECT user_id, song_id, loser_id, FALSE FROM blind_results
) AS appearances
GROUP BY user_id, song_id, version_id;
