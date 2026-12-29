-- A turn and its reply are written together. A new turn invalidates the previous proposals.
CREATE TABLE producer_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    messages JSONB NOT NULL CHECK (
        jsonb_typeof(messages) = 'array'
        AND jsonb_array_length(messages) BETWEEN 2 AND 64
        AND jsonb_array_length(messages) % 2 = 0
    ),
    directions JSONB CHECK (
        jsonb_typeof(directions) = 'array' AND jsonb_array_length(directions) = 3
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX producer_sessions_recent_idx ON producer_sessions (user_id, updated_at DESC, id DESC);
