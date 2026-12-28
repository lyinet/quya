-- Keep ownership on both projects and songs so the database can also check
-- user-scoped links from jobs and gene profiles without application joins.
CREATE TABLE projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) <= 120 AND name ~ '[^[:space:]]'),
    description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, id)
);
CREATE INDEX projects_user_created_idx ON projects (user_id, created_at DESC, id DESC);

CREATE TABLE songs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    project_id UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(title) <= 120 AND title ~ '[^[:space:]]'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id) ON DELETE CASCADE,
    UNIQUE (user_id, id)
);
CREATE INDEX songs_project_created_idx ON songs (project_id, created_at DESC, id DESC);

CREATE TABLE channels (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    base_url TEXT NOT NULL CHECK (btrim(base_url) <> ''),
    enabled BOOLEAN NOT NULL DEFAULT false,
    priority INTEGER NOT NULL DEFAULT 0,
    weight INTEGER NOT NULL DEFAULT 1 CHECK (weight > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE channel_capabilities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    model TEXT NOT NULL CHECK (btrim(model) <> ''),
    capability TEXT NOT NULL CHECK (btrim(capability) <> ''),
    params JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
    UNIQUE (channel_id, model, capability)
);

CREATE TABLE generation_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id UUID,
    channel_id UUID REFERENCES channels(id),
    kind TEXT NOT NULL CHECK (btrim(kind) <> ''),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    params JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
    result JSONB CHECK (jsonb_typeof(result) = 'object'),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    cost_credits BIGINT NOT NULL DEFAULT 0 CHECK (cost_credits >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, song_id) REFERENCES songs(user_id, id) ON DELETE CASCADE,
    UNIQUE (song_id, id)
);
CREATE INDEX generation_jobs_queued_idx ON generation_jobs (created_at, id) WHERE status = 'queued';
CREATE INDEX generation_jobs_user_idx ON generation_jobs (user_id, created_at DESC);

CREATE TABLE song_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    song_id UUID NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL CHECK (version_number > 0),
    parent_version_id UUID CHECK (parent_version_id <> id),
    generation_job_id UUID,
    change_summary TEXT NOT NULL DEFAULT '' CHECK (char_length(change_summary) <= 2000),
    params JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
    genes JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(genes) = 'object'),
    model TEXT,
    audio_url TEXT,
    cost_credits BIGINT NOT NULL DEFAULT 0 CHECK (cost_credits >= 0),
    satisfaction SMALLINT CHECK (satisfaction BETWEEN 1 AND 5),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (song_id, version_number),
    UNIQUE (song_id, id),
    CONSTRAINT song_versions_parent_fk
        FOREIGN KEY (song_id, parent_version_id) REFERENCES song_versions(song_id, id),
    FOREIGN KEY (song_id, generation_job_id) REFERENCES generation_jobs(song_id, id)
);
CREATE INDEX song_versions_parent_idx ON song_versions (parent_version_id);

-- A version owns its own structured lyric snapshot. Line-level flags live in sections.
CREATE TABLE lyrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL UNIQUE REFERENCES song_versions(id) ON DELETE CASCADE,
    sections JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sections) = 'array'),
    forbidden_words TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE music_genes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id UUID,
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    genes JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(genes) = 'object'),
    actual_genes JSONB CHECK (jsonb_typeof(actual_genes) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, song_id) REFERENCES songs(user_id, id) ON DELETE CASCADE
);
CREATE INDEX music_genes_user_idx ON music_genes (user_id, created_at DESC);

CREATE TABLE inspirations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (btrim(kind) <> ''),
    content TEXT NOT NULL CHECK (btrim(content) <> ''),
    tags TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX inspirations_user_idx ON inspirations (user_id, created_at DESC, id DESC);

CREATE TABLE credit_accounts (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
    frozen BIGINT NOT NULL DEFAULT 0 CHECK (frozen >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- balance and frozen are separate buckets. A reservation moves credits between them.
CREATE TABLE credit_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES credit_accounts(user_id),
    kind TEXT NOT NULL CHECK (btrim(kind) <> ''),
    balance_delta BIGINT NOT NULL,
    frozen_delta BIGINT NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (balance_delta <> 0 OR frozen_delta <> 0),
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX credit_ledger_user_created_idx ON credit_ledger (user_id, created_at DESC, id DESC);
