//! Only the channel service handles encrypted credentials. No plaintext display or Debug.
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey},
    rand::{SecureRandom, SystemRandom},
};
use uuid::Uuid;
use zeroize::Zeroizing;

use super::ChannelError;

pub struct ChannelCipher(LessSafeKey);

const VERSION: u8 = 1;

impl ChannelCipher {
    pub fn from_hex(value: &str) -> Result<Self, &'static str> {
        const ERROR: &str = "QUYA_CHANNEL_ENCRYPTION_KEY 应为 32 字节随机值的 64 位十六进制编码";
        let mut key = Zeroizing::new([0u8; 32]);
        hex::decode_to_slice(value, &mut key[..]).map_err(|_| ERROR)?;
        let key = UnboundKey::new(&AES_256_GCM, &key[..]).map_err(|_| ERROR)?;
        Ok(Self(LessSafeKey::new(key)))
    }

    fn context(id: Uuid, base_url: &str) -> Aad<Vec<u8>> {
        Aad::from([&[VERSION][..], id.as_bytes(), base_url.as_bytes()].concat())
    }

    pub(super) fn encrypt(
        &self,
        id: Uuid,
        url: &str,
        value: &str,
    ) -> Result<Vec<u8>, ChannelError> {
        if !(1..=4096).contains(&value.len())
            || !value.bytes().all(|b| b.is_ascii_graphic())
            || value == "********"
        {
            return Err(ChannelError::Invalid("API Key 无效"));
        }
        let mut nonce = [0; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| ChannelError::Crypto)?;
        let mut data = Vec::with_capacity(1 + NONCE_LEN + value.len() + AES_256_GCM.tag_len());
        data.push(VERSION);
        data.extend_from_slice(&nonce);
        data.extend_from_slice(value.as_bytes());
        let tag = self
            .0
            .seal_in_place_separate_tag(
                Nonce::assume_unique_for_key(nonce),
                Self::context(id, url),
                &mut data[1 + NONCE_LEN..],
            )
            .map_err(|_| ChannelError::Crypto)?;
        data.extend_from_slice(tag.as_ref());
        Ok(data)
    }

    pub(super) fn decrypt(
        &self,
        id: Uuid,
        url: &str,
        data: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, ChannelError> {
        let error = || ChannelError::Crypto;
        if data.first() != Some(&VERSION) || data.len() <= 1 + NONCE_LEN + AES_256_GCM.tag_len() {
            return Err(error());
        }
        let nonce = Nonce::try_assume_unique_for_key(&data[1..=NONCE_LEN]).map_err(|_| error())?;
        let mut value = Zeroizing::new(data[1 + NONCE_LEN..].to_vec());
        let len = self
            .0
            .open_in_place(nonce, Self::context(id, url), &mut value)
            .map_err(|_| error())?
            .len();
        value.truncate(len);
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cipher() -> ChannelCipher {
        ChannelCipher::from_hex(&hex::encode(rand::random::<[u8; 32]>())).unwrap()
    }

    #[test]
    fn authenticated_round_trip_is_randomized_and_bound_to_channel_and_destination() {
        let key = cipher();
        let id = Uuid::new_v4();
        let url = "https://example.test";
        let value = Uuid::new_v4().to_string();
        let mut sealed = key.encrypt(id, url, &value).unwrap();
        assert!(sealed != key.encrypt(id, url, &value).unwrap());
        assert!(!sealed.windows(value.len()).any(|w| w == value.as_bytes()));
        assert!(key.decrypt(id, url, &sealed).unwrap().as_slice() == value.as_bytes());
        assert!(key.decrypt(Uuid::new_v4(), url, &sealed).is_err());
        assert!(key.decrypt(id, "https://other.test", &sealed).is_err());
        assert!(cipher().decrypt(id, url, &sealed).is_err());
        assert!(key.decrypt(id, url, &sealed[..8]).is_err());
        for index in [0, 1, 1 + NONCE_LEN, sealed.len() - 1] {
            sealed[index] ^= 1;
            assert!(key.decrypt(id, url, &sealed).is_err());
            sealed[index] ^= 1;
        }
    }

    #[test]
    fn rejects_invalid_config_and_non_header_values_including_mask() {
        assert!(ChannelCipher::from_hex("").is_err());
        assert!(ChannelCipher::from_hex(&"x".repeat(64)).is_err());
        assert!(ChannelCipher::from_hex(&Uuid::new_v4().simple().to_string()).is_err());
        let key = cipher();
        for value in ["", "********", " ", "\r\n", &"x".repeat(4097)] {
            assert!(key.encrypt(Uuid::new_v4(), "", value).is_err());
        }
    }
}
