use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::core::Database;
use crate::error::{AppError, AppResult};

pub const SETTING_SONG_CACHE_LIMIT_MB: &str = "song_cache_limit_mb";
pub const SETTING_IMAGE_CACHE_LIMIT_MB: &str = "image_cache_limit_mb";

pub const DEFAULT_SONG_CACHE_LIMIT_MB: u32 = 512;
pub const DEFAULT_IMAGE_CACHE_LIMIT_MB: u32 = 128;

const TEMP_STREAM_PREFIXES: &[&str] = &["agmusic-stream-", "vesper-stream-"];
const TEMP_STREAM_MIN_AGE: Duration = Duration::from_secs(2);

/// Current song/image cache usage and configured limits.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub song_cache_bytes: u64,
    pub song_cache_files: u32,
    pub song_cache_limit_mb: u32,
    pub image_cache_limit_mb: u32,
}

/// Manages temporary song stream cache measurements, LRU/oldest pruning, and limit persistence.
pub struct CacheManager {
    pub db: Arc<Database>,
    pub cache_dir: PathBuf,
}

struct CachedFileEntry {
    path: PathBuf,
    bytes: u64,
    modified: SystemTime,
}

impl CacheManager {
    /// Creates a new [`CacheManager`] backed by `db` and `cache_dir`.
    pub fn new(db: Arc<Database>, cache_dir: PathBuf) -> Self {
        Self { db, cache_dir }
    }

    /// Reads current cache disk usage (`cache_dir` plus stream temp files) and saved limits.
    pub fn stats(&self) -> AppResult<CacheStats> {
        let (song_cache_limit_mb, image_cache_limit_mb) = self.read_limits();
        let files = self.collect_song_cache_files();
        let song_cache_bytes: u64 = files.iter().map(|f| f.bytes).sum();
        let song_cache_files = u32::try_from(files.len()).unwrap_or(u32::MAX);

        Ok(CacheStats {
            song_cache_bytes,
            song_cache_files,
            song_cache_limit_mb,
            image_cache_limit_mb,
        })
    }

    /// Persists new song and image cache limits (in MB) and prunes oldest cached song files if over limit.
    pub fn set_limits(&self, song_limit_mb: u32, image_limit_mb: u32) -> AppResult<CacheStats> {
        self.db
            .set_setting(SETTING_SONG_CACHE_LIMIT_MB, &song_limit_mb.to_string())?;
        self.db
            .set_setting(SETTING_IMAGE_CACHE_LIMIT_MB, &image_limit_mb.to_string())?;
        self.enforce_song_cache_limit()
    }

    /// Prunes the oldest cached song files when total size exceeds `song_cache_limit_mb`.
    pub fn enforce_song_cache_limit(&self) -> AppResult<CacheStats> {
        let (song_limit_mb, _) = self.read_limits();
        let limit_bytes = u64::from(song_limit_mb).saturating_mul(1024 * 1024);

        let mut files = self.collect_song_cache_files();
        let mut total_bytes: u64 = files.iter().map(|f| f.bytes).sum();

        if total_bytes > limit_bytes {
            files.sort_by_key(|f| f.modified);
            for entry in files {
                if total_bytes <= limit_bytes {
                    break;
                }
                if fs::remove_file(&entry.path).is_ok() {
                    total_bytes = total_bytes.saturating_sub(entry.bytes);
                }
            }
        }

        self.stats()
    }

    /// Deletes all cached song files and returns updated cache statistics.
    pub fn clear_song_cache(&self) -> AppResult<CacheStats> {
        for entry in self.collect_song_cache_files() {
            if let Err(err) = fs::remove_file(&entry.path) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    return Err(AppError::Download(format!(
                        "failed to remove cached song '{}': {err}",
                        entry.path.display()
                    )));
                }
            }
        }
        self.stats()
    }

    fn read_limits(&self) -> (u32, u32) {
        let song_limit_mb = self
            .db
            .get_setting(SETTING_SONG_CACHE_LIMIT_MB)
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(DEFAULT_SONG_CACHE_LIMIT_MB);
        let image_limit_mb = self
            .db
            .get_setting(SETTING_IMAGE_CACHE_LIMIT_MB)
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(DEFAULT_IMAGE_CACHE_LIMIT_MB);
        (song_limit_mb, image_limit_mb)
    }

    fn collect_song_cache_files(&self) -> Vec<CachedFileEntry> {
        let mut entries = Vec::new();
        let sys_temp = std::env::temp_dir();
        if self.cache_dir == sys_temp {
            collect_matching_temp_files(&sys_temp, &mut entries);
        } else {
            collect_dir_files(&self.cache_dir, &mut entries);
        }
        entries
    }
}

fn collect_dir_files(dir: &Path, out: &mut Vec<CachedFileEntry>) {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_file() {
            out.push(CachedFileEntry {
                path,
                bytes: meta.len(),
                modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            });
        } else if meta.is_dir() {
            collect_dir_files(&path, out);
        }
    }
}

fn collect_matching_temp_files(temp_dir: &Path, out: &mut Vec<CachedFileEntry>) {
    let Ok(read_dir) = fs::read_dir(temp_dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in read_dir.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !TEMP_STREAM_PREFIXES.iter().any(|p| name.starts_with(p)) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let age = now.duration_since(modified).unwrap_or_default();
        if age < TEMP_STREAM_MIN_AGE {
            continue;
        }
        out.push(CachedFileEntry {
            path,
            bytes: meta.len(),
            modified,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn stats_set_limits_prunes_oldest_and_clears_cache() {
        let dir = std::env::temp_dir().join(format!("agmusic-cache-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let db = Arc::new(Database::open_in_memory().unwrap());
        let mgr = CacheManager::new(Arc::clone(&db), dir.clone());

        let initial = mgr.stats().unwrap();
        assert_eq!(initial.song_cache_limit_mb, DEFAULT_SONG_CACHE_LIMIT_MB);
        assert_eq!(initial.image_cache_limit_mb, DEFAULT_IMAGE_CACHE_LIMIT_MB);
        assert_eq!(initial.song_cache_bytes, 0);
        assert_eq!(initial.song_cache_files, 0);

        let old_file = dir.join("agmusic-stream-old.tmp");
        let new_file = dir.join("agmusic-stream-new.tmp");
        fs::write(&old_file, vec![b'a'; 700 * 1024]).unwrap();
        std::thread::sleep(Duration::from_millis(25));
        fs::write(&new_file, vec![b'b'; 700 * 1024]).unwrap();

        let before = mgr.stats().unwrap();
        assert_eq!(before.song_cache_files, 2);
        assert_eq!(before.song_cache_bytes, 1400 * 1024);

        // Set limit to 1 MB (1024 KB): oldest 700 KB file is pruned, newest 700 KB stays.
        let after_prune = mgr.set_limits(1, 64).unwrap();
        assert_eq!(after_prune.song_cache_limit_mb, 1);
        assert_eq!(after_prune.image_cache_limit_mb, 64);
        assert!(!old_file.exists());
        assert!(new_file.exists());
        assert_eq!(after_prune.song_cache_files, 1);
        assert_eq!(after_prune.song_cache_bytes, 700 * 1024);

        let cleared = mgr.clear_song_cache().unwrap();
        assert_eq!(cleared.song_cache_files, 0);
        assert_eq!(cleared.song_cache_bytes, 0);
        assert!(!new_file.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
