//! Global configuration used by administrators and the internal generation router.
mod crypto;
mod health;
mod models;
mod routing;

use serde::Deserialize;
use sqlx::{Executor, FromRow, Postgres, postgres::PgRow};
use thiserror::Error;
use utoipa::ToSchema;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{
    domain::Channel,
    repository::{Channels, Page},
};
pub use crypto::ChannelCipher;
pub use models::{CreateModel, UpdateModel};
pub use routing::Route;

#[derive(Debug, Error)]
pub enum ChannelError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("渠道或模型名称重复，或渠道仍有任务引用")]
    Conflict,
    #[error("渠道配置已变更，请重新检查")]
    Stale,
    #[error("渠道密钥不可用")]
    Crypto,
    #[error("渠道数据库操作失败")]
    Database(#[source] sqlx::Error),
}

impl From<sqlx::Error> for ChannelError {
    fn from(error: sqlx::Error) -> Self {
        match error.as_database_error().and_then(|e| e.code()).as_deref() {
            Some("23505" | "23503") => Self::Conflict,
            Some("23514" | "22021" | "22P05") => Self::Invalid("渠道或模型参数无效"),
            _ => Self::Database(error),
        }
    }
}

type Result<T> = std::result::Result<T, ChannelError>;

fn label(value: &str) -> Result<&str> {
    let value = value.trim();
    if !(1..=120).contains(&value.chars().count()) || value.contains(char::is_control) {
        return Err(ChannelError::Invalid("名称应为 1 到 120 个有效字符"));
    }
    Ok(value)
}

fn weight(value: i32) -> Result<i32> {
    if value < 1 {
        return Err(ChannelError::Invalid("权重必须为正整数"));
    }
    Ok(value)
}

fn default_weight() -> i32 {
    1
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateChannel {
    pub name: String,
    pub base_url: String,
    #[schema(write_only)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub priority: i32,
    #[serde(default = "default_weight")]
    pub weight: i32,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateChannel {
    pub name: Option<String>,
    pub base_url: Option<String>,
    #[schema(write_only)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub enabled: Option<bool>,
    pub priority: Option<i32>,
    pub weight: Option<i32>,
}

fn encrypt(
    key: Option<String>,
    cipher: Option<&ChannelCipher>,
    id: Uuid,
    base_url: &str,
) -> Result<Option<Vec<u8>>> {
    key.map(Zeroizing::new)
        .map(|value| {
            cipher
                .ok_or(ChannelError::Crypto)?
                .encrypt(id, base_url, &value)
        })
        .transpose()
}

// S3 accepted arbitrary URLs, including credentials and query strings. Never
// expose those through list, detail, mutation or probe responses.
fn read_channel(row: PgRow) -> sqlx::Result<Channel> {
    let mut channel = Channel::from_row(&row)?;
    if health::base_url(&channel.base_url).is_err() {
        channel.base_url.clear();
    }
    Ok(channel)
}

async fn overview(db: impl Executor<'_, Database = Postgres>, id: Uuid) -> sqlx::Result<Channel> {
    sqlx::query("SELECT * FROM channel_overview WHERE id=$1")
        .bind(id)
        .try_map(read_channel)
        .fetch_one(db)
        .await
}

impl Channels {
    /// The original repository entry point creates a disabled channel without a key.
    pub async fn create(&self, name: &str, base_url: &str) -> sqlx::Result<Channel> {
        let invalid = |e: ChannelError| sqlx::Error::InvalidArgument(e.to_string());
        let name = label(name).map_err(invalid)?;
        let url = health::base_url(base_url).map_err(invalid)?;
        let mut tx = self.0.begin().await?;
        let id = sqlx::query_scalar(
            "INSERT INTO channels (name, base_url) VALUES ($1, $2) RETURNING id",
        )
        .bind(name)
        .bind(url)
        .fetch_one(&mut *tx)
        .await?;
        let channel = overview(&mut *tx, id).await?;
        tx.commit().await?;
        Ok(channel)
    }

    pub async fn get(&self, id: Uuid) -> sqlx::Result<Channel> {
        overview(&self.0, id).await
    }

    pub async fn create_channel(
        &self,
        input: CreateChannel,
        cipher: Option<&ChannelCipher>,
    ) -> Result<Channel> {
        let id = Uuid::new_v4();
        let url = health::base_url(&input.base_url)?;
        let encrypted = encrypt(input.api_key, cipher, id, &url)?;
        let mut tx = self.0.begin().await?;
        sqlx::query(
            "INSERT INTO channels (id, name, base_url, enabled, priority, weight, api_key_ciphertext)
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(id).bind(label(&input.name)?).bind(url).bind(input.enabled)
        .bind(input.priority).bind(weight(input.weight)?).bind(encrypted)
        .execute(&mut *tx).await?;
        let channel = overview(&mut *tx, id).await?;
        tx.commit().await?;
        Ok(channel)
    }

    pub async fn list(&self, page: Page) -> Result<Vec<Channel>> {
        Ok(sqlx::query(
            "SELECT * FROM channel_overview ORDER BY priority DESC, name, id LIMIT $1 OFFSET $2",
        )
        .bind(page.limit)
        .bind(page.offset)
        .try_map(read_channel)
        .fetch_all(&self.0)
        .await?)
    }

    pub async fn update_channel(
        &self,
        id: Uuid,
        input: UpdateChannel,
        cipher: Option<&ChannelCipher>,
    ) -> Result<Channel> {
        if input.api_key.is_some() && input.clear_api_key {
            return Err(ChannelError::Invalid("不能同时设置和清除 API Key"));
        }
        let mut tx = self.0.begin().await?;
        let (old_url, has_key): (String, bool) = sqlx::query_as(
            "SELECT base_url, api_key_ciphertext IS NOT NULL FROM channels WHERE id=$1 FOR UPDATE",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        let url = input
            .base_url
            .as_deref()
            .map(health::base_url)
            .transpose()?;
        let moved = url.as_ref().is_some_and(|url| *url != old_url);
        let replace_key = (has_key && input.clear_api_key) || input.api_key.is_some();
        if moved && has_key && !replace_key {
            return Err(ChannelError::Invalid("修改地址时需重新设置或清除 API Key"));
        }
        if url.is_none() && (input.api_key.is_some() || input.enabled == Some(true)) {
            health::base_url(&old_url)?;
        }
        let encrypted = encrypt(
            input.api_key,
            cipher,
            id,
            url.as_deref().unwrap_or(&old_url),
        )?;
        sqlx::query(
            "UPDATE channels SET name=COALESCE($2,name), base_url=COALESCE($3,base_url),
                enabled=COALESCE($4,enabled), priority=COALESCE($5,priority), weight=COALESCE($6,weight),
                api_key_ciphertext=CASE WHEN $7 THEN $8 ELSE api_key_ciphertext END,
                health_status=CASE WHEN $9 THEN 'unknown' ELSE health_status END,
                checked_at=CASE WHEN $9 THEN NULL ELSE checked_at END, updated_at=clock_timestamp()
             WHERE id=$1",
        ).bind(id).bind(input.name.as_deref().map(label).transpose()?).bind(url)
        .bind(input.enabled).bind(input.priority).bind(input.weight.map(weight).transpose()?)
        .bind(replace_key).bind(encrypted).bind(moved || replace_key)
        .execute(&mut *tx).await?;
        let channel = overview(&mut *tx, id).await?;
        tx.commit().await?;
        Ok(channel)
    }

    pub async fn delete_channel(&self, id: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM channels WHERE id=$1 RETURNING id")
            .bind(id)
            .fetch_one(&self.0)
            .await?;
        Ok(())
    }
}
