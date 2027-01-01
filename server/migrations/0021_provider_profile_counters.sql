-- Keep allocating new references even after the last copy is deleted.
-- A stale tab must never be able to delete a replacement with the same ID.
CREATE TABLE provider_profile_counters (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_profile TEXT NOT NULL CHECK (provider_profile IN ('fast', 'balanced', 'high_quality')),
    last_number INTEGER NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (user_id, provider_profile)
);

INSERT INTO provider_profile_counters (user_id, provider_profile, last_number)
SELECT user_id, provider_profile, MAX(copy_number)
FROM provider_profile_copies
GROUP BY user_id, provider_profile;
