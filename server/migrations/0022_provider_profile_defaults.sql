-- No row means no default, including for accounts created before S40.
-- A NULL ordinal denotes a built-in. Copies must belong to the same owner.
CREATE TABLE provider_profile_defaults (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    provider_profile TEXT NOT NULL CHECK (provider_profile IN ('fast', 'balanced', 'high_quality')),
    copy_number INTEGER CHECK (copy_number > 0),
    FOREIGN KEY (user_id, provider_profile, copy_number)
        REFERENCES provider_profile_copies (user_id, provider_profile, copy_number)
        ON DELETE CASCADE
);
