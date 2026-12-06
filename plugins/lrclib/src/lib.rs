use agmusic_plugin_api::{
    LyricLine, Lyrics, LyricsPlugin, Plugin, PluginError, PluginManifest, PluginResult, Track,
};
use async_trait::async_trait;
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use tracing::{debug, warn};

const PLUGIN_ID: &str = "lrclib";
const LRCLIB_GET_URL: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH_URL: &str = "https://lrclib.net/api/search";
const LRCLIB_USER_AGENT: &str = "AGMusic/0.1.0 (https://github.com/agmusic)";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibEntry {
    #[serde(default)]
    synced_lyrics: Option<String>,
    #[serde(default)]
    plain_lyrics: Option<String>,
    #[serde(default)]
    instrumental: bool,
}

/// Lyrics plugin backed by the public LRCLIB API.
pub struct LrclibPlugin {
    manifest: PluginManifest,
    http: Client,
}

impl LrclibPlugin {
    /// Creates a new [`LrclibPlugin`] using `rustls-tls` and the embedded `plugin.json` manifest.
    pub fn new() -> PluginResult<Self> {
        let manifest = PluginManifest::from_json_str(include_str!("../plugin.json"))?;
        let http = Client::builder()
            .user_agent(LRCLIB_USER_AGENT)
            .build()
            .map_err(|err| PluginError::Internal(format!("failed to build HTTP client: {err}")))?;
        Ok(Self { manifest, http })
    }

    async fn fetch_exact_match(&self, track: &Track) -> PluginResult<Option<Lyrics>> {
        let title = track.title.trim();
        let artist = track.artists.join(", ");
        let artist_trimmed = artist.trim();
        if title.is_empty() || artist_trimmed.is_empty() {
            return Ok(None);
        }

        let mut params: Vec<(&str, String)> = vec![
            ("track_name", title.to_string()),
            ("artist_name", artist_trimmed.to_string()),
        ];
        if let Some(album) = track.album.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("album_name", album.to_string()));
        }
        if track.duration_ms > 0 {
            params.push(("duration", (track.duration_ms / 1000).to_string()));
        }

        let response = self
            .http
            .get(LRCLIB_GET_URL)
            .header("User-Agent", LRCLIB_USER_AGENT)
            .query(&params)
            .send()
            .await
            .map_err(|err| PluginError::Network(format!("LRCLIB /api/get request failed: {err}")))?;

        match response.status() {
            StatusCode::NOT_FOUND => return Ok(None),
            StatusCode::TOO_MANY_REQUESTS => return Err(PluginError::RateLimited),
            status if !status.is_success() => {
                let body = response.text().await.unwrap_or_default();
                return Err(PluginError::Network(format!(
                    "HTTP {status} from LRCLIB /api/get: {}",
                    truncate_error(&body)
                )));
            }
            _ => {}
        }

        let entry = response.json::<LrcLibEntry>().await.map_err(|err| {
            PluginError::Network(format!("invalid JSON from LRCLIB /api/get: {err}"))
        })?;
        Ok(entry_to_lyrics(&track.id, entry))
    }

    async fn fetch_search_match(&self, track: &Track) -> PluginResult<Option<Lyrics>> {
        let primary_artist = track
            .artists
            .first()
            .map(String::as_str)
            .map(str::trim)
            .unwrap_or("");
        let query = format!("{} {}", track.title.trim(), primary_artist)
            .trim()
            .to_string();
        if query.is_empty() {
            return Ok(None);
        }

        let response = self
            .http
            .get(LRCLIB_SEARCH_URL)
            .header("User-Agent", LRCLIB_USER_AGENT)
            .query(&[("q", query.as_str())])
            .send()
            .await
            .map_err(|err| {
                PluginError::Network(format!("LRCLIB /api/search request failed: {err}"))
            })?;

        match response.status() {
            StatusCode::NOT_FOUND => return Ok(None),
            StatusCode::TOO_MANY_REQUESTS => return Err(PluginError::RateLimited),
            status if !status.is_success() => {
                let body = response.text().await.unwrap_or_default();
                return Err(PluginError::Network(format!(
                    "HTTP {status} from LRCLIB /api/search: {}",
                    truncate_error(&body)
                )));
            }
            _ => {}
        }

        let entries = response.json::<Vec<LrcLibEntry>>().await.map_err(|err| {
            PluginError::Network(format!("invalid JSON from LRCLIB /api/search: {err}"))
        })?;

        Ok(entries
            .into_iter()
            .find_map(|entry| entry_to_lyrics(&track.id, entry)))
    }
}

