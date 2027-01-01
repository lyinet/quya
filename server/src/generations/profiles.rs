//! Account-scoped copies and defaults for the three immutable simulation profiles.
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use utoipa::ToSchema;

use super::{GenerationError, ProviderProfile, Workspace};

/// An account's single default. Omit the copy number for a built-in tier.
#[derive(Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DefaultProviderProfile {
    provider_profile: ProviderProfile,
    #[serde(
        default,
        deserialize_with = "super::present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = i32, required = false, minimum = 1)]
    provider_profile_copy: Option<i32>,
}

#[derive(Serialize, ToSchema)]
pub struct ProviderProfiles {
    copies: Vec<ProviderProfileCopy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_profile: Option<DefaultProviderProfile>,
}

impl ProviderProfiles {
    fn from_rows(rows: Vec<(String, Option<i32>, Option<String>, bool)>) -> Self {
        let mut copies = Vec::new();
        let mut default_profile = None;
        for (tier, number, name, is_default) in rows {
            let provider_profile = ProviderProfile::from(Some(tier));
            if is_default {
                default_profile = Some(DefaultProviderProfile {
                    provider_profile,
                    provider_profile_copy: number,
                });
            } else if let Some(number) = number {
                copies.push(provider_profile.named_copy(number, name));
            }
        }
        Self {
            copies,
            default_profile,
        }
    }
}

/// Only identify the source. A missing copy number selects a built-in profile.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DuplicateProviderProfile {
    provider_profile: ProviderProfile,
    #[schema(minimum = 1)]
    provider_profile_copy: Option<i32>,
}

/// Rename one existing copy, never a built-in or another account's profile.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RenameProviderProfile {
    provider_profile: ProviderProfile,
    #[schema(minimum = 1)]
    provider_profile_copy: i32,
    /// Measured in Unicode scalar values after trimming whitespace.
    #[schema(min_length = 1, max_length = 40)]
    name: String,
}

/// A built-in has no copy number and cannot be deleted.
#[derive(Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DeleteProviderProfile {
    provider_profile: ProviderProfile,
    #[schema(minimum = 1)]
    provider_profile_copy: i32,
}

#[derive(Serialize, ToSchema)]
pub struct DeletedProviderProfile {
    #[serde(flatten)]
    reference: DeleteProviderProfile,
    deleted: bool,
}

fn checked_name(input: &str) -> Result<&str, GenerationError> {
    let name = input.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if name.is_empty()
        || name.chars().count() > 40
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return Err(GenerationError::InvalidProfileName);
    }
    // Reserve built-ins and automatic labels in every locale, including future
    // ordinals. Duplicating a tier can then never shadow a custom name.
    for base in [
        "Fast",
        "Balanced",
        "High quality",
        "快速",
        "均衡",
        "高质量",
        "高品質",
    ] {
        let Some(rest) = name.strip_prefix(base) else {
            continue;
        };
        let (prefix, suffix) = if base.is_ascii() {
            (" (copy", ")")
        } else {
            ("（副本", "）")
        };
        if rest.is_empty()
            || rest
                .strip_prefix(prefix)
                .and_then(|s| s.strip_suffix(suffix))
                .is_some_and(|n| {
                    n.is_empty()
                        || n.strip_prefix(' ').is_some_and(|digits| {
                            !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
                        })
                })
        {
            return Err(GenerationError::ProfileNameTaken);
        }
    }
    Ok(name)
}

/// The tier and number together identify a copy within the current account.
#[derive(Serialize, ToSchema)]
pub struct ProviderProfileCopy {
    provider_profile: ProviderProfile,
    #[schema(minimum = 1)]
    provider_profile_copy: i32,
    /// Localize the English default only when renamed is absent.
    name: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    renamed: bool,
}

