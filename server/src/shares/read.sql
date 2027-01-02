SELECT p.name AS project_name, a.expires_at, clock_timestamp() AS checked_at, s.title AS song_title,
       v.version_number, v.is_release, l.revision, l.sections
FROM share_links a
JOIN projects p ON p.id = a.project_id AND p.deleted_at IS NULL
LEFT JOIN songs s ON s.project_id = p.id AND s.user_id = p.user_id
LEFT JOIN song_versions v ON v.song_id = s.id
LEFT JOIN lyrics l ON l.version_id = v.id
WHERE a.token_hash = $1 AND a.expires_at > clock_timestamp()
  AND (a.version_id IS NULL OR v.id = a.version_id)
ORDER BY s.title, s.id, v.version_number DESC
