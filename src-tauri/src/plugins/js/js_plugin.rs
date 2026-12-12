use std::sync::Arc;

use agmusic_plugin_api::{
    LyricLine, Lyrics, LyricsPlugin, Plugin, PluginCapability, PluginError, PluginManifest,
    PluginResult, ScrobblerPlugin, Track,
};
use async_trait::async_trait;
use serde::Deserialize;

use super::sandbox::{run_plugin_call, HostBackend};

const MAX_LYRIC_LINES: usize = 5_000;
/// Max characters kept per synced lyric line.
const MAX_LYRIC_LINE_CHARS: usize = 500;
const MAX_PLAIN_CHARS: usize = 200_000;

/// A plugin implemented by a JavaScript entry file running in the QuickJS sandbox.
///
/// Supported capabilities in API v2:
/// - `scrobbler`: global functions `nowPlaying(track)` and `scrobble(track, playedAtUnix)`.
/// - `lyrics`: global function `getLyrics(track)` returning `{ synced?: [{timeMs, text}], plain?: string }`
///   (or `null`/`undefined` when nothing was found).
///
/// Any of the functions may be async.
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
            if !matches!(cap, PluginCapability::Scrobbler | PluginCapability::Lyrics) {
                return Err(PluginError::InvalidManifest(format!(
                    "capability {cap:?} is not supported for JS plugins in API v2"
                )));
            }
        }
        Ok(Self { manifest, source: source.into(), backend })
    }

    async fn call(&self, export: &'static str, args: Vec<String>) -> PluginResult<Option<String>> {
        let (id, perms) = (self.manifest.id.clone(), self.manifest.permissions.clone());
        let (backend, source) = (self.backend.clone(), self.source.clone());
        tokio::task::spawn_blocking(move || {
            run_plugin_call(&id, &perms, &backend, &source, export, &args)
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
        self.manifest.has_capability(PluginCapability::Scrobbler).then_some(self)
    }

    fn as_lyrics(&self) -> Option<&dyn LyricsPlugin> {
        self.manifest.has_capability(PluginCapability::Lyrics).then_some(self)
    }
}

fn track_json(track: &Track) -> PluginResult<String> {
    serde_json::to_string(track).map_err(|e| PluginError::Internal(e.to_string()))
}

#[async_trait]
impl ScrobblerPlugin for JsPlugin {
    async fn now_playing(&self, track: &Track) -> PluginResult<()> {
        self.call("nowPlaying", vec![track_json(track)?]).await.map(|_| ())
    }

    async fn scrobble(&self, track: &Track, played_at_unix: i64) -> PluginResult<()> {
        self.call("scrobble", vec![track_json(track)?, played_at_unix.to_string()])
            .await
            .map(|_| ())
    }
}

/// Shape returned by a plugin's `getLyrics`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsLyrics {
    #[serde(default)]
    synced: Option<Vec<JsLyricLine>>,
    #[serde(default)]
    plain: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsLyricLine {
    time_ms: f64,
    text: String,
}

/// Converts the JSON returned by a plugin into [`Lyrics`]; `None` when it holds no lyrics.
pub(super) fn parse_js_lyrics(track_id: &str, source: &str, json: &str) -> PluginResult<Option<Lyrics>> {
    let raw: Option<JsLyrics> = serde_json::from_str(json)
        .map_err(|e| PluginError::Internal(format!("invalid getLyrics result: {e}")))?;
    let Some(raw) = raw else { return Ok(None) };

    let mut lines: Vec<LyricLine> = raw
        .synced
        .unwrap_or_default()
        .into_iter()
        .filter(|l| l.time_ms.is_finite() && l.time_ms >= 0.0 && !l.text.trim().is_empty())
        .take(MAX_LYRIC_LINES)
        .map(|l| LyricLine { time_ms: l.time_ms as u64, text: l.text.trim().chars().take(MAX_LYRIC_LINE_CHARS).collect(), translation: None })
        .collect();
    lines.sort_by_key(|l| l.time_ms);

    let plain_text = raw
        .plain
        .map(|p| p.trim().chars().take(MAX_PLAIN_CHARS).collect::<String>())
        .filter(|p| !p.is_empty());

    if lines.is_empty() && plain_text.is_none() {
        return Ok(None);
    }
    let plain_text = plain_text.or_else(|| {
        let joined = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
        (!joined.is_empty()).then_some(joined)
    });
    Ok(Some(Lyrics {
        track_id: track_id.to_string(),
        synced: !lines.is_empty(),
        lines,
        plain_text,
        source: source.to_string(),
    }))
}

#[async_trait]
impl LyricsPlugin for JsPlugin {
    async fn get_lyrics(&self, track: &Track) -> PluginResult<Option<Lyrics>> {
        match self.call("getLyrics", vec![track_json(track)?]).await? {
            Some(json) => parse_js_lyrics(&track.id, &self.manifest.id, &json),
            None => Ok(None),
        }
    }
}
