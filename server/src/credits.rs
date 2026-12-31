//! Internal credit mutations. The workspace identifies the actor. Only an
//! administrator may select a different account, and only for a top-up.
use sqlx::PgConnection;
use thiserror::Error;
use uuid::Uuid;

use crate::{
    domain::{CreditAccount, CreditLedgerEntry},
    repository::Workspace,
};

#[derive(Debug, Error)]
pub enum CreditError {
    #[error("administrator privileges required")]
    NotAdmin,
    #[error("credit recipient not found")]
    UserNotFound,
    #[error("invalid credit amount")]
    InvalidAmount,
    #[error("invalid idempotency key")]
    InvalidKey,
    #[error("idempotency key already used for a different operation")]
    IdempotencyConflict,
    #[error("insufficient available credits")]
    InsufficientBalance,
    #[error("credit total exceeds the supported range")]
    Overflow,
    #[error("freeze not found")]
    FreezeNotFound,
    #[error("freeze already settled")]
    AlreadySettled,
    #[error("frozen balance is inconsistent with the ledger")]
    InconsistentBalance,
    #[error("credit database operation failed")]
    Database(#[from] sqlx::Error),
}

use CreditError::*;

type Result<T> = std::result::Result<T, CreditError>;

#[derive(Clone, Copy)]
pub(crate) enum Operation {
    TopUp { admin_id: Uuid, amount: i64 },
    Freeze { amount: i64 },
    Settle { freeze_id: Uuid, cost: i64 },
}

impl Operation {
    fn validate(self, key: &str) -> Result<()> {
        if key.is_empty()
            || key.len() > 128
            || key.trim() != key
            || key.chars().any(char::is_control)
        {
            return Err(InvalidKey);
        }
        match self {
            Self::TopUp { amount, .. } | Self::Freeze { amount } if amount <= 0 => {
                Err(InvalidAmount)
            }
            Self::Settle { cost, .. } if cost < 0 => Err(InvalidAmount),
            _ => Ok(()),
        }
    }

    // Reconstruct the original request from the immutable entry, independent
    // of the current account balance and whether a freeze is still open.
    fn matches(self, entry: &CreditLedgerEntry) -> bool {
        match self {
            Self::TopUp { admin_id, amount } => {
                entry.kind == "top_up"
                    && entry.admin_id == Some(admin_id)
                    && entry.balance_delta == amount
            }
            Self::Freeze { amount } => {
                entry.kind == "freeze"
                    && entry.frozen_delta == amount
                    && entry.balance_delta == -amount
            }
            Self::Settle { freeze_id, cost } => {
                entry.kind == if cost == 0 { "refund" } else { "settle" }
                    && entry.freeze_id == Some(freeze_id)
                    && entry.frozen_delta.checked_add(entry.balance_delta) == Some(-cost)
            }
        }
    }
}

struct Posting {
    kind: &'static str,
    balance_delta: i64,
    frozen_delta: i64,
    admin_id: Option<Uuid>,
    freeze_id: Option<Uuid>,
}

impl Posting {
    async fn prepare(db: &mut PgConnection, user_id: Uuid, op: Operation) -> Result<Self> {
        match op {
            Operation::TopUp { admin_id, amount } => Ok(Self {
                kind: "top_up",
                balance_delta: amount,
                frozen_delta: 0,
                admin_id: Some(admin_id),
                freeze_id: None,
            }),
            Operation::Freeze { amount } => Ok(Self {
                kind: "freeze",
                balance_delta: -amount,
                frozen_delta: amount,
                admin_id: None,
                freeze_id: None,
            }),
            Operation::Settle { freeze_id, cost } => {
                let (held, settled): (i64, bool) = sqlx::query_as(
                    "SELECT f.held_amount, EXISTS (
                         SELECT 1 FROM credit_ledger WHERE freeze_id = f.id
                     ) FROM credit_ledger f
                     WHERE f.user_id = $1 AND f.id = $2 AND f.held_amount IS NOT NULL",
                )
                .bind(user_id)
                .bind(freeze_id)
                .fetch_optional(db)
                .await?
                .ok_or(FreezeNotFound)?;
                if settled {
                    return Err(AlreadySettled);
                }
                Self::settlement(freeze_id, held, cost)
            }
        }
    }

