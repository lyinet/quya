WITH owned AS (
    SELECT v.id, v.song_id
    FROM song_versions v JOIN active_songs s ON s.id = v.song_id
    WHERE s.user_id = $1 AND v.id IN ($2, $3)
)
SELECT a.song_id = b.song_id AS same_song,
       v.id, v.song_id, v.version_number, v.created_at, v.cost_credits,
       v.model, v.params, l.sections
FROM owned a JOIN owned b ON a.id = $2 AND b.id = $3 AND a.id <> b.id
LEFT JOIN song_versions v ON a.song_id = b.song_id AND v.id IN (a.id, b.id)
LEFT JOIN lyrics l ON l.version_id = v.id
ORDER BY CASE WHEN v.id = a.id THEN 0 ELSE 1 END
