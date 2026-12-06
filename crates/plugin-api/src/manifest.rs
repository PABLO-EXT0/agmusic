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
        Ok(())
    }

    pub fn has_capability(&self, capability: PluginCapability) -> bool {
        self.capabilities.contains(&capability)
    }
}

/// Runtime plugin status returned to the frontend UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub manifest: PluginManifest,
    pub enabled: bool,
    pub is_default_resolver: bool,
}
