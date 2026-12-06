use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const UPDATER_FEED_URL: &str =
    "https://github.com/PABLO-EXT0/agmusic/releases/latest/download/latest.json";

/// Cross-platform update availability status returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub platform: String,
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[derive(Debug, Deserialize)]
struct LatestFeed {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    platforms: HashMap<String, FeedPlatform>,
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[derive(Debug, Deserialize)]
struct FeedPlatform {
    url: String,
    #[serde(default)]
    sha256: Option<String>,
}

/// Returns `true` when `candidate` is strictly newer than `current` using numeric `major.minor.patch` comparison.
pub fn is_newer_semver(current: &str, candidate: &str) -> bool {
    match (parse_semver_triplet(current), parse_semver_triplet(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw
        .trim()
        .strip_prefix('v')
        .or_else(|| raw.trim().strip_prefix('V'))
        .unwrap_or(raw.trim());
    let core = clean.split(['-', '+']).next()?.trim();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

#[allow(dead_code)]
async fn fetch_latest_feed() -> AppResult<LatestFeed> {
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("AGMusic-Updater/1.0")
        .build()
        .map_err(|err| AppError::InvalidInput(format!("failed to build updater client: {err}")))?;

    let resp = client
        .get(UPDATER_FEED_URL)
        .send()
        .await
        .map_err(|err| AppError::InvalidInput(format!("failed to reach update feed: {err}")))?;

    if !resp.status().is_success() {
        return Err(AppError::InvalidInput(format!(
            "update feed returned HTTP {}",
            resp.status()
        )));
    }

    resp.json::<LatestFeed>()
        .await
        .map_err(|err| AppError::InvalidInput(format!("invalid update feed JSON: {err}")))
}

/// Checks whether a newer release is available for the current OS/platform.
#[tauri::command]
pub async fn check_for_update(app: tauri::AppHandle) -> AppResult<UpdateCheckResult> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_updater::UpdaterExt;

        let updater = app
            .updater()
            .map_err(|err| AppError::InvalidInput(format!("updater unavailable: {err}")))?;
        let update = updater
            .check()
            .await
            .map_err(|err| AppError::InvalidInput(format!("update check failed: {err}")))?;

        let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        match update {
            Some(up) => Ok(UpdateCheckResult {
                available: true,
                current_version,
                latest_version: Some(up.version.clone()),
                notes: up.body.clone(),
                pub_date: up.date.as_ref().map(|d| d.to_string()),
                platform,
            }),
            None => Ok(UpdateCheckResult {
                available: false,
                current_version: current_version.clone(),
                latest_version: Some(current_version),
                notes: None,
                pub_date: None,
                platform,
            }),
        }
    }

    #[cfg(target_os = "android")]
    {
        let _ = app;
        let feed = fetch_latest_feed().await?;
        let has_apk = feed.platforms.contains_key("android-aarch64");
        let newer = has_apk && is_newer_semver(&current_version, &feed.version);
        Ok(UpdateCheckResult {
            available: newer,
            current_version,
            latest_version: Some(feed.version),
            notes: feed.notes,
            pub_date: feed.pub_date,
            platform: "android-aarch64".to_string(),
        })
    }
}

/// Downloads and installs the latest release for the active platform.
#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> AppResult<String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_updater::UpdaterExt;

        let updater = app
            .updater()
            .map_err(|err| AppError::InvalidInput(format!("updater unavailable: {err}")))?;
        let Some(update) = updater
            .check()
            .await
            .map_err(|err| AppError::InvalidInput(format!("update check failed: {err}")))?
        else {
            return Ok("UP_TO_DATE".to_string());
        };

        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|err| AppError::Download(format!("update install failed: {err}")))?;

