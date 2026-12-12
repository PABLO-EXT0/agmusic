//! InnerTube `/player` client profiles: built-in table plus an optional remote
//! `yt-clients.json` override that can be updated without shipping a new app build.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tracing::{debug, warn};

pub(crate) const REMOTE_CLIENTS_URL: &str =
    "https://raw.githubusercontent.com/pablo-ext0/vesper-plugins/main/yt-clients.json";
pub(crate) const CLIENTS_CACHE_FILE: &str = "yt-clients.json";
pub(crate) const CLIENTS_CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
pub(crate) const CLIENTS_FETCH_TIMEOUT: Duration = Duration::from_secs(3);

/// InnerTube client profile used for `/youtubei/v1/player` audio resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayerClientProfile {
    /// Value for `X-YouTube-Client-Name`.
    #[serde(default)]
    pub client_id: String,
    pub name: String,
    pub version: String,
    pub user_agent: String,
    #[serde(default)]
    pub os_name: String,
    #[serde(default)]
    pub os_version: String,
    #[serde(default)]
    pub device_make: Option<String>,
    #[serde(default)]
    pub device_model: Option<String>,
    #[serde(default)]
    pub android_sdk_version: Option<u32>,
    /// Optional `params` field of the `/player` request body.
    #[serde(default)]
    pub params: Option<String>,
    /// Clients whose streaming URLs need a GVS PO token (which we cannot mint) are skipped.
    #[serde(default, rename = "requires_po_token")]
    pub requires_po_token: bool,
    /// Lower values are tried first.
    #[serde(default)]
    pub order: i32,
}

#[derive(Debug, Deserialize)]
struct ClientsFile {
    clients: Vec<PlayerClientProfile>,
}

fn builtin(
    client_id: &str,
    name: &str,
    version: &str,
    user_agent: &str,
    os_name: &str,
    os_version: &str,
    device_make: Option<&str>,
    device_model: Option<&str>,
    sdk: Option<u32>,
    requires_po_token: bool,
    order: i32,
) -> PlayerClientProfile {
    PlayerClientProfile {
        client_id: client_id.into(),
        name: name.into(),
        version: version.into(),
        user_agent: user_agent.into(),
        os_name: os_name.into(),
        os_version: os_version.into(),
        device_make: device_make.map(str::to_string),
        device_model: device_model.map(str::to_string),
        android_sdk_version: sdk,
        params: None,
        requires_po_token,
        order,
    }
}

/// Built-in client table, mirroring yt-dlp `youtube/_base.py` (2026.08).
/// Only VISIONOS is exempt from the HTTPS GVS PO-token policy there.
pub(crate) fn builtin_clients() -> Vec<PlayerClientProfile> {
    vec![
        builtin(
            "101",
            "VISIONOS",
            "1.02",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
            "visionOS",
            "26.5.23O471",
            Some("Apple"),
            Some("RealityDevice17,1"),
            None,
            false,
            0,
        ),
        builtin(
            "5",
            "IOS",
            "21.26.4",
            "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
            "iPhone",
            "18.3.2.22D82",
            Some("Apple"),
            Some("iPhone16,2"),
            None,
            true,
            10,
        ),
        builtin(
            "28",
            "ANDROID_VR",
            "1.65.10",
            "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            "Android",
            "12L",
            Some("Oculus"),
            Some("Quest 3"),
            Some(32),
            true,
            20,
        ),
        builtin(
            "75",
            "TVHTML5_SIMPLY",
            "1.0",
            "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
            "Cobalt",
            "22",
            None,
            None,
            None,
            true,
            30,
        ),
    ]
}

/// Parses and validates a `yt-clients.json` document. Entries lacking required fields are
/// dropped; a document with no usable entries is an error. Result is sorted by `order`.
pub(crate) fn parse_clients_json(raw: &str) -> Result<Vec<PlayerClientProfile>, String> {
    let file: ClientsFile = serde_json::from_str(raw).map_err(|e| format!("invalid JSON: {e}"))?;
    let builtins = builtin_clients();
    let mut out = Vec::new();
    for mut c in file.clients {
        if c.name.trim().is_empty() || c.version.trim().is_empty() || c.user_agent.trim().is_empty() {
            continue;
        }
        if c.client_id.trim().is_empty() {
            match builtins.iter().find(|b| b.name == c.name) {
                Some(b) => c.client_id = b.client_id.clone(),
                None => continue,
            }
        }
        out.push(c);
    }
    if out.is_empty() {
        return Err("no valid clients in yt-clients.json".to_string());
    }
    out.sort_by_key(|c| c.order);
    Ok(out)
}

/// Sorted subset of `all` that can be used without a PO token.
pub(crate) fn usable_clients(all: &[PlayerClientProfile]) -> Vec<PlayerClientProfile> {
    let mut v: Vec<_> = all.iter().filter(|c| !c.requires_po_token).cloned().collect();
    v.sort_by_key(|c| c.order);
    v
}

fn cache_is_fresh(path: &Path, ttl: Duration) -> bool {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|age| age < ttl)
}

/// Loads clients using the remote config (cached under `cache_dir` for `ttl`), falling back
/// to a stale cache and then to the built-in table on any error.
pub(crate) async fn load_clients(
    http: &reqwest::Client,
    url: &str,
    cache_dir: Option<&Path>,
    ttl: Duration,
    fetch_timeout: Duration,
) -> Vec<PlayerClientProfile> {
    let cache_path: Option<PathBuf> = cache_dir.map(|d| d.join(CLIENTS_CACHE_FILE));

    if let Some(path) = cache_path.as_deref() {
        if cache_is_fresh(path, ttl) {
            if let Ok(raw) = std::fs::read_to_string(path) {
                if let Ok(clients) = parse_clients_json(&raw) {
                    return clients;
                }
            }
        }
    }

    let fetched = async {
        let resp = http.get(url).timeout(fetch_timeout).send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        resp.text().await.map_err(|e| e.to_string())
    }
    .await;

    match fetched.and_then(|raw| parse_clients_json(&raw).map(|c| (raw, c))) {
        Ok((raw, clients)) => {
            if let Some(path) = cache_path.as_deref() {
                if let Some(dir) = path.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                if let Err(err) = std::fs::write(path, raw) {
                    debug!(error = %err, "failed to cache yt-clients.json");
                }
            }
            clients
        }
        Err(err) => {
            warn!(error = %err, "remote yt-clients.json unavailable; using cached or built-in clients");
            if let Some(path) = cache_path.as_deref() {
                if let Ok(raw) = std::fs::read_to_string(path) {
                    if let Ok(clients) = parse_clients_json(&raw) {
                        return clients;
                    }
                }
            }
            builtin_clients()
        }
    }
}
