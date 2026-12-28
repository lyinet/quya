-- Registration never grants credit administration rights.
ALTER TABLE users ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT false;

-- A full refund must always fit, even after more credits have been added.
ALTER TABLE credit_accounts ADD CONSTRAINT credit_accounts_total_fits
    CHECK (balance <= 9223372036854775807 - frozen);

ALTER TABLE credit_ledger
    ADD COLUMN admin_id UUID REFERENCES users(id),
    ADD COLUMN freeze_id UUID,
    ADD COLUMN released_amount BIGINT GENERATED ALWAYS AS
        (CASE WHEN freeze_id IS NOT NULL THEN -frozen_delta END) STORED,
    ADD CONSTRAINT credit_ledger_freeze_target UNIQUE (user_id, id, frozen_delta),
    -- Only a freeze has a positive frozen_delta. A settlement must release
    -- that exact amount, for the same user, at most once.
    ADD CONSTRAINT credit_ledger_freeze_fk FOREIGN KEY (user_id, freeze_id, released_amount)
        REFERENCES credit_ledger (user_id, id, frozen_delta),
    ADD CONSTRAINT credit_ledger_one_settlement UNIQUE (freeze_id),
    -- S3 allowed arbitrary kinds without an administrator or freeze reference.
    -- Preserve historical rows without inventing audit data, enforce all new writes.
    ADD CONSTRAINT credit_ledger_operation CHECK (
        octet_length(idempotency_key) BETWEEN 1 AND 128
        AND idempotency_key !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
        AND CASE kind
            WHEN 'top_up' THEN admin_id IS NOT NULL AND freeze_id IS NULL
                AND balance_delta > 0 AND frozen_delta = 0
            WHEN 'freeze' THEN admin_id IS NULL AND freeze_id IS NULL
                AND frozen_delta > 0 AND balance_delta = -frozen_delta
            WHEN 'settle' THEN admin_id IS NULL AND freeze_id IS NOT NULL
                AND frozen_delta < 0 AND balance_delta BETWEEN 0 AND -frozen_delta - 1
            WHEN 'refund' THEN admin_id IS NULL AND freeze_id IS NOT NULL
                AND frozen_delta < 0 AND balance_delta = -frozen_delta
            ELSE false
        END
    ) NOT VALID;
