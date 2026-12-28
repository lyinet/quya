use std::{env, io::ErrorKind, net::SocketAddr, sync::Arc};

use quya_server::channels::ChannelCipher;
use tracing_subscriber::EnvFilter;
use zeroize::Zeroizing;

#[derive(Clone, Default)]
pub struct ChannelSettings {
    pub cipher: Option<Arc<ChannelCipher>>,
    pub allow_loopback: bool,
}

impl ChannelSettings {
    fn load() -> Result<Self, &'static str> {
        let key = Zeroizing::new(setting("QUYA_CHANNEL_ENCRYPTION_KEY", "")?);
        let cipher = if key.is_empty() {
            None
        } else {
            Some(Arc::new(ChannelCipher::from_hex(&key)?))
        };
        let allow_loopback = match setting("QUYA_CHANNEL_ALLOW_LOOPBACK", "0")?.as_str() {
            "0" => false,
            "1" => true,
            _ => return Err("QUYA_CHANNEL_ALLOW_LOOPBACK 应为 0 或 1"),
        };
        Ok(Self {
            cipher,
            allow_loopback,
        })
    }
}

pub struct Config {
    pub channels: ChannelSettings,
    pub bind_addr: SocketAddr,
    pub database_url: String,
    pub jwt_secret: String,
    pub log_filter: EnvFilter,
}

impl Config {
    pub fn load() -> Result<Self, &'static str> {
        // 仅加载工作目录的 .env，保留进程中已有的配置。错误信息不回显文件内容。
        match dotenvy::from_path(".env") {
            Ok(()) => {}
            Err(dotenvy::Error::Io(err)) if err.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err("无法读取或解析 .env"),
        }
        let config = Self::parse(
            &setting("QUYA_BIND_ADDR", "127.0.0.1:3000")?,
            &setting("RUST_LOG", "info,tower_http=debug")?,
        )?;
        let database_url = setting(
            "QUYA_DATABASE_URL",
            "postgres://quya@127.0.0.1:5432/quya_dev",
        )?;
        let jwt_secret = setting(
            "QUYA_JWT_SECRET",
            "replace-this-development-secret-before-deploying",
        )?;
        if jwt_secret.trim().len() < 32 {
            return Err("QUYA_JWT_SECRET 至少需要 32 个字符");
        }
        Ok(Self {
            database_url,
            jwt_secret,
            channels: ChannelSettings::load()?,
            ..config
        })
    }

    fn parse(addr: &str, log: &str) -> Result<Self, &'static str> {
        let bind_addr: SocketAddr = addr.parse().map_err(|_| "QUYA_BIND_ADDR 应为 IP:端口")?;
        // 端口 0 由操作系统动态分配，前端代理无法从配置得知实际端口。
        if bind_addr.port() == 0 {
            return Err("QUYA_BIND_ADDR 端口必须在 1 到 65535 之间");
        }
        Ok(Self {
            bind_addr,
            channels: ChannelSettings::default(),
            database_url: String::new(),
            jwt_secret: String::new(),
            log_filter: EnvFilter::try_new(log).map_err(|_| "RUST_LOG 过滤器无效")?,
        })
    }
}

fn setting(name: &str, default: &str) -> Result<String, &'static str> {
    match env::var(name) {
        Ok(value) => Ok(value),
        Err(env::VarError::NotPresent) => Ok(default.to_owned()),
        Err(env::VarError::NotUnicode(_)) => Err("配置必须使用 UTF-8"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bind_address_and_rejects_invalid_config() {
        let config = Config::parse("127.0.0.1:9000", "info").unwrap();
        assert_eq!(config.bind_addr.port(), 9000);
        assert!(Config::parse("localhost", "info").is_err());
        assert!(Config::parse("127.0.0.1:9000", "quya_server=invalid").is_err());
    }

    #[test]
    fn rejects_ephemeral_ports_for_the_dev_proxy() {
        for addr in ["127.0.0.1:0", "[::1]:0"] {
            assert!(Config::parse(addr, "info").is_err());
        }
        assert!(Config::parse("[::1]:65535", "info").is_ok());
    }
}
