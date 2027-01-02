SELECT p.id FROM projects p
WHERE p.user_id = $1 AND p.deleted_at IS NULL AND p.id = COALESCE($2, (
    SELECT s.project_id FROM song_versions v JOIN songs s ON s.id = v.song_id
    WHERE v.id = $3 AND s.user_id = $1
))
FOR SHARE OF p
