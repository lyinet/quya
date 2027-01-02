-- Inserts already carry created_at. Metadata edits have no timestamp on
-- song_versions, and deleting the newest leaf must not move activity backwards.
CREATE FUNCTION record_project_version_activity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (OLD.favorite, OLD.tags, OLD.is_release, OLD.satisfaction)
            IS NOT DISTINCT FROM (NEW.favorite, NEW.tags, NEW.is_release, NEW.satisfaction) THEN
            RETURN NULL;
        END IF;
    END IF;

    -- Use one timestamp for every row in the same batch statement.
    UPDATE projects AS p SET updated_at = statement_timestamp()
    FROM songs AS s
    WHERE s.id = OLD.song_id AND p.id = s.project_id AND p.user_id = s.user_id
        AND p.updated_at < statement_timestamp();
    RETURN NULL;
END;
$$;

CREATE TRIGGER project_version_activity
AFTER UPDATE OF favorite, tags, is_release, satisfaction OR DELETE ON song_versions
FOR EACH ROW EXECUTE FUNCTION record_project_version_activity();
