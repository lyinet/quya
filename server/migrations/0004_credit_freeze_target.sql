-- S3 allowed positive frozen_delta on arbitrary rows, including malformed
-- freezes. Preserve the rows, but only an equal transfer can back a release.
ALTER TABLE credit_ledger DROP CONSTRAINT credit_ledger_freeze_fk;
ALTER TABLE credit_ledger
    DROP CONSTRAINT credit_ledger_freeze_target,
    ADD COLUMN held_amount BIGINT GENERATED ALWAYS AS (
        CASE WHEN kind = 'freeze' AND frozen_delta > 0
                  AND balance_delta::numeric + frozen_delta = 0
             THEN frozen_delta END
    ) STORED;

ALTER TABLE credit_ledger
    ADD CONSTRAINT credit_ledger_freeze_target UNIQUE (user_id, id, held_amount),
    ADD CONSTRAINT credit_ledger_freeze_fk FOREIGN KEY (user_id, freeze_id, released_amount)
        REFERENCES credit_ledger (user_id, id, held_amount);
