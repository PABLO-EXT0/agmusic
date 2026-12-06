use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::RwLock;

use tracing::warn;

use crate::error::{AppError, AppResult};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const KEYRING_SERVICE: &str = "com.agmusic.app";

/// Abstraction for storing sensitive credentials (OAuth tokens, API keys, cookies).
pub trait SecretStore: Send + Sync {
    fn set_secret(&self, key: &str, value: &str) -> AppResult<()>;
    fn get_secret(&self, key: &str) -> AppResult<Option<String>>;
    fn delete_secret(&self, key: &str) -> AppResult<()>;
    fn has_secret(&self, key: &str) -> AppResult<bool>;
}

fn validate_key(key: &str) -> AppResult<()> {
    if key.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "secret key cannot be empty".to_string(),
        ));
    }
    Ok(())
}

/// Thread-safe in-memory [`SecretStore`] used in unit tests and mobile fallback.
#[derive(Debug, Default)]
pub struct MemorySecretStore {
    entries: RwLock<HashMap<String, String>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for MemorySecretStore {
    fn set_secret(&self, key: &str, value: &str) -> AppResult<()> {
        validate_key(key)?;
        let mut guard = self
            .entries
            .write()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        guard.insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn get_secret(&self, key: &str) -> AppResult<Option<String>> {
        validate_key(key)?;
        let guard = self
            .entries
            .read()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        Ok(guard.get(key).cloned())
    }

    fn delete_secret(&self, key: &str) -> AppResult<()> {
        validate_key(key)?;
        let mut guard = self
            .entries
            .write()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        guard.remove(key);
        Ok(())
    }

    fn has_secret(&self, key: &str) -> AppResult<bool> {
        validate_key(key)?;
        let guard = self
            .entries
            .read()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        Ok(guard.contains_key(key))
    }
}

/// Persistent JSON file-backed [`SecretStore`] for app-private mobile storage (Android/iOS).
#[derive(Debug)]
pub struct FileSecretStore {
    path: PathBuf,
    entries: RwLock<HashMap<String, String>>,
}

impl FileSecretStore {
    /// Opens or creates a JSON secret store at `path`.
    pub fn open(path: impl Into<PathBuf>) -> AppResult<Self> {
        let path = path.into();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|err| {
                    AppError::SecretStore(format!("failed to create secret store dir: {err}"))
                })?;
            }
        }

        let entries = if path.exists() {
            let raw = std::fs::read_to_string(&path).map_err(|err| {
                AppError::SecretStore(format!("failed to read secret store file: {err}"))
            })?;
            if raw.trim().is_empty() {
                HashMap::new()
            } else {
                serde_json::from_str(&raw).map_err(|err| {
                    AppError::SecretStore(format!("failed to parse secret store file: {err}"))
                })?
            }
        } else {
            HashMap::new()
        };

        Ok(Self {
            path,
            entries: RwLock::new(entries),
        })
    }

    fn persist(&self, map: &HashMap<String, String>) -> AppResult<()> {
        let json = serde_json::to_string(map)
            .map_err(|err| AppError::SecretStore(format!("failed to serialize secrets: {err}")))?;
        let mut tmp_os = self.path.as_os_str().to_os_string();
        tmp_os.push(".tmp");
        let tmp_path = PathBuf::from(tmp_os);

        std::fs::write(&tmp_path, json.as_bytes()).map_err(|err| {
            AppError::SecretStore(format!("failed to write temp secret file: {err}"))
        })?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = std::fs::Permissions::from_mode(0o600);
            let _ = std::fs::set_permissions(&tmp_path, perms);
        }

        std::fs::rename(&tmp_path, &self.path).map_err(|err| {
            AppError::SecretStore(format!("failed to replace secret store file: {err}"))
        })?;
        Ok(())
    }
}

impl SecretStore for FileSecretStore {
    fn set_secret(&self, key: &str, value: &str) -> AppResult<()> {
        validate_key(key)?;
        let mut guard = self
            .entries
            .write()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        guard.insert(key.to_string(), value.to_string());
        self.persist(&guard)
    }

    fn get_secret(&self, key: &str) -> AppResult<Option<String>> {
        validate_key(key)?;
        let guard = self
            .entries
            .read()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        Ok(guard.get(key).cloned())
    }

    fn delete_secret(&self, key: &str) -> AppResult<()> {
        validate_key(key)?;
        let mut guard = self
            .entries
            .write()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        if guard.remove(key).is_some() {
            self.persist(&guard)?;
        }
        Ok(())
    }

