use std::time::{Duration, Instant};

use agmusic_plugin_api::{AudioStream, Track};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tracing::{debug, warn};
use url::Url;
use uuid::Uuid;

use crate::core::Database;
use crate::error::{AppError, AppResult};

pub const SETTING_EXTENSION_SERVERS: &str = "extension_servers";
pub const SETTING_EXTENSION_PREFER_FIRST: &str = "extension_prefer_first";
pub const SETTING_EXTENSION_PREFER_LOSSLESS: &str = "extension_prefer_lossless";

const EXTENSION_HTTP_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_DURATION_DIFF_MS: u64 = 8_000;
const MIN_MATCH_SCORE_WITH_ARTIST: u32 = 80;
const MIN_MATCH_SCORE_NO_ARTIST: u32 = 60;

/// Configured external 320 kbps stream extension server (Echo/Saavn-compatible protocol).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionServer {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub enabled: bool,
}

/// Persisted extension server settings and priority toggle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionConfig {
    pub prefer_first: bool,
    #[serde(default)]
    pub prefer_lossless: bool,
    pub servers: Vec<ExtensionServer>,
}

/// Connectivity and sample stream verification result for an extension server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub sample_bitrate_kbps: Option<u32>,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct SearchResponse {
    #[serde(default)]
    tracks: Vec<ExtSearchTrack>,
}

#[derive(Debug, Clone, Deserialize)]
struct ExtSearchTrack {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(rename = "artworkURL", default)]
    #[allow(dead_code)]
    artwork_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct StreamResponse {
    #[serde(default)]
    url: String,
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    quality: Option<String>,
    #[serde(default)]
    codec: Option<String>,
}

/// Builds an HTTP client configured with the 4-second extension timeout.
pub fn build_extension_http_client() -> Client {
    Client::builder()
        .connect_timeout(EXTENSION_HTTP_TIMEOUT)
        .timeout(EXTENSION_HTTP_TIMEOUT)
        .build()
        .unwrap_or_else(|_| Client::new())
}

