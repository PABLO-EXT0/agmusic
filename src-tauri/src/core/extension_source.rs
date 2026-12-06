//! Opt-in external high-bitrate source: a user-deployed Echo-protocol server
//! (e.g. EchoMusicApp/320kbs-extension). `GET /search?q=` then `GET /stream/{id}`.
//! Any failure returns `None` so normal YouTube resolution runs.

use std::time::Duration;

use agmusic_plugin_api::{AudioStream, Track};
use serde::Deserialize;

pub const SETTING_ENABLED: &str = "prefer_extension_audio";
/// JSON array of base URLs, tried in order.
pub const SETTING_SERVERS: &str = "extension_servers";

#[derive(Deserialize)]
struct SearchResp {
    #[serde(default)]
    tracks: Vec<Cand>,
}

#[derive(Deserialize)]
struct Cand {
    id: String,
    title: String,
    #[serde(default)]
    artist: String,
    /// Seconds.
    duration: Option<u64>,
}

#[derive(Deserialize)]
struct StreamResp {
    url: String,
    #[serde(default)]
    format: String,
    #[serde(default)]
    quality: String,
}

fn tokens(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect()
}

const QUALIFIERS: [&str; 5] = ["remix", "live", "instrumental", "acoustic", "karaoke"];

/// Strict match: every wanted title token present, qualifiers must agree, artist must overlap.
/// Duration (within 5 s) breaks ties. Returns the index of the best candidate.
fn pick(title: &str, artist: &str, dur_s: u64, cands: &[Cand]) -> Option<usize> {
    let want = tokens(title);
    let want_artists = tokens(artist);
    let mut best: Option<(usize, i64)> = None;
    for (i, c) in cands.iter().enumerate() {
        let have = tokens(&c.title);
        if want.iter().any(|t| !have.contains(t)) {
            continue;
        }
        if QUALIFIERS.iter().any(|q| want.iter().any(|t| t == q) != have.iter().any(|t| t == q)) {
            continue;
        }
        let have_artists = tokens(&c.artist);
        if !want_artists.is_empty() && !want_artists.iter().any(|t| have_artists.contains(t)) {
            continue;
        }
        let diff = c.duration.map_or(i64::MAX / 2, |d| (d as i64 - dur_s as i64).abs());
        if dur_s > 0 && c.duration.is_some() && diff > 5 {
            continue;
        }
        let extra = have.len().saturating_sub(want.len()) as i64;
        let score = diff * 10 + extra;
        if best.is_none_or(|(_, s)| score < s) {
            best = Some((i, score));
        }
    }
    best.map(|(i, _)| i)
}

fn to_stream(r: StreamResp, track_id: &str) -> Option<AudioStream> {
    let u = url::Url::parse(r.url.trim()).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let ext = u.path().rsplit('.').next().unwrap_or("").to_lowercase();
    let kind = if r.format.is_empty() { ext } else { r.format.to_lowercase() };
    let mime = match kind.as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" | "aac" => "audio/mp4",
        _ => return None,
    };
    let kbps = r.quality.trim_end_matches(|c: char| !c.is_ascii_digit()).parse().unwrap_or(160);
    Some(AudioStream {
        url: u.to_string(),
        mime_type: mime.to_string(),
        bitrate: kbps,
        expires_at: None,
        headers: None,
        resolver_plugin_id: "extension".to_string(),
        resolved_track_id: Some(track_id.to_string()),
    })
}

/// Tries one server. `None` on any error or no strict match.
pub async fn resolve(base: &str, track: &Track) -> Option<AudioStream> {
    let base = url::Url::parse(base.trim()).ok().filter(|u| matches!(u.scheme(), "http" | "https"))?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(8)).build().ok()?;
    let artist = track.artists.first().cloned().unwrap_or_default();
    let mut search = base.join("search").ok()?;
    search.query_pairs_mut().append_pair("q", &format!("{} {}", track.title, artist));
    let found: SearchResp = http.get(search).send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
    let c = &found.tracks[pick(&track.title, &artist, track.duration_ms / 1000, &found.tracks)?];
    let mut stream = base.join("stream/").ok()?.join(&c.id).ok()?;
    stream.query_pairs_mut().append_pair("quality", "LOSSLESS");
    let resp: StreamResp = http.get(stream).send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
    to_stream(resp, &c.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(id: &str, title: &str, artist: &str, d: u64) -> Cand {
        Cand { id: id.into(), title: title.into(), artist: artist.into(), duration: Some(d) }
    }

    #[test]
    fn strict_matching() {
        let cands = vec![
            c("remix", "Song (Remix)", "Artist", 200),
            c("wrong", "Song", "Other", 200),
            c("far", "Song", "Artist", 300),
            c("ok", "Song", "Artist", 201),
        ];
        assert_eq!(cands[pick("Song", "Artist", 200, &cands).unwrap()].id, "ok");
        assert!(pick("Missing", "Artist", 200, &cands).is_none());
        assert_eq!(cands[pick("Song Remix", "Artist", 200, &cands).unwrap()].id, "remix");
    }

    #[test]
    fn stream_parsing() {
        let r = |url: &str, f: &str, q: &str| StreamResp { url: url.into(), format: f.into(), quality: q.into() };
        let s = to_stream(r("https://x.test/a.mp4", "m4a", "320kbps"), "id").unwrap();
        assert_eq!((s.mime_type.as_str(), s.bitrate), ("audio/mp4", 320));
        assert!(to_stream(r("file:///etc/passwd", "m4a", "320kbps"), "id").is_none());
        assert!(to_stream(r("https://x.test/a.flac", "flac", ""), "id").is_none());
    }
}
