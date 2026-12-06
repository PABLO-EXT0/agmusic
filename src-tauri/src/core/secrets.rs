use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::RwLock;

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
}