impl ProviderProfile {
    fn key(self) -> &'static str {
        match self {
            Self::Fast => "fast",
            Self::Balanced => "balanced",
            Self::HighQuality => "high_quality",
        }
    }

    fn named_copy(self, number: i32, custom: Option<String>) -> ProviderProfileCopy {
        let base = match self {
            Self::Fast => "Fast",
            Self::Balanced => "Balanced",
            Self::HighQuality => "High quality",
        };
        ProviderProfileCopy {
            provider_profile: self,
            provider_profile_copy: number,
            renamed: custom.is_some(),
            name: custom.unwrap_or_else(|| match number {
                1 => format!("{base} (copy)"),
                _ => format!("{base} (copy {number})"),
            }),
        }
    }
}

impl Workspace {
    pub async fn provider_profile_copies(&self) -> sqlx::Result<Vec<ProviderProfileCopy>> {
        Ok(self.provider_profiles().await?.copies)
    }

    pub async fn provider_profiles(&self) -> sqlx::Result<ProviderProfiles> {
        // One statement keeps the list and preference consistent even during deletion.
        let rows = sqlx::query_as(
            "SELECT provider_profile, copy_number, custom_name, FALSE AS is_default
             FROM provider_profile_copies WHERE user_id = $1
             UNION ALL
             SELECT provider_profile, copy_number, NULL, TRUE
             FROM provider_profile_defaults WHERE user_id = $1
             ORDER BY provider_profile, copy_number",
        )
        .bind(self.user_id)
        .fetch_all(&self.db)
        .await?;
        Ok(ProviderProfiles::from_rows(rows))
    }

    pub async fn set_default_provider_profile(
        &self,
        target: DefaultProviderProfile,
    ) -> Result<DefaultProviderProfile, GenerationError> {
        if target.provider_profile_copy.is_some_and(|n| n < 1) {
            return Err(GenerationError::InvalidProfileCopy);
        }
        // The composite FK checks ownership in the same write. A stale copy
        // cannot clear the current default, even if another tab just deleted it.
        sqlx::query(
            "INSERT INTO provider_profile_defaults (user_id, provider_profile, copy_number)
             VALUES ($1, $2, $3)
             ON CONFLICT (user_id) DO UPDATE
             SET provider_profile = excluded.provider_profile, copy_number = excluded.copy_number",
        )
        .bind(self.user_id)
        .bind(target.provider_profile.key())
        .bind(target.provider_profile_copy)
        .execute(&self.db)
        .await
        .map_err(|error| match error {
            sqlx::Error::Database(ref db) if db.is_foreign_key_violation() => {
                GenerationError::ProfileCopyNotFound
            }
            other => GenerationError::Database(other),
        })?;
        Ok(target)
    }

    pub(super) async fn default_profile_snapshot(
        &self,
        conn: &mut PgConnection,
    ) -> sqlx::Result<(ProviderProfile, Option<i32>, Option<String>)> {
        // Resolve the name at submission, never when the worker claims the job.
        let row: Option<(String, Option<i32>, Option<String>)> = sqlx::query_as(
            "SELECT d.provider_profile, d.copy_number, c.custom_name
             FROM provider_profile_defaults d
             LEFT JOIN provider_profile_copies c USING (user_id, provider_profile, copy_number)
             WHERE d.user_id = $1",
        )
        .bind(self.user_id)
        .fetch_optional(conn)
        .await?;
        Ok(row
            .map(|(tier, number, name)| (ProviderProfile::from(Some(tier)), number, name))
            .unwrap_or_default())
    }

    pub async fn rename_provider_profile(
        &self,
        input: RenameProviderProfile,
    ) -> Result<ProviderProfileCopy, GenerationError> {
        if input.provider_profile_copy < 1 {
            return Err(GenerationError::InvalidProfileCopy);
        }
        let name = checked_name(&input.name)?;
        let saved = sqlx::query_scalar(
            "UPDATE provider_profile_copies SET custom_name = $4
             WHERE user_id = $1 AND provider_profile = $2 AND copy_number = $3
             RETURNING custom_name",
        )
        .bind(self.user_id)
        .bind(input.provider_profile.key())
        .bind(input.provider_profile_copy)
        .bind(name)
        .fetch_one(&self.db)
        .await
        .map_err(|error| match error {
            sqlx::Error::Database(ref db) if db.is_unique_violation() => {
                GenerationError::ProfileNameTaken
            }
            other => GenerationError::Database(other),
        })?;
        Ok(input
            .provider_profile
            .named_copy(input.provider_profile_copy, Some(saved)))
    }