/// Normalizes an extension server base URL (trims trailing `/` and requires `http://` or `https://`).
pub fn normalize_base_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "extension server URL cannot be empty".to_string(),
        ));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|err| AppError::InvalidInput(format!("invalid extension server URL: {err}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "extension server URL must start with http:// or https://".to_string(),
        ));
    }
    if parsed.host_str().is_none_or(|h| h.trim().is_empty()) {
        return Err(AppError::InvalidInput(
            "extension server URL is missing a host".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Returns whether extension servers should be queried before YouTube Music.
pub fn is_prefer_first(db: &Database) -> bool {
    db.get_setting(SETTING_EXTENSION_PREFER_FIRST)
        .ok()
        .flatten()
        .as_deref()
        == Some("true")
}

/// Returns whether extension servers should request lossless (FLAC/ALAC) streams when available.
pub fn is_prefer_lossless(db: &Database) -> bool {
    db.get_setting(SETTING_EXTENSION_PREFER_LOSSLESS)
        .ok()
        .flatten()
        .as_deref()
        == Some("true")
}

/// Reads the saved [`ExtensionConfig`] from SQLite `settings`.
pub fn get_config(db: &Database) -> AppResult<ExtensionConfig> {
    let prefer_first = is_prefer_first(db);
    let prefer_lossless = is_prefer_lossless(db);
    let raw_servers = db.get_setting(SETTING_EXTENSION_SERVERS)?;
    let servers = raw_servers
        .and_then(|json| serde_json::from_str::<Vec<ExtensionServer>>(&json).ok())
        .unwrap_or_default();
    Ok(ExtensionConfig {
        prefer_first,
        prefer_lossless,
        servers,
    })
}

fn save_servers(db: &Database, servers: &[ExtensionServer]) -> AppResult<()> {
    let json = serde_json::to_string(servers).map_err(|err| {
        AppError::Database(format!("failed to serialize extension servers: {err}"))
    })?;
    db.set_setting(SETTING_EXTENSION_SERVERS, &json)
}

/// Adds (or updates by normalized `base_url`) an extension server and returns the updated config.
pub fn add_server(db: &Database, name: String, base_url: String) -> AppResult<ExtensionConfig> {
    let normalized_url = normalize_base_url(&base_url)?;
    let trimmed_name = name.trim();
    let display_name = if trimmed_name.is_empty() {
        Url::parse(&normalized_url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| "Extension Server".to_string())
    } else {
        trimmed_name.to_string()
    };

    let mut config = get_config(db)?;
    if let Some(existing) = config
        .servers
        .iter_mut()
        .find(|s| s.base_url.eq_ignore_ascii_case(&normalized_url))
    {
        existing.name = display_name;
        existing.base_url = normalized_url;
        existing.enabled = true;
    } else {
        config.servers.push(ExtensionServer {
            id: Uuid::new_v4().to_string(),
            name: display_name,
            base_url: normalized_url,
            enabled: true,
        });
    }

    save_servers(db, &config.servers)?;
    Ok(config)
}

/// Removes an extension server by `id` and returns the updated config.
pub fn remove_server(db: &Database, id: &str) -> AppResult<ExtensionConfig> {
    let mut config = get_config(db)?;
    config.servers.retain(|s| s.id != id);
    save_servers(db, &config.servers)?;
    Ok(config)
}

/// Sets whether enabled extension servers are tried before YouTube Music.
pub fn set_prefer_first(db: &Database, prefer_first: bool) -> AppResult<ExtensionConfig> {
    db.set_setting(
        SETTING_EXTENSION_PREFER_FIRST,
        if prefer_first { "true" } else { "false" },
    )?;
    get_config(db)
}

/// Sets whether enabled extension servers should prefer lossless (FLAC/ALAC) streams.
pub fn set_prefer_lossless(db: &Database, prefer_lossless: bool) -> AppResult<ExtensionConfig> {
    db.set_setting(
        SETTING_EXTENSION_PREFER_LOSSLESS,
        if prefer_lossless { "true" } else { "false" },
    )?;
    get_config(db)
}

/// Probes an extension server's `/search` and `/stream/{id}` endpoints to verify compatibility.
pub async fn test_server(http: &Client, base_url: &str) -> ExtensionTestResult {
    let normalized = match normalize_base_url(base_url) {
        Ok(u) => u,
        Err(err) => {
            return ExtensionTestResult {
                ok: false,
                latency_ms: 0,
                sample_bitrate_kbps: None,
                message: err.to_string(),
            };
        }
    };

    let started = Instant::now();
    let search_url = format!("{normalized}/search?q=Blinding%20Lights");
    let search_resp = match http
        .get(&search_url)
        .timeout(EXTENSION_HTTP_TIMEOUT)
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return ExtensionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                sample_bitrate_kbps: None,
                message: format!("Search request failed: {err}"),
            };
        }
    };

    if !search_resp.status().is_success() {
        return ExtensionTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            sample_bitrate_kbps: None,
            message: format!("Search returned HTTP {}", search_resp.status()),
        };
    }

    let search_body: SearchResponse = match search_resp.json().await {
        Ok(parsed) => parsed,
        Err(err) => {
            return ExtensionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                sample_bitrate_kbps: None,
                message: format!("Invalid search JSON: {err}"),
            };
        }
    };

    let Some(first_track) = search_body.tracks.first() else {
        return ExtensionTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            sample_bitrate_kbps: None,
            message: "Server returned 0 search tracks".to_string(),
        };
    };

    let encoded_id: String = url::form_urlencoded::byte_serialize(first_track.id.as_bytes()).collect();
    let stream_url = format!("{normalized}/stream/{encoded_id}");
    let stream_resp = match http
        .get(&stream_url)
        .timeout(EXTENSION_HTTP_TIMEOUT)
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return ExtensionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                sample_bitrate_kbps: None,
                message: format!("Stream request failed: {err}"),
            };
        }
    };

    if !stream_resp.status().is_success() {
        return ExtensionTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            sample_bitrate_kbps: None,
            message: format!("Stream returned HTTP {}", stream_resp.status()),
        };
    }

    let stream_body: StreamResponse = match stream_resp.json().await {
        Ok(parsed) => parsed,
        Err(err) => {
            return ExtensionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                sample_bitrate_kbps: None,
                message: format!("Invalid stream JSON: {err}"),
            };
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    if stream_body.url.trim().is_empty() {
        return ExtensionTestResult {
            ok: false,
            latency_ms,
            sample_bitrate_kbps: None,
            message: "Stream endpoint returned an empty URL".to_string(),
        };
    }

    let sample_bitrate_kbps = stream_body.quality.as_deref().and_then(parse_bitrate_kbps);
    let bitrate_label = sample_bitrate_kbps
        .map(|k| format!("{k} kbps"))
        .unwrap_or_else(|| "unknown bitrate".to_string());

    ExtensionTestResult {
        ok: true,
        latency_ms,
        sample_bitrate_kbps,
        message: format!(
            "OK ({} tracks found, sample stream {bitrate_label})",
            search_body.tracks.len()
        ),
    }
}

