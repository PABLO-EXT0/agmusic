use serde::{Deserialize, Serialize};

use crate::error::{PluginError, PluginResult};

/// Capabilities a plugin can declare and implement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginCapability {
    Catalog,
    StreamResolver,
    Lyrics,
    Scrobbler,
}

/// Current plugin API version understood by this host.
pub const PLUGIN_API_VERSION: u32 = 2;

/// Permissions a plugin declares. Everything is denied unless listed here.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginPermissions {
    /// Exact host names (e.g. `ws.audioscrobbler.com`) the plugin may contact over http(s).
    /// `*.example.com` matches subdomains only.
    pub network: Vec<String>,
    /// Plugin may read/write its own secrets (namespaced per plugin).
    pub secrets: bool,
    pub library_read: bool,
    pub library_write: bool,
    pub playback_control: bool,
}

impl PluginPermissions {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// Returns true when `host` is allowed by the network allowlist.
    pub fn allows_host(&self, host: &str) -> bool {
        let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
        if host.is_empty() {
            return false;
        }
        self.network.iter().any(|rule| {
            let rule = rule.trim().to_ascii_lowercase();
            match rule.strip_prefix("*.") {
                Some(suffix) => {
                    !suffix.is_empty()
                        && host.len() > suffix.len() + 1
                        && host.ends_with(&format!(".{suffix}"))
                }
                None => !rule.is_empty() && rule != "*" && rule == host,
            }
        })
    }
}

/// Kind of a plugin setting rendered by the host UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingKind {
    String,
    Number,
    Boolean,
    /// Stored in the secret store, never in plain settings.
    Secret,
}

/// One entry of a plugin's declared settings schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSetting {
    pub key: String,
    pub label: String,
    pub kind: SettingKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

fn default_api_version() -> u32 {
    1
}

/// Static metadata declared in each plugin's `plugin.json` manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub capabilities: Vec<PluginCapability>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub homepage: Option<String>,
    /// Plugin API version; v1 manifests (field absent) are native/built-in style.
    #[serde(default = "default_api_version")]
    pub api_version: u32,
    /// JavaScript entry file relative to the plugin dir. Absent for native plugins.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default, skip_serializing_if = "PluginPermissions::is_empty")]
    pub permissions: PluginPermissions,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<PluginSetting>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_app_version: Option<String>,
}

impl Default for PluginManifest {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            version: String::new(),
            description: String::new(),
            author: String::new(),
            capabilities: Vec::new(),
            icon: None,
            homepage: None,
            api_version: default_api_version(),
            entry: None,
            permissions: PluginPermissions::default(),
            settings: Vec::new(),
            min_app_version: None,
        }
    }
}

impl PluginManifest {
    /// Parses and validates a `plugin.json` manifest string.
    pub fn from_json_str(raw: &str) -> PluginResult<Self> {
        let manifest: Self = serde_json::from_str(raw)
            .map_err(|err| PluginError::InvalidManifest(err.to_string()))?;
        manifest.validate()?;
        Ok(manifest)
    }

    /// Validates required manifest fields and capabilities.
    pub fn validate(&self) -> PluginResult<()> {
        if self.id.trim().is_empty() {
            return Err(PluginError::InvalidManifest(
                "manifest `id` cannot be empty".to_string(),
            ));
        }
        if self.name.trim().is_empty() {
            return Err(PluginError::InvalidManifest(
                "manifest `name` cannot be empty".to_string(),
            ));
        }
        if self.version.trim().is_empty() {
            return Err(PluginError::InvalidManifest(
                "manifest `version` cannot be empty".to_string(),
            ));
        }
        if self.capabilities.is_empty() {
            return Err(PluginError::InvalidManifest(
                "manifest must declare at least one capability".to_string(),
            ));
        }
        if self.api_version == 0 || self.api_version > PLUGIN_API_VERSION {
            return Err(PluginError::InvalidManifest(format!(
                "unsupported apiVersion {} (host supports up to {PLUGIN_API_VERSION})",
                self.api_version
            )));
        }
        if let Some(entry) = &self.entry {
            let bad = entry.trim().is_empty()
                || entry.starts_with('/')
                || entry.starts_with('\\')
                || entry.contains(':')
                || entry.split(['/', '\\']).any(|part| part == "..");
            if bad {
                return Err(PluginError::InvalidManifest(
                    "manifest `entry` must be a relative path inside the plugin directory".into(),
                ));
            }
        }
        if self.id.contains(['/', '\\']) || self.id.contains("..") {
            return Err(PluginError::InvalidManifest(
                "manifest `id` contains illegal characters".into(),
            ));
        }
        if let Some(min) = &self.min_app_version {
            if parse_semver(min).is_none() {
                return Err(PluginError::InvalidManifest(
                    "manifest `minAppVersion` is not a valid version".into(),
                ));
            }
        }
        Ok(())
    }

    /// True when the running app version satisfies `minAppVersion` (or none is declared).
    pub fn is_compatible_with(&self, app_version: &str) -> bool {
        match (&self.min_app_version, parse_semver(app_version)) {
            (None, _) => true,
            (Some(min), Some(app)) => parse_semver(min).map(|m| app >= m).unwrap_or(false),
            (Some(_), None) => false,
        }
    }

    pub fn has_capability(&self, capability: PluginCapability) -> bool {
        self.capabilities.contains(&capability)
    }
}

fn parse_semver(v: &str) -> Option<(u64, u64, u64)> {
    let core = v.trim().trim_start_matches('v').split(['-', '+']).next()?;
    let mut it = core.split('.');
    let major = it.next()?.parse().ok()?;
    let minor = it.next().map(str::parse).transpose().ok()?.unwrap_or(0);
    let patch = it.next().map(str::parse).transpose().ok()?.unwrap_or(0);
    if it.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Runtime plugin status returned to the frontend UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub manifest: PluginManifest,
    pub enabled: bool,
    pub is_default_resolver: bool,
}
