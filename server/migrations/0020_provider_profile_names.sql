-- NULL preserves the original localized, numbered label for existing copies.
ALTER TABLE provider_profile_copies ADD COLUMN custom_name TEXT
    CHECK (length(custom_name) BETWEEN 1 AND 40);

-- Two concurrent renames cannot claim the same name, even across tiers.
CREATE UNIQUE INDEX provider_profile_names_per_user
    ON provider_profile_copies (user_id, custom_name) WHERE custom_name IS NOT NULL;
