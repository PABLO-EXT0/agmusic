//! Staging, atomic swap and rollback of plugin directories.
//! Layout under the plugins dir: `<id>/` (live), `.prev-<id>/` (rollback), `.staging-*` (temp).

use std::fs;
use std::path::{Path, PathBuf};

use agmusic_plugin_api::PluginManifest;

use super::package;
use crate::error::{AppError, AppResult};

fn io(e: std::io::Error) -> AppError {
    AppError::InvalidInput(format!("filesystem error: {e}"))
}

/// Plugin ids become directory names, so they must be simple.
pub fn validate_id(id: &str) -> AppResult<()> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('.')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        && !id.contains("..");
    if ok {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!("invalid plugin id `{id}`")))
    }
}

pub fn live_dir(plugins: &Path, id: &str) -> PathBuf {
    plugins.join(id)
}
pub fn prev_dir(plugins: &Path, id: &str) -> PathBuf {
    plugins.join(format!(".prev-{id}"))
}

/// Extracts `data` into a fresh staging dir and validates its manifest against `id`/`version`.
/// Returns the staging dir and the parsed manifest. Cleans up on failure.
pub fn stage(
    plugins: &Path,
    id: &str,
    expected_version: &str,
    data: &[u8],
) -> AppResult<(PathBuf, PluginManifest)> {
    validate_id(id)?;
    fs::create_dir_all(plugins).map_err(io)?;
    let staging = plugins.join(format!(".staging-{id}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&staging).map_err(io)?;
    let res = (|| {
        package::extract_package(data, &staging)?;
        let raw = fs::read_to_string(staging.join("plugin.json"))
            .map_err(|e| AppError::InvalidInput(format!("plugin.json: {e}")))?;
        let manifest =
            PluginManifest::from_json_str(&raw).map_err(AppError::from)?;
        if manifest.id != id {
            return Err(AppError::InvalidInput(format!(
                "manifest id `{}` does not match index id `{id}`",
                manifest.id
            )));
        }
        if manifest.version != expected_version {
            return Err(AppError::InvalidInput(format!(
                "manifest version `{}` does not match index version `{expected_version}`",
                manifest.version
            )));
        }
        if manifest.entry.is_none() {
            return Err(AppError::InvalidInput("manifest has no `entry`".into()));
        }
        Ok(manifest)
    })();
    match res {
        Ok(m) => Ok((staging, m)),
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            Err(e)
        }
    }
}

/// Swaps `staging` into `<plugins>/<id>`, moving any existing version to `.prev-<id>`.
pub fn swap_in(plugins: &Path, id: &str, staging: &Path) -> AppResult<()> {
    validate_id(id)?;
    let live = live_dir(plugins, id);
    let prev = prev_dir(plugins, id);
    let had_live = live.exists();
    if had_live {
        if prev.exists() {
            fs::remove_dir_all(&prev).map_err(io)?;
        }
        fs::rename(&live, &prev).map_err(io)?;
    }
    if let Err(e) = fs::rename(staging, &live) {
        if had_live {
            let _ = fs::rename(&prev, &live); // restore
        }
        let _ = fs::remove_dir_all(staging);
        return Err(io(e));
    }
    Ok(())
}

/// Swaps live and previous directories (so rolling back twice rolls forward again).
pub fn rollback(plugins: &Path, id: &str) -> AppResult<()> {
    validate_id(id)?;
    let live = live_dir(plugins, id);
    let prev = prev_dir(plugins, id);
    if !prev.is_dir() {
        return Err(AppError::InvalidInput(format!("no previous version of `{id}` to roll back to")));
    }
    let tmp = plugins.join(format!(".staging-swap-{id}-{}", uuid::Uuid::new_v4()));
    if live.exists() {
        fs::rename(&live, &tmp).map_err(io)?;
    }
    if let Err(e) = fs::rename(&prev, &live) {
        if tmp.exists() {
            let _ = fs::rename(&tmp, &live);
        }
        return Err(io(e));
    }
    if tmp.exists() {
        fs::rename(&tmp, &prev).map_err(io)?;
    }
    Ok(())
}

pub fn remove(plugins: &Path, id: &str) -> AppResult<()> {
    validate_id(id)?;
    for d in [live_dir(plugins, id), prev_dir(plugins, id)] {
        if d.exists() {
            fs::remove_dir_all(&d).map_err(io)?;
        }
    }
    Ok(())
}

pub fn read_manifest(plugins: &Path, id: &str) -> AppResult<PluginManifest> {
    validate_id(id)?;
    read_manifest_at(&live_dir(plugins, id))
}

pub fn read_manifest_at(dir: &Path) -> AppResult<PluginManifest> {
    let raw = fs::read_to_string(dir.join("plugin.json")).map_err(io)?;
    PluginManifest::from_json_str(&raw).map_err(AppError::from)
}