    fn has_secret(&self, key: &str) -> AppResult<bool> {
        validate_key(key)?;
        let guard = self
            .entries
            .read()
            .map_err(|_| AppError::SecretStore("secret store lock poisoned".to_string()))?;
        Ok(guard.contains_key(key))
    }
}

/// Desktop OS keyring implementation backed by `keyring` (Secret Service / Keychain / Credential Manager).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(Debug, Default)]
pub struct OsKeyringSecretStore;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
impl OsKeyringSecretStore {
    fn entry(key: &str) -> AppResult<keyring::Entry> {
        validate_key(key)?;
        keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|err| AppError::SecretStore(err.to_string()))
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
impl SecretStore for OsKeyringSecretStore {
    fn set_secret(&self, key: &str, value: &str) -> AppResult<()> {
        let entry = Self::entry(key)?;
        entry
            .set_password(value)
            .map_err(|err| AppError::SecretStore(err.to_string()))
    }

    fn get_secret(&self, key: &str) -> AppResult<Option<String>> {
        let entry = Self::entry(key)?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(AppError::SecretStore(err.to_string())),
        }
    }

    fn delete_secret(&self, key: &str) -> AppResult<()> {
        let entry = Self::entry(key)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(AppError::SecretStore(err.to_string())),
        }
    }

    fn has_secret(&self, key: &str) -> AppResult<bool> {
        Ok(self.get_secret(key)?.is_some())
    }
}

/// Composite [`SecretStore`] that prefers `primary` (OS keyring) and falls back to `fallback`
/// (app-private JSON file) when the OS keyring rejects values (such as cookies > 2560 UTF-16 bytes
/// on Windows Credential Manager) or lacks a running secret service daemon.
#[derive(Debug)]
pub struct HybridSecretStore<P, F> {
    primary: P,
    fallback: F,
}

impl<P, F> HybridSecretStore<P, F> {
    pub fn new(primary: P, fallback: F) -> Self {
        Self { primary, fallback }
    }
}

impl<P: SecretStore, F: SecretStore> SecretStore for HybridSecretStore<P, F> {
    fn set_secret(&self, key: &str, value: &str) -> AppResult<()> {
        validate_key(key)?;
        match self.primary.set_secret(key, value) {
            Ok(()) => {
                let _ = self.fallback.delete_secret(key);
                Ok(())
            }
            Err(primary_err) => {
                warn!(
                    key = %key,
                    error = %primary_err,
                    "primary OS secret store failed; storing secret in fallback file store"
                );
                self.fallback.set_secret(key, value)?;
                let _ = self.primary.delete_secret(key);
                Ok(())
            }
        }
    }

    fn get_secret(&self, key: &str) -> AppResult<Option<String>> {
        validate_key(key)?;
        if let Ok(Some(val)) = self.primary.get_secret(key) {
            return Ok(Some(val));
        }
        self.fallback.get_secret(key)
    }

    fn delete_secret(&self, key: &str) -> AppResult<()> {
        validate_key(key)?;
        let primary_res = self.primary.delete_secret(key);
        let fallback_res = self.fallback.delete_secret(key);
        match (primary_res, fallback_res) {
            (Ok(()), Ok(())) => Ok(()),
            (Err(_), Ok(())) => Ok(()),
            (_, Err(err)) => Err(err),
        }
    }

