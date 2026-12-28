use serde::Deserialize;
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{ChannelError, Channels, Page, Result, default_weight, label, weight};
use crate::domain::ChannelModel;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateModel {
    pub model: String,
    pub capabilities: Vec<String>,
    #[serde(default = "enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub priority: i32,
    #[serde(default = "default_weight")]
    pub weight: i32,
}

fn enabled() -> bool {
    true
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateModel {
    pub model: Option<String>,
    pub capabilities: Option<Vec<String>>,
    pub enabled: Option<bool>,
    pub priority: Option<i32>,
    pub weight: Option<i32>,
}

pub(super) const TYPES: &[&str] = &["text", "music", "image", "video"];
const FEATURES: &[&str] = &[
    "continue",
    "inpaint",
    "persona",
    "reference_audio",
    "cover",
    "stems",
    "lyrics",
    "instrumental",
];

pub(super) fn validate(values: &[String], require_type: bool) -> Result<()> {
    if values.is_empty() || values.len() > TYPES.len() + FEATURES.len() {
        return Err(ChannelError::Invalid("能力列表为空或过长"));
    }
    for (i, value) in values.iter().enumerate() {
        if values[..i].contains(value)
            || !(TYPES.contains(&value.as_str()) || FEATURES.contains(&value.as_str()))
        {
            return Err(ChannelError::Invalid("模型能力未知或重复"));
        }
    }
    if require_type && !values.iter().any(|v| TYPES.contains(&v.as_str())) {
        return Err(ChannelError::Invalid("模型至少需要一种服务类型"));
    }
    Ok(())
}

// Keep the S3 IDs and params of unchanged capabilities. The model row is locked by the write.
async fn set_capabilities(
    db: &mut PgConnection,
    channel_id: Uuid,
    model: &str,
    caps: &[String],
) -> Result<()> {
    validate(caps, true)?;
    sqlx::query(
        "DELETE FROM channel_capabilities
         WHERE channel_id=$1 AND model=$2 AND NOT (capability=ANY($3))",
    )
    .bind(channel_id)
    .bind(model)
    .bind(caps)
    .execute(&mut *db)
    .await?;
    sqlx::query(
        "INSERT INTO channel_capabilities (channel_id, model, capability)
         SELECT $1, $2, unnest($3::text[]) ON CONFLICT (channel_id,model,capability) DO NOTHING",
    )
    .bind(channel_id)
    .bind(model)
    .bind(caps)
    .execute(db)
    .await?;
    Ok(())
}

async fn overview(db: &mut PgConnection, channel_id: Uuid, id: Uuid) -> Result<ChannelModel> {
    Ok(
        sqlx::query_as("SELECT * FROM channel_model_overview WHERE channel_id=$1 AND id=$2")
            .bind(channel_id)
            .bind(id)
            .fetch_one(db)
            .await?,
    )
}

impl Channels {
    pub async fn create_model(&self, channel_id: Uuid, input: CreateModel) -> Result<ChannelModel> {
        let model = label(&input.model)?;
        let mut tx = self.0.begin().await?;
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO channel_models (channel_id, model, enabled, priority, weight)
             SELECT id, $2, $3, $4, $5 FROM channels WHERE id=$1 RETURNING id",
        )
        .bind(channel_id)
        .bind(model)
        .bind(input.enabled)
        .bind(input.priority)
        .bind(weight(input.weight)?)
        .fetch_one(&mut *tx)
        .await?;
        set_capabilities(&mut tx, channel_id, model, &input.capabilities).await?;
        let created = overview(&mut tx, channel_id, id).await?;
        tx.commit().await?;
        Ok(created)
    }

    pub async fn model(&self, channel_id: Uuid, id: Uuid) -> Result<ChannelModel> {
        let mut db = self.0.acquire().await?;
        overview(&mut db, channel_id, id).await
    }

    pub async fn models(&self, channel_id: Uuid, page: Page) -> Result<Vec<ChannelModel>> {
        self.get(channel_id).await?;
        Ok(sqlx::query_as(
            "SELECT * FROM channel_model_overview WHERE channel_id=$1
             ORDER BY priority DESC, model, id LIMIT $2 OFFSET $3",
        )
        .bind(channel_id)
        .bind(page.limit)
        .bind(page.offset)
        .fetch_all(&self.0)
        .await?)
    }

    pub async fn update_model(
        &self,
        channel_id: Uuid,
        id: Uuid,
        input: UpdateModel,
    ) -> Result<ChannelModel> {
        let mut tx = self.0.begin().await?;
        let model: String = sqlx::query_scalar(
            "UPDATE channel_models SET model=COALESCE($3,model), enabled=COALESCE($4,enabled),
                priority=COALESCE($5,priority), weight=COALESCE($6,weight), updated_at=clock_timestamp()
             WHERE channel_id=$1 AND id=$2 RETURNING model",
        ).bind(channel_id).bind(id).bind(input.model.as_deref().map(label).transpose()?)
        .bind(input.enabled).bind(input.priority).bind(input.weight.map(weight).transpose()?)
        .fetch_one(&mut *tx).await?;
        if let Some(caps) = input.capabilities {
            set_capabilities(&mut tx, channel_id, &model, &caps).await?;
        }
        let updated = overview(&mut tx, channel_id, id).await?;
        tx.commit().await?;
        Ok(updated)
    }

    pub async fn delete_model(&self, channel_id: Uuid, id: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM channel_models WHERE channel_id=$1 AND id=$2 RETURNING id")
            .bind(channel_id)
            .bind(id)
            .fetch_one(&self.0)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarations_need_a_type_and_unique_known_tags_but_queries_can_be_feature_only() {
        for kind in TYPES {
            assert!(validate(&[kind.to_string(), "inpaint".into()], true).is_ok());
        }
        for invalid in [
            vec![],
            vec!["music", "music"],
            vec!["text", "unknown"],
            vec!["continue"],
        ] {
            assert!(
                validate(
                    &invalid.into_iter().map(str::to_owned).collect::<Vec<_>>(),
                    true
                )
                .is_err()
            );
        }
        assert!(validate(&["continue".into()], false).is_ok());
    }
}