    fn settlement(freeze_id: Uuid, held: i64, cost: i64) -> Result<Self> {
        if held <= 0 || !(0..=held).contains(&cost) {
            return Err(InvalidAmount);
        }
        Ok(Self {
            kind: if cost == 0 { "refund" } else { "settle" },
            balance_delta: held - cost,
            frozen_delta: -held,
            admin_id: None,
            freeze_id: Some(freeze_id),
        })
    }

    fn apply(&self, account: &CreditAccount) -> Result<(i64, i64)> {
        // Both buckets are nonnegative. Check the source before the destination:
        // a missing hold must not look like an overflow on the refund.
        if self.balance_delta < -account.balance {
            return Err(InsufficientBalance);
        }
        if self.frozen_delta < -account.frozen {
            return Err(InconsistentBalance);
        }
        let balance = account
            .balance
            .checked_add(self.balance_delta)
            .ok_or(Overflow)?;
        let frozen = account
            .frozen
            .checked_add(self.frozen_delta)
            .ok_or(Overflow)?;
        // Keep enough headroom to refund every outstanding freeze.
        balance.checked_add(frozen).ok_or(Overflow)?;
        Ok((balance, frozen))
    }
}

impl Workspace {
    /// The caller's admin role is checked in the same transaction as the credit.
    pub async fn admin_top_up(
        &self,
        recipient: Uuid,
        amount: i64,
        key: &str,
    ) -> Result<CreditLedgerEntry> {
        self.post_credit(
            recipient,
            Operation::TopUp {
                admin_id: self.user_id,
                amount,
            },
            key,
        )
        .await
    }

    /// Move available credits to frozen. Keep the returned entry ID for settlement.
    pub async fn freeze(&self, amount: i64, key: &str) -> Result<CreditLedgerEntry> {
        self.post_credit(self.user_id, Operation::Freeze { amount }, key)
            .await
    }

    /// Close one freeze. Charge the actual cost and restore the unused remainder.
    pub async fn settle(&self, freeze_id: Uuid, cost: i64, key: &str) -> Result<CreditLedgerEntry> {
        self.post_credit(self.user_id, Operation::Settle { freeze_id, cost }, key)
            .await
    }

    /// A full refund is a zero-cost settlement, including for idempotent retries.
    pub async fn refund(&self, freeze_id: Uuid, key: &str) -> Result<CreditLedgerEntry> {
        self.settle(freeze_id, 0, key).await
    }

    async fn post_credit(
        &self,
        user_id: Uuid,
        op: Operation,
        key: &str,
    ) -> Result<CreditLedgerEntry> {
        let mut tx = self.db.begin().await?;
        let entry = post_in(&mut tx, user_id, op, key).await?;
        tx.commit().await?;
        Ok(entry)
    }
}