    fn has_secret(&self, key: &str) -> AppResult<bool> {
        validate_key(key)?;
        if matches!(self.primary.has_secret(key), Ok(true)) {
            return Ok(true);
        }
        self.fallback.has_secret(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_secret_store_crud_and_validation() {
        let store = MemorySecretStore::new();

        assert!(!store.has_secret("spotify.token").unwrap());
        assert_eq!(store.get_secret("spotify.token").unwrap(), None);

        store.set_secret("spotify.token", "secret-123").unwrap();
        assert!(store.has_secret("spotify.token").unwrap());
        assert_eq!(
            store.get_secret("spotify.token").unwrap().as_deref(),
            Some("secret-123")
        );

        store.set_secret("spotify.token", "secret-456").unwrap();
        assert_eq!(
            store.get_secret("spotify.token").unwrap().as_deref(),
            Some("secret-456")
        );

        store.delete_secret("spotify.token").unwrap();
        assert!(!store.has_secret("spotify.token").unwrap());
        assert_eq!(store.get_secret("spotify.token").unwrap(), None);

        // Deleting a missing key should succeed idempotently.
        store.delete_secret("spotify.token").unwrap();

        assert!(store.set_secret("   ", "val").is_err());
        assert!(store.get_secret("").is_err());
    }

    #[test]
    fn file_secret_store_persists_across_reopen() {
        let dir = std::env::temp_dir().join(format!("agmusic_secrets_{}", uuid::Uuid::new_v4()));
        let path = dir.join(".secrets.json");

        {
            let store = FileSecretStore::open(&path).unwrap();
            assert!(!store.has_secret("ytmusic_cookie").unwrap());
            store
                .set_secret("ytmusic_cookie", "SAPISID=abc; SID=xyz")
                .unwrap();
            assert!(store.has_secret("ytmusic_cookie").unwrap());
        }

        {
            let reopened = FileSecretStore::open(&path).unwrap();
            assert_eq!(
                reopened.get_secret("ytmusic_cookie").unwrap().as_deref(),
                Some("SAPISID=abc; SID=xyz")
            );
            reopened
                .set_secret("ytmusic_cookie", "SAPISID=updated")
                .unwrap();
        }

        {
            let reopened2 = FileSecretStore::open(&path).unwrap();
            assert_eq!(
                reopened2.get_secret("ytmusic_cookie").unwrap().as_deref(),
                Some("SAPISID=updated")
            );
            reopened2.delete_secret("ytmusic_cookie").unwrap();
            assert!(!reopened2.has_secret("ytmusic_cookie").unwrap());
        }

        {
            let reopened3 = FileSecretStore::open(&path).unwrap();
            assert_eq!(reopened3.get_secret("ytmusic_cookie").unwrap(), None);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[derive(Debug)]
    struct SizeLimitedStore {
        max_len: usize,
        inner: MemorySecretStore,
    }

    impl SizeLimitedStore {
        fn new(max_len: usize) -> Self {
            Self {
                max_len,
                inner: MemorySecretStore::new(),
            }
        }
    }

    impl SecretStore for SizeLimitedStore {
        fn set_secret(&self, key: &str, value: &str) -> AppResult<()> {
            if value.len() > self.max_len {
                return Err(AppError::SecretStore(format!(
                    "Attribute 'password encoded as UTF-16' is longer than platform limit of {} chars",
                    self.max_len
                )));
            }
            self.inner.set_secret(key, value)
        }

        fn get_secret(&self, key: &str) -> AppResult<Option<String>> {
            self.inner.get_secret(key)
        }

        fn delete_secret(&self, key: &str) -> AppResult<()> {
            self.inner.delete_secret(key)
        }

        fn has_secret(&self, key: &str) -> AppResult<bool> {
            self.inner.has_secret(key)
        }
    }

    #[test]
    fn hybrid_secret_store_falls_back_when_primary_rejects_oversize_secret() {
        let dir = std::env::temp_dir().join(format!("agmusic_hybrid_{}", uuid::Uuid::new_v4()));
        let path = dir.join(".secrets.json");

        let primary = SizeLimitedStore::new(2560);
        let fallback = FileSecretStore::open(&path).unwrap();
        let store = HybridSecretStore::new(primary, fallback);

        assert!(store.set_secret("   ", "val").is_err());

        // Seed a small secret in primary first.
        store.set_secret("ytmusic.cookie", "short=1").unwrap();
        assert_eq!(
            store.get_secret("ytmusic.cookie").unwrap().as_deref(),
            Some("short=1")
        );

        // Overwrite with an oversize cookie > 2560 bytes: falls back cleanly & clears primary.
        let large_cookie = "SAPISID=abc; ".repeat(300);
        assert!(large_cookie.len() > 2560);
        store.set_secret("ytmusic.cookie", &large_cookie).unwrap();
        assert!(store.has_secret("ytmusic.cookie").unwrap());
        assert_eq!(
            store.get_secret("ytmusic.cookie").unwrap().as_deref(),
            Some(large_cookie.as_str())
        );

        // Overwriting back with a small secret stores in primary and cleans fallback.
        store.set_secret("ytmusic.cookie", "short=2").unwrap();
        assert_eq!(
            store.get_secret("ytmusic.cookie").unwrap().as_deref(),
            Some("short=2")
        );
        assert_eq!(
            store.fallback.get_secret("ytmusic.cookie").unwrap(),
            None
        );

        store.delete_secret("ytmusic.cookie").unwrap();
        assert!(!store.has_secret("ytmusic.cookie").unwrap());
        assert_eq!(store.get_secret("ytmusic.cookie").unwrap(), None);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
