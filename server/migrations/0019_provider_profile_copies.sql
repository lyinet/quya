-- S35 profiles have one setting (the simulation tier). The ordinal is also
-- the localized name suffix. No channel metadata or arbitrary JSON is stored.
CREATE TABLE provider_profile_copies (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_profile TEXT NOT NULL CHECK (provider_profile IN ('fast', 'balanced', 'high_quality')),
    copy_number INTEGER NOT NULL CHECK (copy_number > 0),
    PRIMARY KEY (user_id, provider_profile, copy_number)
);
