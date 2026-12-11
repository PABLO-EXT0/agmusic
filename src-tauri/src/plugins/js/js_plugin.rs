use std::sync::Arc;

use agmusic_plugin_api::{
    Plugin, PluginCapability, PluginError, PluginManifest, PluginResult, ScrobblerPlugin, Track,
};
use async_trait::async_trait;

use super::sandbox::{run_plugin_call, HostBackend};

/// A plugin implemented by a JavaScript entry file running in the QuickJS sandbox.
///
/// Supported capability in API v2: `scrobbler`. The script defines global functions
/// `nowPlaying(track)` and `scrobble(track, playedAtUnix)`; either may be async.
pub struct JsPlugin {
    manifest: PluginManifest,
    source: Arc<str>,
    backend: Arc<dyn HostBackend>,
}

impl JsPlugin {
    pub fn new(
        manifest: PluginManifest,
        source: String,
        backend: Arc<dyn HostBackend>,
    ) -> PluginResult<Self> {
        manifest.validate()?;
        for cap in &manifest.capabilities {
            if *cap != PluginCapability::Scrobbler {
                return Err(PluginError::InvalidManifest(format!(
                    "capability {cap:?} is not supported for JS plugins in API v2"
                )));
            }
        }
        Ok(Self { manifest, source: source.into(), backend })
    }

    async fn call(&self, export: &'static str, args: Vec<String>) -> PluginResult<()> {
        let (id, perms) = (self.manifest.id.clone(), self.manifest.permissions.clone());
        let (backend, source) = (self.backend.clone(), self.source.clone());
        tokio::task::spawn_blocking(move || {
            run_plugin_call(&id, &perms, &backend, &source, export, &args).map(|_| ())
        })
        .await
        .map_err(|e| PluginError::Internal(format!("plugin task failed: {e}")))?
    }
}

#[async_trait]
impl Plugin for JsPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn as_scrobbler(&self) -> Option<&dyn ScrobblerPlugin> {
        Some(self)
    }
}

fn track_json(track: &Track) -> PluginResult<String> {
    serde_json::to_string(track).map_err(|e| PluginError::Internal(e.to_string()))
}

#[async_trait]
impl ScrobblerPlugin for JsPlugin {
    async fn now_playing(&self, track: &Track) -> PluginResult<()> {
        self.call("nowPlaying", vec![track_json(track)?]).await
    }

    async fn scrobble(&self, track: &Track, played_at_unix: i64) -> PluginResult<()> {
        self.call("scrobble", vec![track_json(track)?, played_at_unix.to_string()]).await
    }
}
