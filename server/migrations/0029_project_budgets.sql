ALTER TABLE projects
    ADD COLUMN budget_credits BIGINT NOT NULL DEFAULT 100
        CHECK (budget_credits >= 0);