// Share the caller's transaction with job submission or terminal status.
pub(crate) async fn post_in(
    conn: &mut PgConnection,
    user_id: Uuid,
    op: Operation,
    key: &str,
) -> Result<CreditLedgerEntry> {
    op.validate(key)?;
    if let Operation::TopUp { admin_id, .. } = op {
        let admin =
            sqlx::query_scalar::<_, bool>("SELECT is_admin FROM users WHERE id = $1 FOR SHARE")
                .bind(admin_id)
                .fetch_optional(&mut *conn)
                .await?;
        if admin != Some(true) {
            return Err(NotAdmin);
        }
    }
    sqlx::query(
        "INSERT INTO credit_accounts (user_id)
                     SELECT id FROM users WHERE id = $1 ON CONFLICT DO NOTHING",
    )
    .bind(user_id)
    .execute(&mut *conn)
    .await?;
    // Serialize all operations for this account before checking for retries.
    let account = sqlx::query_as::<_, CreditAccount>(
        "SELECT * FROM credit_accounts WHERE user_id = $1 FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(UserNotFound)?;
    if let Some(entry) = sqlx::query_as::<_, CreditLedgerEntry>(
        "SELECT * FROM credit_ledger WHERE user_id = $1 AND idempotency_key = $2",
    )
    .bind(user_id)
    .bind(key)
    .fetch_optional(&mut *conn)
    .await?
    {
        if !op.matches(&entry) {
            return Err(IdempotencyConflict);
        }
        return Ok(entry);
    }

    let posting = Posting::prepare(conn, user_id, op).await?;
    let (balance, frozen) = posting.apply(&account)?;
    // now() is the transaction start time, possibly before a lock wait.
    let updated_at: time::OffsetDateTime = sqlx::query_scalar(
        "UPDATE credit_accounts SET balance = $2, frozen = $3,
                 updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
             WHERE user_id = $1 RETURNING updated_at",
    )
    .bind(user_id)
    .bind(balance)
    .bind(frozen)
    .fetch_one(&mut *conn)
    .await?;
    let entry = sqlx::query_as(
        "INSERT INTO credit_ledger (user_id, kind, balance_delta, frozen_delta,
                                        admin_id, freeze_id, idempotency_key, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *",
    )
    .bind(user_id)
    .bind(posting.kind)
    .bind(posting.balance_delta)
    .bind(posting.frozen_delta)
    .bind(posting.admin_id)
    .bind(posting.freeze_id)
    .bind(key)
    .bind(updated_at)
    .fetch_one(&mut *conn)
    .await?;
    Ok(entry)
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::OffsetDateTime;

    fn account(balance: i64, frozen: i64) -> CreditAccount {
        CreditAccount {
            user_id: Uuid::nil(),
            balance,
            frozen,
            updated_at: OffsetDateTime::UNIX_EPOCH,
        }
    }

    #[test]
    fn settlement_conserves_all_but_the_actual_cost() {
        for held in 1..=50 {
            for cost in 0..=held {
                let posting = Posting::settlement(Uuid::nil(), held, cost).unwrap();
                let (balance, frozen) = posting.apply(&account(7, held + 5)).unwrap();
                assert_eq!((balance, frozen), (7 + held - cost, 5));
                assert_eq!(posting.balance_delta + posting.frozen_delta, -cost);
                assert_eq!(posting.kind == "refund", cost == 0);
            }
        }
        for cost in [-1, 21, i64::MAX] {
            assert!(matches!(
                Posting::settlement(Uuid::nil(), 20, cost),
                Err(InvalidAmount)
            ));
        }
    }

    #[test]
    fn insufficient_funds_take_precedence_even_when_all_credits_are_frozen() {
        let posting = Posting {
            kind: "freeze",
            balance_delta: -1,
            frozen_delta: 1,
            admin_id: None,
            freeze_id: None,
        };
        assert!(matches!(
            posting.apply(&account(0, i64::MAX)),
            Err(InsufficientBalance)
        ));
    }

    #[test]
    fn retries_require_the_same_action_freeze_and_cost() {
        let freeze_id = Uuid::new_v4();
        let entry = CreditLedgerEntry {
            id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            kind: "settle".into(),
            balance_delta: 4,
            frozen_delta: -10,
            admin_id: None,
            freeze_id: Some(freeze_id),
            idempotency_key: "job:finish".into(),
            created_at: OffsetDateTime::UNIX_EPOCH,
        };
        let settle = |freeze_id, cost| Operation::Settle { freeze_id, cost };
        assert!(settle(freeze_id, 6).matches(&entry));
        assert!(!settle(freeze_id, 7).matches(&entry));
        assert!(!settle(Uuid::new_v4(), 6).matches(&entry));
        assert!(!Operation::Freeze { amount: 10 }.matches(&entry));
    }

    #[test]
    fn invalid_amounts_and_keys_are_rejected_before_writing() {
        let freeze = Operation::Freeze { amount: 1 };
        for key in [
            "",
            "  ",
            " prefix",
            "suffix ",
            "a\0b",
            "a\nb",
            &"a".repeat(129),
        ] {
            assert!(matches!(freeze.validate(key), Err(InvalidKey)));
        }
        assert!(freeze.validate(&"a".repeat(128)).is_ok());
        for amount in [i64::MIN, -1, 0] {
            for op in [
                Operation::Freeze { amount },
                Operation::TopUp {
                    admin_id: Uuid::nil(),
                    amount,
                },
            ] {
                assert!(matches!(op.validate("a"), Err(InvalidAmount)));
            }
        }
        let negative = Operation::Settle {
            freeze_id: Uuid::nil(),
            cost: i64::MIN,
        };
        assert!(matches!(negative.validate("a"), Err(InvalidAmount)));
    }
}
