//! Bounded, non-generating check of the provider's model list.
use std::{net::IpAddr, time::Duration};

use reqwest::{
    Client, Url,
    header::{AUTHORIZATION, HeaderValue},
    redirect::Policy,
};
use sqlx::FromRow;
use time::OffsetDateTime;
use tokio::{net::lookup_host, time::timeout};
use uuid::Uuid;
use zeroize::Zeroizing;

use super::{Channel, ChannelCipher, ChannelError, Channels, Result, overview};

fn ip_literal(url: &Url) -> Option<IpAddr> {
    url.host_str()?.trim_matches(['[', ']']).parse().ok()
}

pub(super) fn base_url(raw: &str) -> Result<String> {
    let invalid = ChannelError::Invalid("渠道地址应为无凭据、查询参数或片段的 HTTPS 地址");
    if raw.len() > 2048
        || raw.contains(['\\', '?', '#'])
        || raw.contains(char::is_whitespace)
        || raw.contains(char::is_control)
    {
        return Err(invalid);
    }
    let url = Url::parse(raw).map_err(|_| ChannelError::Invalid("渠道地址无效"))?;
    let local = ip_literal(&url).is_some_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || (url.scheme() == "http" && local))
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
    {
        return Err(invalid);
    }
    let normalized = url.as_str().trim_end_matches('/');
    // Percent encoding can make the stored URL longer than the original input.
    if normalized.len() > 2048 {
        return Err(invalid);
    }
    Ok(normalized.to_owned())
}

// Do not let a provider URL turn the server into a probe of the internal network.
// Limit IPv6 to global unicast and exclude special/documentation/transition prefixes.
fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => !matches!(
            v4.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        IpAddr::V6(v6) => {
            let [a, b, ..] = v6.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

async fn probe(base: &str, key: Option<&[u8]>, allow_loopback: bool) -> Option<bool> {
    let url = Url::parse(&format!("{}/models", base_url(base).ok()?)).ok()?;
    let host = url.host_str()?.trim_matches(['[', ']']);
    let port = url.port_or_known_default()?;
    let mut client = Client::builder().no_proxy().redirect(Policy::none());
    if let Some(ip) = ip_literal(&url) {
        if !(public(ip) || (allow_loopback && ip.is_loopback())) {
            return None;
        }
    } else {
        let addresses: Vec<_> = lookup_host((host, port)).await.ok()?.collect();
        if addresses.is_empty() || addresses.iter().any(|a| !public(a.ip())) {
            return None;
        }
        // Pin the vetted resolution while retaining the hostname for TLS and Host.
        client = client.resolve_to_addrs(host, &addresses);
    }
    let mut request = client.build().ok()?.get(url);
    if let Some(key) = key {
        let value = Zeroizing::new([b"Bearer ".as_slice(), key].concat());
        let mut header = HeaderValue::from_bytes(&value).ok()?;
        header.set_sensitive(true);
        request = request.header(AUTHORIZATION, header);
    }
    Some(request.send().await.ok()?.status().is_success())
}

#[derive(FromRow)]
struct Target {
    base_url: String,
    api_key_ciphertext: Option<Vec<u8>>,
    updated_at: OffsetDateTime,
}

impl Channels {
    pub async fn check_health(
        &self,
        id: Uuid,
        cipher: Option<&ChannelCipher>,
        allow_loopback: bool,
    ) -> Result<Channel> {
        let target: Target = sqlx::query_as(
            "SELECT base_url, api_key_ciphertext, updated_at FROM channels WHERE id=$1",
        )
        .bind(id)
        .fetch_one(&self.0)
        .await?;
        let key = target
            .api_key_ciphertext
            .map(|data| {
                cipher
                    .ok_or(ChannelError::Crypto)?
                    .decrypt(id, &target.base_url, &data)
            })
            .transpose()?;
        let healthy = matches!(
            timeout(
                Duration::from_secs(5),
                probe(
                    &target.base_url,
                    key.as_ref().map(|v| v.as_slice()),
                    allow_loopback
                )
            )
            .await,
            Ok(Some(true))
        );
        // No locks or DB connections held during DNS or HTTP. Discard obsolete results.
        let mut tx = self.0.begin().await?;
        let updated = sqlx::query(
            "UPDATE channels SET health_status=$2, checked_at=clock_timestamp(), updated_at=clock_timestamp()
             WHERE id=$1 AND updated_at=$3",
        ).bind(id).bind(if healthy { "healthy" } else { "unhealthy" })
        .bind(target.updated_at).execute(&mut *tx).await?;
        if updated.rows_affected() == 0 {
            return Err(ChannelError::Stale);
        }
        let result = overview(&mut *tx, id).await?;
        tx.commit().await?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destinations_are_canonical_and_sensitive_url_parts_are_rejected() {
        assert_eq!(
            base_url("https://EXAMPLE.test/v1/").unwrap(),
            "https://example.test/v1"
        );
        assert!(base_url(&format!("https://example.test/{}", "芽".repeat(300))).is_err());
        for invalid in [
            "http://example.test",
            "https://user@example.test",
            "https://example.test?q",
            "https://example.test/#fragment",
            "file:///tmp",
            "https://example.test/\n",
        ] {
            assert!(base_url(invalid).is_err());
        }
        for value in [
            "0.0.0.0",
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.0.1",
            "169.254.1.1",
            "100.64.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "fe80::1",
            "fd00::1",
            "2001:db8::1",
            "2002:7f00:1::",
        ] {
            assert!(!public(value.parse().unwrap()), "{value}");
        }
        assert!(public("1.1.1.1".parse().unwrap()));
        assert!(public("2606:4700:4700::1111".parse().unwrap()));
    }
}