    pub async fn delete_provider_profile(
        &self,
        reference: DeleteProviderProfile,
    ) -> Result<DeletedProviderProfile, GenerationError> {
        if reference.provider_profile_copy < 1 {
            return Err(GenerationError::InvalidProfileCopy);
        }
        // A single scoped write. Existing jobs read their own params, never this row.
        let result = sqlx::query(
            "DELETE FROM provider_profile_copies
             WHERE user_id = $1 AND provider_profile = $2 AND copy_number = $3",
        )
        .bind(self.user_id)
        .bind(reference.provider_profile.key())
        .bind(reference.provider_profile_copy)
        .execute(&self.db)
        .await?;
        if result.rows_affected() == 0 {
            return Err(GenerationError::ProfileCopyNotFound);
        }
        Ok(DeletedProviderProfile {
            reference,
            deleted: true,
        })
    }

    pub(super) async fn require_profile_copy(
        &self,
        conn: &mut PgConnection,
        profile: ProviderProfile,
        number: i32,
    ) -> Result<Option<String>, GenerationError> {
        if number < 1 {
            return Err(GenerationError::InvalidProfileCopy);
        }
        let name = sqlx::query_scalar(
            "SELECT custom_name FROM provider_profile_copies
             WHERE user_id = $1 AND provider_profile = $2 AND copy_number = $3",
        )
        .bind(self.user_id)
        .bind(profile.key())
        .bind(number)
        .fetch_one(conn)
        .await?;
        Ok(name)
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
        // The upsert serializes allocation per owner and tier, including the
        // first copy. Deleting a copy never rolls its number back.
        let next: i32 = sqlx::query_scalar(
            "INSERT INTO provider_profile_counters (user_id, provider_profile, last_number)
             VALUES ($1, $2, 1)
             ON CONFLICT (user_id, provider_profile) DO UPDATE
             SET last_number = provider_profile_counters.last_number + 1
             RETURNING last_number",
        )
        .bind(self.user_id)
        .bind(tier.key())
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO provider_profile_copies (user_id, provider_profile, copy_number)
             VALUES ($1, $2, $3)",
        )
        .bind(self.user_id)
        .bind(tier.key())
        .bind(next)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(tier.named_copy(next, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn default_profile_is_a_strict_reference_and_absent_for_legacy_accounts() {
        let parse = |body| serde_json::from_value::<DefaultProviderProfile>(body);
        for body in [
            json!({"provider_profile":"balanced"}),
            json!({"provider_profile":"fast","provider_profile_copy":1}),
        ] {
            assert_eq!(json!(parse(body.clone()).unwrap()), body);
        }
        for body in [
            json!({}),
            json!({"provider_profile":"unknown"}),
            json!({"provider_profile":"fast","provider_profile_copy":null}),
            json!({"provider_profile":"fast","provider_profile_copy":1.5}),
            json!({"provider_profile":"fast","provider_profile_copy":"1"}),
            json!({"provider_profile":"fast","name":"Other"}),
            json!({"provider_profile":"fast","user_id":"other"}),
        ] {
            assert!(parse(body).is_err());
        }
        assert_eq!(
            json!(ProviderProfiles::from_rows(vec![])),
            json!({"copies":[]})
        );
    }

    #[test]
    fn default_profile_list_keeps_a_single_reference_separate_from_copies() {
        let named = ("fast".into(), Some(1), Some("Orbit".into()), false);
        let builtin = ("balanced".into(), None, None, true);
        let copy = ("fast".into(), Some(1), None, true);
        let legacy = json!(ProviderProfiles::from_rows(vec![named.clone()]));
        assert_eq!(
            legacy,
            json!({"copies":[{
                "provider_profile":"fast", "provider_profile_copy":1, "name":"Orbit", "renamed":true
            }]})
        );
        let list = json!(ProviderProfiles::from_rows(vec![builtin, named.clone()]));
        assert_eq!(list["copies"], legacy["copies"]);
        assert_eq!(
            list["default_profile"],
            json!({"provider_profile":"balanced"})
        );
        let switched = json!(ProviderProfiles::from_rows(vec![named, copy]));
        assert_eq!(switched["copies"], legacy["copies"]);
        assert_eq!(
            switched["default_profile"],
            json!({"provider_profile":"fast","provider_profile_copy":1})
        );
    }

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
                    json!(tier.named_copy(number, None)),
                    json!({
                        "name": format!("{label} {suffix}"),
                        "provider_profile": tier.key(), "provider_profile_copy": number
                    })
                );
            }
        }
    }

    #[test]
    fn rename_validates_trimmed_unicode_names_and_reserves_localized_labels() {
        assert_eq!(
            checked_name("\u{feff} 夜曲 🎧 \u{3000}").unwrap(),
            "夜曲 🎧"
        );
        let limit = "🎧".repeat(40);
        assert_eq!(checked_name(&limit).unwrap(), limit);
        for name in [
            "",
            " \t\u{3000}",
            "a\0b",
            "a\nb",
            "x\u{2028}y",
            &"🎧".repeat(41),
        ] {
            assert!(matches!(
                checked_name(name),
                Err(GenerationError::InvalidProfileName)
            ));
        }
        for name in [
            "Fast",
            "Balanced (copy)",
            "High quality (copy 12)",
            "快速（副本）",
            "均衡（副本 3）",
            "高质量（副本）",
            "高品質（副本 2）",
        ] {
            assert!(matches!(
                checked_name(name),
                Err(GenerationError::ProfileNameTaken)
            ));
        }
        assert_eq!(checked_name("Fast sketch").unwrap(), "Fast sketch");
        assert_eq!(
            json!(ProviderProfile::Fast.named_copy(2, Some("夜曲".into()))),
            json!({"provider_profile":"fast","provider_profile_copy":2,"name":"夜曲","renamed":true})
        );
    }

    #[test]
    fn rename_accepts_only_the_copy_reference_and_new_name() {
        let parse = serde_json::from_value::<RenameProviderProfile>;
        let body = json!({"provider_profile":"fast", "provider_profile_copy":2, "name":"Orbit"});
        assert!(parse(body.clone()).is_ok());
        for key in ["provider_profile", "provider_profile_copy", "name"] {
            let mut invalid = body.clone();
            invalid.as_object_mut().unwrap().remove(key);
            assert!(parse(invalid).is_err());
        }
        for key in [
            "user_id",
            "api_key",
            "token",
            "headers",
            "simulate_failure",
            "renamed",
        ] {
            let mut invalid = body.clone();
            invalid[key] = json!(null);
            assert!(parse(invalid).is_err());
        }
    }

    #[test]
    fn delete_requires_an_exact_copy_reference_and_confirms_its_identity() {
        let parse = serde_json::from_value::<DeleteProviderProfile>;
        let body = json!({"provider_profile":"fast", "provider_profile_copy":2});
        let reference = parse(body.clone()).unwrap();
        assert_eq!(
            json!(DeletedProviderProfile {
                reference,
                deleted: true
            }),
            json!({"provider_profile":"fast", "provider_profile_copy":2, "deleted":true})
        );
        for invalid in [
            json!({"provider_profile":"fast"}),
            json!({"provider_profile_copy":1}),
            json!({"provider_profile":"unknown","provider_profile_copy":1}),
            json!({"provider_profile":"fast","provider_profile_copy":null}),
            json!({"provider_profile":"fast","provider_profile_copy":1.5}),
            json!({"provider_profile":"fast","provider_profile_copy":"1"}),
        ] {
            assert!(parse(invalid).is_err());
        }
        for key in ["user_id", "name", "deleted", "renamed"] {
            let mut invalid = body.clone();
            invalid[key] = json!(null);
            assert!(parse(invalid).is_err());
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