/// Attempts to resolve a high-bitrate stream for `track` across enabled extension servers.
///
/// Returns `None` on any network error, timeout, or weak match so [`crate::plugins::PluginHost`]
/// seamlessly falls back to YouTube Music.
pub async fn resolve_from_enabled_servers(
    http: &Client,
    db: &Database,
    track: &Track,
) -> Option<AudioStream> {
    let config = get_config(db).ok()?;
    let enabled: Vec<ExtensionServer> = config.servers.into_iter().filter(|s| s.enabled).collect();
    if enabled.is_empty() {
        return None;
    }

    let query = build_search_query(track);
    if query.is_empty() {
        return None;
    }
    let encoded_query: String = url::form_urlencoded::byte_serialize(query.as_bytes()).collect();

    for server in enabled {
        let Ok(base) = normalize_base_url(&server.base_url) else {
            continue;
        };
        let search_url = format!("{base}/search?q={encoded_query}");
        let resp = match http
            .get(&search_url)
            .timeout(EXTENSION_HTTP_TIMEOUT)
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                debug!(server = %server.name, status = %r.status(), "extension search HTTP error");
                continue;
            }
            Err(err) => {
                debug!(server = %server.name, error = %err, "extension search request failed");
                continue;
            }
        };

        let search_body: SearchResponse = match resp.json().await {
            Ok(parsed) => parsed,
            Err(err) => {
                warn!(server = %server.name, error = %err, "failed to parse extension search JSON");
                continue;
            }
        };

        let Some(best) = pick_best_extension_match(track, &search_body.tracks) else {
            debug!(server = %server.name, title = %track.title, "no strong extension match found");
            continue;
        };

        if let Some(stream) =
            fetch_extension_stream(http, &base, &best.id, config.prefer_lossless).await
        {
            return Some(stream);
        }
        debug!(server = %server.name, track_id = %best.id, "extension stream fetch failed");
    }

    None
}

/// Fetches a stream descriptor from `{base_url}/stream/{track_id}`, optionally requesting
/// `?quality=lossless` first and falling back to the standard endpoint on non-2xx responses.
pub async fn fetch_extension_stream(
    client: &Client,
    base_url: &str,
    track_id: &str,
    prefer_lossless: bool,
) -> Option<AudioStream> {
    let encoded_id: String = url::form_urlencoded::byte_serialize(track_id.as_bytes()).collect();
    let base_stream_url = format!("{}/stream/{encoded_id}", base_url.trim_end_matches('/'));

    if prefer_lossless {
        let lossless_url = format!("{base_stream_url}?quality=lossless");
        if let Some(stream) = try_fetch_stream_url(client, &lossless_url, track_id).await {
            return Some(stream);
        }
    }

    try_fetch_stream_url(client, &base_stream_url, track_id).await
}

async fn try_fetch_stream_url(
    client: &Client,
    stream_url: &str,
    track_id: &str,
) -> Option<AudioStream> {
    let resp = match client
        .get(stream_url)
        .timeout(EXTENSION_HTTP_TIMEOUT)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!(url = stream_url, status = %r.status(), "extension stream HTTP error");
            return None;
        }
        Err(err) => {
            debug!(url = stream_url, error = %err, "extension stream request failed");
            return None;
        }
    };

    let body: StreamResponse = match resp.json().await {
        Ok(parsed) => parsed,
        Err(err) => {
            warn!(url = stream_url, error = %err, "failed to parse extension stream JSON");
            return None;
        }
    };

    parse_stream_response(track_id, body)
}