        app.restart();
    }

    #[cfg(target_os = "android")]
    {
        use sha2::{Digest, Sha256};
        use tauri::Manager;
        use tauri_plugin_android_audio::AndroidAudioExt;
        use tokio::io::AsyncWriteExt;

        let feed = fetch_latest_feed().await?;
        let current_version = env!("CARGO_PKG_VERSION");
        if !is_newer_semver(current_version, &feed.version) {
            return Ok("UP_TO_DATE".to_string());
        }

        let target = feed
            .platforms
            .get("android-aarch64")
            .ok_or_else(|| AppError::Download("no android-aarch64 build in latest.json".into()))?;

        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|err| AppError::Download(format!("failed to resolve app cache dir: {err}")))?;
        std::fs::create_dir_all(&cache_dir).map_err(|err| {
            AppError::Download(format!("failed to create update cache directory: {err}"))
        })?;
        let apk_path = cache_dir.join("agmusic-update.apk");

        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(45))
            .user_agent("AGMusic-Updater/1.0")
            .build()
            .map_err(|err| AppError::Download(format!("failed to build APK download client: {err}")))?;

        let mut resp = client
            .get(&target.url)
            .send()
            .await
            .map_err(|err| AppError::Download(format!("failed to download APK: {err}")))?;

        if !resp.status().is_success() {
            return Err(AppError::Download(format!(
                "APK download returned HTTP {}",
                resp.status()
            )));
        }

        let mut file = tokio::fs::File::create(&apk_path)
            .await
            .map_err(|err| AppError::Download(format!("failed to create update APK file: {err}")))?;
        let mut hasher = Sha256::new();

        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|err| AppError::Download(format!("APK stream read error: {err}")))?
        {
            hasher.update(&chunk);
            file.write_all(&chunk)
                .await
                .map_err(|err| AppError::Download(format!("failed writing APK file: {err}")))?;
        }
        file.flush()
            .await
            .map_err(|err| AppError::Download(format!("failed flushing APK file: {err}")))?;

        if let Some(expected_sha) = target.sha256.as_deref() {
            let actual_hex: String = hasher
                .finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            if !actual_hex.eq_ignore_ascii_case(expected_sha.trim()) {
                let _ = tokio::fs::remove_file(&apk_path).await;
                return Err(AppError::Download(format!(
                    "APK SHA-256 mismatch (expected {}, got {actual_hex})",
                    expected_sha.trim()
                )));
            }
        }

        let apk_str = apk_path.to_string_lossy().into_owned();
        let app_clone = app.clone();
        let outcome = tokio::task::spawn_blocking(move || app_clone.android_audio().install_apk(apk_str))
            .await
            .map_err(|err| AppError::Download(format!("installer bridge failed: {err}")))?
            .map_err(|err| AppError::Download(err.to_string()))?;

        Ok(outcome.status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefixes_and_run_numbers() {
        assert!(is_newer_semver("0.1.0", "0.1.1"));
        assert!(is_newer_semver("0.1.2", "v0.1.10"));
        assert!(is_newer_semver("0.1.99", "0.2.0"));
        assert!(!is_newer_semver("0.1.5", "0.1.5"));
        assert!(!is_newer_semver("0.2.0", "0.1.99"));
        assert!(!is_newer_semver("0.1.0", "invalid"));
    }

    #[test]
    fn latest_feed_parses_android_and_desktop_platforms() {
        let json = r#"{
            "version": "0.1.4",
            "notes": "Added Linux audio backend",
            "pub_date": "2026-12-06T12:00:00Z",
            "platforms": {
                "linux-x86_64": {
                    "url": "https://example.invalid/agmusic.AppImage",
                    "signature": "SIG_LINUX"
                },
                "android-aarch64": {
                    "url": "https://example.invalid/agmusic.apk",
                    "signature": "",
                    "sha256": "deadbeef"
                }
            }
        }"#;
        let feed: LatestFeed = serde_json::from_str(json).unwrap();
        assert_eq!(feed.version, "0.1.4");
        assert!(feed.platforms.contains_key("linux-x86_64"));
        let android = feed.platforms.get("android-aarch64").unwrap();
        assert_eq!(android.sha256.as_deref(), Some("deadbeef"));

        // tauri-plugin-updater v2 requires every platform object in latest.json to carry a string `signature`.
        let raw: serde_json::Value = serde_json::from_str(json).unwrap();
        for (_target, entry) in raw["platforms"].as_object().unwrap() {
            assert!(entry["signature"].is_string());
        }
    }
}
