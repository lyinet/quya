-- Version byte, 96-bit nonce, encrypted credential and 128-bit authentication tag.
ALTER TABLE channels
    ADD COLUMN api_key_ciphertext BYTEA CHECK (octet_length(api_key_ciphertext) BETWEEN 30 AND 4125),
    ADD COLUMN health_status TEXT NOT NULL DEFAULT 'unknown'
        CHECK (health_status IN ('unknown', 'healthy', 'unhealthy')),
    ADD COLUMN checked_at TIMESTAMPTZ,
    ADD CONSTRAINT channel_check_time CHECK ((health_status = 'unknown') = (checked_at IS NULL));

-- Read paths never need to transfer the encrypted credential.
CREATE VIEW channel_overview AS
    SELECT id, name, base_url, enabled, priority, weight, created_at, updated_at,
           CASE WHEN api_key_ciphertext IS NOT NULL THEN '********' END AS api_key_masked,
           health_status, checked_at
    FROM channels;

CREATE TABLE channel_models (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    model TEXT NOT NULL CHECK (btrim(model) <> ''),
    enabled BOOLEAN NOT NULL DEFAULT true,
    priority INTEGER NOT NULL DEFAULT 0,
    weight INTEGER NOT NULL DEFAULT 1 CHECK (weight > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (channel_id, model)
);

-- Keep S3 capability IDs and per-capability limits, including on model renames.
INSERT INTO channel_models (channel_id, model)
    SELECT DISTINCT channel_id, model FROM channel_capabilities;
ALTER TABLE channel_capabilities
    ADD CONSTRAINT channel_capabilities_model_fk FOREIGN KEY (channel_id, model)
        REFERENCES channel_models(channel_id, model) ON UPDATE CASCADE ON DELETE CASCADE;

CREATE VIEW channel_model_overview AS
    SELECT m.*, ARRAY(
        SELECT cc.capability FROM channel_capabilities cc
        WHERE cc.channel_id = m.channel_id AND cc.model = m.model
        ORDER BY cc.capability
    ) AS capabilities
    FROM channel_models m;