fn parse_stream_response(track_id: &str, stream_body: StreamResponse) -> Option<AudioStream> {
    let final_url = stream_body.url.trim().to_string();
    if !final_url.starts_with("http://") && !final_url.starts_with("https://") {
        return None;
    }

    let fmt = stream_body.format.as_deref().unwrap_or("").to_ascii_lowercase();
    let codec = stream_body.codec.as_deref().unwrap_or("").to_ascii_lowercase();
    let quality_raw = stream_body.quality.as_deref().unwrap_or("");
    let quality_lower = quality_raw.to_ascii_lowercase();

    let is_flac = fmt.contains("flac") || codec.contains("flac") || quality_lower.contains("flac");
    let is_alac = fmt.contains("alac") || codec.contains("alac") || quality_lower.contains("alac");

    let mime_type = if is_flac {
        "audio/flac".to_string()
    } else {
        "audio/mp4".to_string()
    };

    let default_bitrate = if is_flac || is_alac { 1411 } else { 320 };
    let bitrate = parse_bitrate_kbps(quality_raw).unwrap_or(default_bitrate);

    Some(AudioStream {
        url: final_url,
        mime_type,
        bitrate,
        expires_at: None,
        headers: None,
        resolver_plugin_id: "extension320".to_string(),
        resolved_track_id: Some(track_id.to_string()),
    })
}

fn build_search_query(track: &Track) -> String {
    let title = track.title.trim();
    match track
        .artists
        .first()
        .map(String::as_str)
        .map(str::trim)
        .filter(|a| !a.is_empty())
    {
        Some(artist) if !title.is_empty() => format!("{title} {artist}"),
        Some(artist) => artist.to_string(),
        None => title.to_string(),
    }
}

pub(crate) fn parse_bitrate_kbps(quality: &str) -> Option<u32> {
    let digits: String = quality
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok().filter(|&v| v > 0)
    }
}

fn normalize_text(input: &str) -> String {
    input
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || ch.is_whitespace() {
                ch
            } else {
                ' '
            }
        })
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_brackets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut depth_paren = 0usize;
    let mut depth_brack = 0usize;
    for ch in input.chars() {
        match ch {
            '(' => depth_paren += 1,
            ')' => depth_paren = depth_paren.saturating_sub(1),
            '[' => depth_brack += 1,
            ']' => depth_brack = depth_brack.saturating_sub(1),
            _ if depth_paren == 0 && depth_brack == 0 => out.push(ch),
            _ => {}
        }
    }
    normalize_text(&out)
}

fn split_artist_tokens(raw: &str) -> Vec<String> {
    let lowered = raw.to_ascii_lowercase();
    let replaced = lowered
        .replace(" feat. ", ",")
        .replace(" ft. ", ",")
        .replace(" featuring ", ",")
        .replace(" & ", ",")
        .replace(" x ", ",");
    replaced
        .split([',', '/', ';'])
        .map(normalize_text)
        .filter(|s| !s.is_empty())
        .collect()
}

