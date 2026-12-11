use std::fs;
use std::path::Path;
use std::sync::Arc;

use agmusic_plugin_api::PluginManifest;
use tracing::{info, warn};

use crate::plugins::PluginHost;

use super::js_plugin::JsPlugin;
use super::sandbox::HostBackend;

pub const MAX_ENTRY_BYTES: u64 = 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoadOutcome {
    Loaded,
    Skipped(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadReport {
    /// Directory name under `plugins/`.
    pub dir: String,
    pub outcome: LoadOutcome,
}

fn read_limited(path: &Path, max: u64) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_file() || meta.len() > max {
        return Err(format!("{} is not a regular file or exceeds {max} bytes", path.display()));
    }
    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn load_one(
    host: &PluginHost,
    dir: &Path,
    dir_name: &str,
    app_version: &str,
    backend: &Arc<dyn HostBackend>,
) -> Result<(), String> {
    let manifest_raw = read_limited(&dir.join("plugin.json"), MAX_MANIFEST_BYTES)?;
    let manifest = PluginManifest::from_json_str(&manifest_raw).map_err(|e| e.to_string())?;
    if manifest.id != dir_name {
        return Err(format!("manifest id `{}` does not match directory `{dir_name}`", manifest.id));
    }
    if !manifest.is_compatible_with(app_version) {
        return Err(format!(
            "requires app >= {}, running {app_version}",
            manifest.min_app_version.as_deref().unwrap_or("?")
        ));
    }
    let entry = manifest.entry.clone().ok_or("manifest has no `entry`; installed plugins must be JS")?;
    // Resolve symlinks and make sure the entry stays inside the plugin directory.
    let root = dir.canonicalize().map_err(|e| e.to_string())?;
    let entry_path = root.join(&entry).canonicalize().map_err(|e| format!("entry `{entry}`: {e}"))?;
    if !entry_path.starts_with(&root) {
        return Err("entry resolves outside the plugin directory".into());
    }
    let source = read_limited(&entry_path, MAX_ENTRY_BYTES)?;
    if host.has_plugin(&manifest.id) {
        return Err(format!("plugin id `{}` is already registered", manifest.id));
    }
    let plugin = JsPlugin::new(manifest, source, backend.clone()).map_err(|e| e.to_string())?;
    host.register(Arc::new(plugin)).map_err(|e| e.to_string())
}

/// Scans `<plugins_dir>/<id>/plugin.json` and registers every valid JS plugin with `host`.
/// One broken plugin never prevents the others (or the built-ins) from loading.
pub fn load_installed_plugins(
    host: &PluginHost,
    plugins_dir: &Path,
    app_version: &str,
    backend: Arc<dyn HostBackend>,
) -> Vec<LoadReport> {
    let mut reports = Vec::new();
    let Ok(read) = fs::read_dir(plugins_dir) else {
        return reports;
    };
    let mut dirs: Vec<_> = read.flatten().filter(|e| e.path().is_dir()).collect();
    dirs.sort_by_key(|e| e.file_name());
    for entry in dirs {
        let dir_name = entry.file_name().to_string_lossy().into_owned();
        if dir_name.starts_with('.') {
            continue; // staging / rollback dirs
        }
        let outcome = match load_one(host, &entry.path(), &dir_name, app_version, &backend) {
            Ok(()) => {
                info!(plugin = %dir_name, "loaded installed plugin");
                LoadOutcome::Loaded
            }
            Err(reason) => {
                warn!(plugin = %dir_name, %reason, "skipped installed plugin");
                LoadOutcome::Skipped(reason)
            }
        };
        reports.push(LoadReport { dir: dir_name, outcome });
    }
    reports
}
