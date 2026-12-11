use agmusic_plugin_api::{PluginCapability, PluginPermissions};
use serde::{Deserialize, Serialize};

/// One plugin entry of a registry `index.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexEntry {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub capabilities: Vec<PluginCapability>,
    #[serde(default)]
    pub permissions: PluginPermissions,
    #[serde(default)]
    pub min_app_version: Option<String>,
    pub download_url: String,
    /// Lowercase hex sha256 of the `.vplugin` file.
    pub sha256: String,
    /// Minisign signature (base64 of the `.sig` file, or the raw `.sig` text).
    #[serde(default)]
    pub signature: Option<String>,
    #[serde(default)]
    pub changelog: Option<String>,
}

/// Accepts either `[ ... ]` or `{ "plugins": [ ... ] }`.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum IndexFile {
    List(Vec<IndexEntry>),
    Wrapped { plugins: Vec<IndexEntry> },
}

impl IndexFile {
    pub fn into_entries(self) -> Vec<IndexEntry> {
        match self {
            Self::List(v) => v,
            Self::Wrapped { plugins } => plugins,
        }
    }
}

/// Persisted record of an installed store plugin (SQLite settings, JSON map by plugin id).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledRecord {
    pub version: String,
    pub repo_url: String,
    /// Official registry and signature verified.
    pub verified: bool,
    /// Permissions the user approved (those of the installed manifest).
    pub permissions: PluginPermissions,
    #[serde(default)]
    pub previous_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub url: String,
    pub official: bool,
    pub verified: bool,
    /// Set when the index could not be fetched.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreEntry {
    #[serde(flatten)]
    pub entry: IndexEntry,
    pub repo_url: String,
    pub verified: bool,
    pub installed: bool,
    pub installed_version: Option<String>,
    pub auto_update: bool,
    pub update_available: Option<String>,
    pub needs_approval: bool,
    pub can_rollback: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreListing {
    pub entries: Vec<StoreEntry>,
    pub repos: Vec<RepoInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatus {
    Applied,
    NeedsApproval,
    Available,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub id: String,
    pub from_version: String,
    pub to_version: String,
    pub status: UpdateStatus,
    pub added_permissions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub id: String,
    pub version: String,
    pub verified: bool,
    pub restart_required: bool,
}