fn pick_best_extension_match<'a>(
    target: &Track,
    candidates: &'a [ExtSearchTrack],
) -> Option<&'a ExtSearchTrack> {
    let target_title = normalize_text(&target.title);
    let target_base = strip_brackets(&target.title);
    if target_title.is_empty() && target_base.is_empty() {
        return None;
    }

    let target_artists: Vec<String> = target
        .artists
        .iter()
        .flat_map(|a| split_artist_tokens(a))
        .collect();
    let min_required = if target_artists.is_empty() {
        MIN_MATCH_SCORE_NO_ARTIST
    } else {
        MIN_MATCH_SCORE_WITH_ARTIST
    };

    candidates
        .iter()
        .enumerate()
        .filter_map(|(idx, cand)| {
            if cand.id.trim().is_empty() {
                return None;
            }

            let cand_title = normalize_text(&cand.title);
            let cand_base = strip_brackets(&cand.title);

            let title_score: u32 = if !target_title.is_empty() && cand_title == target_title {
                60
            } else if !target_base.is_empty() && cand_base == target_base {
                50
            } else if target_base.len() >= 4
                && cand_base.len() >= 4
                && (cand_base.contains(&target_base) || target_base.contains(&cand_base))
            {
                30
            } else {
                return None;
            };

            let artist_score: u32 = if target_artists.is_empty() {
                0
            } else {
                let cand_artists = split_artist_tokens(&cand.artist);
                let cand_full = normalize_text(&cand.artist);
                let exact_overlap = target_artists
                    .iter()
                    .any(|ta| cand_artists.iter().any(|ca| ca == ta) || cand_full == *ta);
                if exact_overlap {
                    30
                } else {
                    let partial_overlap = target_artists.iter().any(|ta| {
                        ta.len() >= 3
                            && (cand_full.contains(ta)
                                || cand_artists
                                    .iter()
                                    .any(|ca| ca.len() >= 3 && (ca.contains(ta) || ta.contains(ca))))
                    });
                    if partial_overlap {
                        20
                    } else {
                        return None;
                    }
                }
            };

            let cand_ms = cand
                .duration
                .filter(|d| d.is_finite() && *d > 0.0)
                .map(|d| (d * 1000.0).round() as u64)
                .unwrap_or(0);

            let duration_score: u32 = if target.duration_ms > 0 && cand_ms > 0 {
                let diff = target.duration_ms.abs_diff(cand_ms);
                if diff > MAX_DURATION_DIFF_MS {
                    return None;
                }
                if diff <= 2_000 {
                    20
                } else {
                    10
                }
            } else {
                0
            };

            let total = title_score + artist_score + duration_score;
            if total < min_required {
                return None;
            }
            Some(((total, std::cmp::Reverse(idx)), cand))
        })
        .max_by_key(|(key, _)| *key)
        .map(|(_, cand)| cand)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    fn sample_track(title: &str, artist: &str, duration_ms: u64) -> Track {
        Track {
            id: "yt-1".into(),
            plugin_id: "ytmusic".into(),
            title: title.into(),
            artists: if artist.is_empty() {
                vec![]
            } else {
                vec![artist.into()]
            },
            album: None,
            album_id: None,
            duration_ms,
            isrc: None,
            artwork_url: None,
            explicit: None,
        }
    }

    #[test]
    fn normalizes_urls_and_parses_bitrates() {
        assert_eq!(
            normalize_base_url(" https://saavn.example.com/api/ ").unwrap(),
            "https://saavn.example.com/api"
        );
        assert_eq!(
            normalize_base_url("http://127.0.0.1:8080/").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(normalize_base_url("ftp://example.com").is_err());
        assert!(normalize_base_url("   ").is_err());

        assert_eq!(parse_bitrate_kbps("320kbps"), Some(320));
        assert_eq!(parse_bitrate_kbps("160 kbps"), Some(160));
        assert_eq!(parse_bitrate_kbps("unknown"), None);
    }

    #[test]
    fn strict_matching_rejects_wrong_covers_and_duration_mismatches() {
        let target = sample_track("Blinding Lights", "The Weeknd", 200_000);

        let cover = ExtSearchTrack {
            id: "bad-cover".into(),
            title: "Blinding Lights".into(),
            artist: "Acoustic Guitar Cover Band".into(),
            duration: Some(200.0),
            artwork_url: None,
        };
        let wrong_len = ExtSearchTrack {
            id: "bad-len".into(),
            title: "Blinding Lights".into(),
            artist: "The Weeknd".into(),
            duration: Some(245.0),
            artwork_url: None,
        };
        let good = ExtSearchTrack {
            id: "good-1".into(),
            title: "Blinding Lights".into(),
            artist: "The Weeknd, Max Martin".into(),
            duration: Some(201.0),
            artwork_url: None,
        };

        assert!(pick_best_extension_match(&target, &[cover.clone()]).is_none());
        assert!(pick_best_extension_match(&target, &[wrong_len.clone()]).is_none());
        let candidates = [cover, wrong_len, good];
        let matched = pick_best_extension_match(&target, &candidates).unwrap();
        assert_eq!(matched.id, "good-1");
    }

    #[test]
    fn config_crud_persists_in_sqlite() {
        let db = Database::open_in_memory().unwrap();
        let initial = get_config(&db).unwrap();
        assert!(!initial.prefer_first);
        assert!(initial.servers.is_empty());

        let added = add_server(&db, "My Saavn".into(), "https://ext.example.com/".into()).unwrap();
        assert_eq!(added.servers.len(), 1);
        assert_eq!(added.servers[0].base_url, "https://ext.example.com");
        assert!(added.servers[0].enabled);

        let pref = set_prefer_first(&db, true).unwrap();
        assert!(pref.prefer_first);
        assert!(is_prefer_first(&db));
        assert!(!pref.prefer_lossless);

        let lossless = set_prefer_lossless(&db, true).unwrap();
        assert!(lossless.prefer_lossless);
        assert!(is_prefer_lossless(&db));

        let removed = remove_server(&db, &added.servers[0].id).unwrap();
        assert!(removed.servers.is_empty());
    }

    #[tokio::test]
    async fn lossless_stream_requests_quality_param_parses_flac_alac_and_falls_back() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut reader = BufReader::new(&mut socket);
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line).await;
                    let target = line.split_whitespace().nth(1).unwrap_or("");
                    let resp = if target == "/stream/flac-1?quality=lossless" {
                        let body = r#"{"url":"https://cdn.example/track.flac","format":"flac","quality":"lossless","codec":"flac"}"#;
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        )
                    } else if target == "/stream/alac-1?quality=lossless" {
                        let body = r#"{"url":"https://cdn.example/track.m4a","format":"mp4","quality":"lossless","codec":"alac"}"#;
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        )
                    } else if target == "/stream/fb-1?quality=lossless" {
                        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_string()
                    } else if target == "/stream/fb-1" {
                        let body = r#"{"url":"https://cdn.example/fb.m4a","format":"mp4","quality":"320kbps","codec":"aac"}"#;
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        )
                    } else {
                        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_string()
                    };
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let http = build_extension_http_client();
        let base_url = format!("http://127.0.0.1:{port}");

        let flac = fetch_extension_stream(&http, &base_url, "flac-1", true)
            .await
            .expect("flac stream should resolve");
        assert_eq!(flac.mime_type, "audio/flac");
        assert_eq!(flac.bitrate, 1411);

        let alac = fetch_extension_stream(&http, &base_url, "alac-1", true)
            .await
            .expect("alac stream should resolve");
        assert_eq!(alac.mime_type, "audio/mp4");
        assert_eq!(alac.bitrate, 1411);

        let fallback = fetch_extension_stream(&http, &base_url, "fb-1", true)
            .await
            .expect("should fall back to standard stream when lossless returns 404");
        assert_eq!(fallback.mime_type, "audio/mp4");
        assert_eq!(fallback.bitrate, 320);
        assert_eq!(fallback.url, "https://cdn.example/fb.m4a");
    }

    #[tokio::test]
    async fn resolves_and_tests_saavn_protocol_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut reader = BufReader::new(&mut socket);
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line).await;
                    let target = line.split_whitespace().nth(1).unwrap_or("");
                    let body = if target.starts_with("/search") {
                        r#"{"tracks":[{"id":"ext-42","title":"Blinding Lights","artist":"The Weeknd","duration":200,"artworkURL":"https://img.example/a.jpg"}]}"#
                    } else if target.starts_with("/stream/ext-42") {
                        r#"{"url":"https://cdn.example/blinding.m4a","format":"mp4","quality":"320kbps","codec":"aac"}"#
                    } else {
                        "{}"
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let db = Database::open_in_memory().unwrap();
        let base_url = format!("http://127.0.0.1:{port}");
        add_server(&db, "Test Saavn".into(), base_url.clone()).unwrap();
        set_prefer_first(&db, true).unwrap();

        let http = build_extension_http_client();
        let test_res = test_server(&http, &base_url).await;
        assert!(test_res.ok, "{}", test_res.message);
        assert_eq!(test_res.sample_bitrate_kbps, Some(320));

        let track = sample_track("Blinding Lights", "The Weeknd", 200_000);
        let stream = resolve_from_enabled_servers(&http, &db, &track)
            .await
            .expect("should resolve from mock server");
        assert_eq!(stream.url, "https://cdn.example/blinding.m4a");
        assert_eq!(stream.mime_type, "audio/mp4");
        assert_eq!(stream.bitrate, 320);
        assert_eq!(stream.resolver_plugin_id, "extension320");
        assert_eq!(stream.resolved_track_id.as_deref(), Some("ext-42"));
    }
}
