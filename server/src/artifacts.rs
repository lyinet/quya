//! Job and attempt form an immutable object key. Never accept a client path.
use std::{future::Future, io, path::PathBuf};
use tokio::fs;
use uuid::Uuid;

pub trait ArtifactStore: Send + Sync {
    fn put(
        &self,
        job: Uuid,
        attempt: i32,
        bytes: &[u8],
    ) -> impl Future<Output = io::Result<()>> + Send;
    fn read(&self, job: Uuid, attempt: i32) -> impl Future<Output = io::Result<Vec<u8>>> + Send;
    fn discard(&self, job: Uuid, attempt: i32) -> impl Future<Output = io::Result<()>> + Send;
}

#[derive(Clone)]
pub struct LocalArtifacts(PathBuf);

impl LocalArtifacts {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self(root.into())
    }

    fn path(&self, job: Uuid, attempt: i32) -> PathBuf {
        self.0.join(format!("{job}-{attempt}.wav"))
    }
}

impl Default for LocalArtifacts {
    fn default() -> Self {
        Self::new("data/artifacts")
    }
}

impl ArtifactStore for LocalArtifacts {
    async fn put(&self, job: Uuid, attempt: i32, bytes: &[u8]) -> io::Result<()> {
        fs::create_dir_all(&self.0).await?;
        let path = self.path(job, attempt);
        fs::write(&path, bytes).await?;
        fs::File::open(path).await?.sync_all().await
    }

    async fn read(&self, job: Uuid, attempt: i32) -> io::Result<Vec<u8>> {
        fs::read(self.path(job, attempt)).await
    }

    async fn discard(&self, job: Uuid, attempt: i32) -> io::Result<()> {
        match fs::remove_file(self.path(job, attempt)).await {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cleanup_is_scoped_to_the_losing_attempt() {
        let root = std::env::temp_dir().join(format!("quya-attempts-{}", Uuid::new_v4()));
        let store = LocalArtifacts::new(&root);
        let job = Uuid::new_v4();
        let other = Uuid::new_v4();
        store.put(job, 1, b"old").await.unwrap();
        store.put(job, 2, b"new").await.unwrap();
        store.put(other, 1, b"other").await.unwrap();
        store.discard(job, 1).await.unwrap();
        store.discard(job, 1).await.unwrap();
        assert_eq!(
            store.read(job, 1).await.unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        assert_eq!(store.read(job, 2).await.unwrap(), b"new");
        assert_eq!(store.read(other, 1).await.unwrap(), b"other");
        store.discard(job, 2).await.unwrap();
        store.discard(other, 1).await.unwrap();
        fs::remove_dir(root).await.unwrap();
    }
}
