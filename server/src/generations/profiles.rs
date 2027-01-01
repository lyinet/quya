//! Account-scoped copies of the three immutable simulation profiles.
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use utoipa::ToSchema;

use super::{GenerationError, ProviderProfile, Workspace};

/// Only identify the source. A missing copy number selects a built-in profile.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DuplicateProviderProfile {
    provider_profile: ProviderProfile,
    #[schema(minimum = 1)]
    provider_profile_copy: Option<i32>,
}

/// The tier and number together identify a copy within the current account.
#[derive(Serialize, ToSchema)]
pub struct ProviderProfileCopy {
    provider_profile: ProviderProfile,
    #[schema(minimum = 1)]
    provider_profile_copy: i32,
    /// English display name. Clients can localize it from the tier and number.
    name: String,
}

impl ProviderProfile {
    fn key(self) -> &'static str {
        match self {
            Self::Fast => "fast",
            Self::Balanced => "balanced",
            Self::HighQuality => "high_quality",
        }
    }

    fn named_copy(self, number: i32) -> ProviderProfileCopy {
        let base = match self {
            Self::Fast => "Fast",
            Self::Balanced => "Balanced",
            Self::HighQuality => "High quality",
        };
        ProviderProfileCopy {
            provider_profile: self,
            provider_profile_copy: number,
            name: match number {
                1 => format!("{base} (copy)"),
                _ => format!("{base} (copy {number})"),
            },
        }
    }
}

impl Workspace {
    pub async fn provider_profile_copies(&self) -> sqlx::Result<Vec<ProviderProfileCopy>> {
        let rows: Vec<(String, i32)> = sqlx::query_as(
            "SELECT provider_profile, copy_number FROM provider_profile_copies
             WHERE user_id = $1 ORDER BY provider_profile, copy_number",
        )
        .bind(self.user_id)
        .fetch_all(&self.db)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(tier, number)| ProviderProfile::from(Some(tier)).named_copy(number))
            .collect())
    }

    pub(super) async fn require_profile_copy(
        &self,
        conn: &mut PgConnection,
        profile: ProviderProfile,
        number: i32,
    ) -> Result<(), GenerationError> {
        if number < 1 {
            return Err(GenerationError::InvalidProfileCopy);
        }
        sqlx::query(
            "SELECT 1 FROM provider_profile_copies
             WHERE user_id = $1 AND provider_profile = $2 AND copy_number = $3",
        )
        .bind(self.user_id)
        .bind(profile.key())
        .bind(number)
        .fetch_one(conn)
        .await?;
        Ok(())
    }

    pub async fn duplicate_provider_profile(
        &self,
        source: DuplicateProviderProfile,
    ) -> Result<ProviderProfileCopy, GenerationError> {
        let mut tx = self.db.begin().await?;
        let tier = source.provider_profile;
        if let Some(number) = source.provider_profile_copy {
            self.require_profile_copy(&mut tx, tier, number).await?;
        }
        // Serialize naming per account, including the first copy when no copy
        // row exists yet. A copy of a copy uses the same base name and sequence.
        sqlx::query("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE")
            .bind(self.user_id)
            .fetch_one(&mut *tx)
            .await?;
        let next = sqlx::query_scalar(
            "INSERT INTO provider_profile_copies (user_id, provider_profile, copy_number)
             SELECT $1, $2, COALESCE(MAX(copy_number), 0) + 1
             FROM provider_profile_copies WHERE user_id = $1 AND provider_profile = $2
             RETURNING copy_number",
        )
        .bind(self.user_id)
        .bind(tier.key())
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(tier.named_copy(next))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn provider_profile_copy_names_and_fields_are_deterministic() {
        for (tier, label) in [
            (ProviderProfile::Fast, "Fast"),
            (ProviderProfile::Balanced, "Balanced"),
            (ProviderProfile::HighQuality, "High quality"),
        ] {
            assert_eq!(json!(tier), tier.key());
            for (number, suffix) in [(1, "(copy)"), (2, "(copy 2)"), (12, "(copy 12)")] {
                assert_eq!(
                    json!(tier.named_copy(number)),
                    json!({
                        "name": format!("{label} {suffix}"),
                        "provider_profile": tier.key(), "provider_profile_copy": number
                    })
                );
            }
        }
    }

    #[test]
    fn provider_profile_duplicate_accepts_only_a_source_reference() {
        let parse = serde_json::from_value::<DuplicateProviderProfile>;
        let mut source = json!({"provider_profile": "fast"});
        assert!(
            parse(source.clone())
                .unwrap()
                .provider_profile_copy
                .is_none()
        );
        source["provider_profile_copy"] = json!(2);
        assert_eq!(
            parse(source.clone()).unwrap().provider_profile_copy,
            Some(2)
        );
        for field in [
            "api_key",
            "token",
            "secret",
            "headers",
            "name",
            "user_id",
            "simulate_failure",
        ] {
            let mut invalid = source.clone();
            invalid[field] = json!(null);
            assert!(parse(invalid).is_err());
        }
        assert!(parse(json!({})).is_err());
        assert!(parse(json!({"provider_profile": "live"})).is_err());
    }
}