#[async_trait]
impl Plugin for LrclibPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn as_lyrics(&self) -> Option<&dyn LyricsPlugin> {
        Some(self)
    }
}

#[async_trait]
impl LyricsPlugin for LrclibPlugin {
    async fn get_lyrics(&self, track: &Track) -> PluginResult<Option<Lyrics>> {
        if track.title.trim().is_empty() {
            return Ok(None);
        }

        match self.fetch_exact_match(track).await {
            Ok(Some(lyrics)) => return Ok(Some(lyrics)),
            Ok(None) => {
                debug!(track_id = %track.id, "LRCLIB /api/get returned no lyrics, falling back to /api/search");
            }
            Err(PluginError::RateLimited) => return Err(PluginError::RateLimited),
            Err(err) => {
                warn!(track_id = %track.id, error = %err, "LRCLIB /api/get failed, falling back to /api/search");
            }
        }

        self.fetch_search_match(track).await
    }
}

fn entry_to_lyrics(track_id: &str, entry: LrcLibEntry) -> Option<Lyrics> {
    if entry.instrumental
        && entry.synced_lyrics.as_deref().is_none_or(|s| s.trim().is_empty())
        && entry.plain_lyrics.as_deref().is_none_or(|s| s.trim().is_empty())
    {
        return None;
    }

    let plain_text = entry
        .plain_lyrics
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(raw_synced) = entry.synced_lyrics.as_deref() {
        let lines = parse_lrc_lines(raw_synced);
        if !lines.is_empty() {
            let fallback_plain = plain_text.or_else(|| {
                let joined = lines
                    .iter()
                    .map(|l| l.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                if joined.is_empty() {
                    None
                } else {
                    Some(joined)
                }
            });
            return Some(Lyrics {
                track_id: track_id.to_string(),
                synced: true,
                lines,
                plain_text: fallback_plain,
                source: PLUGIN_ID.to_string(),
            });
        }
    }

    plain_text.map(|text| Lyrics {
        track_id: track_id.to_string(),
        synced: false,
        lines: Vec::new(),
        plain_text: Some(text),
        source: PLUGIN_ID.to_string(),
    })
}

/// Parses LRC formatted text into chronologically sorted [`LyricLine`] entries.
///
/// Supports `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss]`, and multiple timestamp tags per line
/// such as `[00:12.34][01:02.34]Text`. Non-timestamp metadata tags are ignored.
pub fn parse_lrc_lines(raw_lrc: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();

    for raw_line in raw_lrc.lines() {
        let mut remaining = raw_line.trim();
        if remaining.is_empty() {
            continue;
        }

        let mut timestamps = Vec::new();
        while remaining.starts_with('[') {
            let Some(close_idx) = remaining.find(']') else {
                break;
            };
            let tag = &remaining[1..close_idx];
            if let Some(ms) = parse_lrc_timestamp(tag) {
                timestamps.push(ms);
                remaining = remaining[close_idx + 1..].trim_start();
            } else {
                break;
            }
        }

        if timestamps.is_empty() {
            continue;
        }

        let text = remaining.trim();
        if text.is_empty() {
            continue;
        }

        for time_ms in timestamps {
            lines.push(LyricLine {
                time_ms,
                text: text.to_string(),
                translation: None,
            });
        }
    }

    lines.sort_by_key(|line| line.time_ms);
    lines
}

fn parse_lrc_timestamp(tag: &str) -> Option<u64> {
    let trimmed = tag.trim();
    let (mins_str, rest) = trimmed.split_once(':')?;
    if mins_str.is_empty() || !mins_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mins = mins_str.parse::<u64>().ok()?;

    let (secs_str, frac_ms) = if let Some((s, f)) = rest.split_once('.').or_else(|| rest.split_once(':')) {
        if f.is_empty() || !f.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let frac = parse_fraction_ms(f)?;
        (s, frac)
    } else {
        (rest, 0)
    };

    if secs_str.is_empty() || !secs_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let secs = secs_str.parse::<u64>().ok()?;
    if secs >= 60 {
        return None;
    }

    mins.checked_mul(60)?
        .checked_add(secs)?
        .checked_mul(1000)?
        .checked_add(frac_ms)
}

fn parse_fraction_ms(frac: &str) -> Option<u64> {
    let bytes = frac.as_bytes();
    match bytes.len() {
        1 => frac.parse::<u64>().ok()?.checked_mul(100),
        2 => frac.parse::<u64>().ok()?.checked_mul(10),
        3 => frac.parse::<u64>().ok(),
        _ => frac[..3].parse::<u64>().ok(),
    }
}

fn truncate_error(text: &str) -> &str {
    const MAX_LEN: usize = 200;
    if text.len() <= MAX_LEN {
        text
    } else {
        let mut end = MAX_LEN;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        &text[..end]
    }
}

#[cfg(test)]
mod tests {
    use agmusic_plugin_api::PluginCapability;

    use super::*;

    #[test]
    fn manifest_parses_with_lyrics_capability() {
        let plugin = LrclibPlugin::new().expect("lrclib plugin should initialize");
        let manifest = plugin.manifest();
        assert_eq!(manifest.id, "lrclib");
        assert_eq!(manifest.name, "LRCLIB Lyrics");
        assert!(manifest.has_capability(PluginCapability::Lyrics));
        assert!(!manifest.has_capability(PluginCapability::Catalog));
        assert!(plugin.as_lyrics().is_some());
        assert!(plugin.as_catalog().is_none());
    }

    #[test]
    fn parse_lrc_lines_handles_centiseconds_milliseconds_and_multiple_tags() {
        let raw = "\
[ar:Signal Runner]
[ti:Midnight Signal]
[01:02.345]Second verse
[00:12.34][02:05.50]Repeated chorus
[00:05.5]Intro line
[00:30]Whole second line
[00:45.00]
";

        let lines = parse_lrc_lines(raw);
        assert_eq!(lines.len(), 5);

        assert_eq!(lines[0].time_ms, 5_500);
        assert_eq!(lines[0].text, "Intro line");

        assert_eq!(lines[1].time_ms, 12_340);
        assert_eq!(lines[1].text, "Repeated chorus");

        assert_eq!(lines[2].time_ms, 30_000);
        assert_eq!(lines[2].text, "Whole second line");

        assert_eq!(lines[3].time_ms, 62_345);
        assert_eq!(lines[3].text, "Second verse");

        assert_eq!(lines[4].time_ms, 125_500);
        assert_eq!(lines[4].text, "Repeated chorus");
    }

    #[test]
    fn parse_lrc_lines_ignores_malformed_and_preserves_bracketed_lyric_text() {
        let raw = "\
[by:Someone]
[invalid:99]Should be skipped
[00:10.00][Intro] Spoken word
[00:75.00]Invalid seconds
";

        let lines = parse_lrc_lines(raw);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].time_ms, 10_000);
        assert_eq!(lines[0].text, "[Intro] Spoken word");
    }

    #[test]
    fn entry_to_lyrics_falls_back_to_plain_lyrics_and_skips_empty_instrumental() {
        let plain_entry = LrcLibEntry {
            synced_lyrics: Some("[ar:Only Metadata]".to_string()),
            plain_lyrics: Some("  Line one\nLine two  ".to_string()),
            instrumental: false,
        };
        let plain_lyrics = entry_to_lyrics("t1", plain_entry).expect("plain fallback");
        assert!(!plain_lyrics.synced);
        assert!(plain_lyrics.lines.is_empty());
        assert_eq!(plain_lyrics.plain_text.as_deref(), Some("Line one\nLine two"));
        assert_eq!(plain_lyrics.source, "lrclib");

        let instrumental_entry = LrcLibEntry {
            synced_lyrics: None,
            plain_lyrics: None,
            instrumental: true,
        };
        assert!(entry_to_lyrics("t2", instrumental_entry).is_none());
    }
}
