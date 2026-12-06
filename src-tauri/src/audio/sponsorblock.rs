use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, RwLock};
use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use tracing::debug;

const SPONSORBLOCK_BASE_URL: &str = "https://sponsor.ajay.app";
const SPONSORBLOCK_TIMEOUT: Duration = Duration::from_secs(3);
const SPONSORBLOCK_CACHE_LIMIT: usize = 64;
const SPONSORBLOCK_HYSTERESIS_MS: u64 = 250;
const SPONSORBLOCK_CATEGORIES_JSON: &str =
    r#"["music_offtopic","intro","outro","sponsor","selfpromo","interaction"]"#;

/// Skippable SponsorBlock time range in milliseconds for a YouTube video/track.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub category: String,
}

#[derive(Debug, Deserialize)]
struct RawSponsorBlockEntry {
    #[serde(default)]
    segment: Vec<f64>,
    #[serde(default)]
    category: String,
}

/// Async SponsorBlock client with a 3-second timeout and bounded 64-entry in-memory cache.
pub struct SponsorBlockClient {
    http: Client,
    base_url: String,
    cache: RwLock<HashMap<String, Vec<SkipSegment>>>,
    cache_order: Mutex<VecDeque<String>>,
}

impl Default for SponsorBlockClient {
    fn default() -> Self {
        Self::new()
    }
}

impl SponsorBlockClient {
    /// Creates a new [`SponsorBlockClient`] targeting `https://sponsor.ajay.app`.
    pub fn new() -> Self {
        Self::with_base_url(SPONSORBLOCK_BASE_URL.to_string())
    }

    pub(crate) fn with_base_url(base_url: String) -> Self {
        let http = Client::builder()
            .connect_timeout(SPONSORBLOCK_TIMEOUT)
            .timeout(SPONSORBLOCK_TIMEOUT)
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            base_url: base_url.trim_end_matches('/').to_string(),
            cache: RwLock::new(HashMap::new()),
            cache_order: Mutex::new(VecDeque::with_capacity(SPONSORBLOCK_CACHE_LIMIT)),
        }
    }

    /// Fetches SponsorBlock skip segments for `video_id`, returning an empty `Vec` quietly on 404,
    /// network error, or timeout.
    pub async fn fetch_segments(&self, video_id: &str) -> Vec<SkipSegment> {
        let trimmed = video_id.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }

        if let Ok(guard) = self.cache.read() {
            if let Some(cached) = guard.get(trimmed) {
                return cached.clone();
            }
        }

        let encoded_id: String = url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect();
        let encoded_cats: String =
            url::form_urlencoded::byte_serialize(SPONSORBLOCK_CATEGORIES_JSON.as_bytes()).collect();
        let url = format!(
            "{}/api/skipSegments?videoID={encoded_id}&categories={encoded_cats}",
            self.base_url
        );

        let resp = match self.http.get(&url).timeout(SPONSORBLOCK_TIMEOUT).send().await {
            Ok(r) => r,
            Err(err) => {
                debug!(video_id = trimmed, error = %err, "SponsorBlock request failed");
                return Vec::new();
            }
        };

        if resp.status() == StatusCode::NOT_FOUND {
            self.insert_cache(trimmed.to_string(), Vec::new());
            return Vec::new();
        }
        if !resp.status().is_success() {
            debug!(
                video_id = trimmed,
                status = %resp.status(),
                "SponsorBlock returned non-success status"
            );
            return Vec::new();
        }

        let body = match resp.text().await {
            Ok(text) => text,
            Err(err) => {
                debug!(video_id = trimmed, error = %err, "failed reading SponsorBlock body");
                return Vec::new();
            }
        };

        let segments = parse_skip_segments(&body);
        self.insert_cache(trimmed.to_string(), segments.clone());
        segments
    }

    /// Finds the active [`SkipSegment`] covering `position_ms`, applying a 250ms hysteresis
    /// margin before `end_ms` so seeking to `end_ms` never re-triggers in a loop.
    pub fn find_segment_at(segments: &[SkipSegment], position_ms: u64) -> Option<SkipSegment> {
        segments
            .iter()
            .find(|seg| {
                seg.end_ms > seg.start_ms.saturating_add(SPONSORBLOCK_HYSTERESIS_MS)
                    && position_ms >= seg.start_ms
                    && position_ms < seg.end_ms.saturating_sub(SPONSORBLOCK_HYSTERESIS_MS)
            })
            .cloned()
    }

    fn insert_cache(&self, key: String, value: Vec<SkipSegment>) {
        let Ok(mut cache) = self.cache.write() else {
            return;
        };
        if cache.contains_key(&key) {
            cache.insert(key, value);
            return;
        }
        if let Ok(mut order) = self.cache_order.lock() {
            while cache.len() >= SPONSORBLOCK_CACHE_LIMIT {
                if let Some(oldest) = order.pop_front() {
                    cache.remove(&oldest);
                } else {
                    break;
                }
            }
            order.push_back(key.clone());
        } else if cache.len() >= SPONSORBLOCK_CACHE_LIMIT {
            if let Some(any_key) = cache.keys().next().cloned() {
                cache.remove(&any_key);
            }
        }
        cache.insert(key, value);
    }
}

pub(crate) fn parse_skip_segments(raw_json: &str) -> Vec<SkipSegment> {
    let Ok(parsed) = serde_json::from_str::<Vec<RawSponsorBlockEntry>>(raw_json) else {
        return Vec::new();
    };
    let mut segments: Vec<SkipSegment> = parsed
        .into_iter()
        .filter_map(|entry| {
            let start_s = *entry.segment.first()?;
            let end_s = *entry.segment.get(1)?;
            if !start_s.is_finite() || !end_s.is_finite() || start_s < 0.0 || end_s <= start_s {
                return None;
            }
            let start_ms = (start_s * 1000.0).round() as u64;
            let end_ms = (end_s * 1000.0).round() as u64;
            if end_ms <= start_ms {
                return None;
            }
            let category = if entry.category.trim().is_empty() {
                "sponsor".to_string()
            } else {
                entry.category.trim().to_string()
            };
            Some(SkipSegment {
                start_ms,
                end_ms,
                category,
            })
        })
        .collect();
    segments.sort_by_key(|s| (s.start_ms, s.end_ms));
    segments
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    #[test]
    fn parses_sponsorblock_segments_and_matches_position() {
        let json = r#"[
            {"segment": [125.5, 142.0], "category": "outro"},
            {"segment": [0.0, 12.25], "category": "intro"},
            {"segment": [45.0, 45.0], "category": "sponsor"},
            {"segment": [-1.0, 5.0], "category": "sponsor"},
            {"segment": [60.0, 75.0], "category": "music_offtopic"}
        ]"#;

        let segments = parse_skip_segments(json);
        assert_eq!(segments.len(), 3);
        assert_eq!(segments[0].start_ms, 0);
        assert_eq!(segments[0].end_ms, 12_250);
        assert_eq!(segments[0].category, "intro");
        assert_eq!(segments[1].start_ms, 60_000);
        assert_eq!(segments[1].end_ms, 75_000);
        assert_eq!(segments[1].category, "music_offtopic");
        assert_eq!(segments[2].start_ms, 125_500);
        assert_eq!(segments[2].end_ms, 142_000);

        let matched = SponsorBlockClient::find_segment_at(&segments, 65_000).unwrap();
        assert_eq!(matched.category, "music_offtopic");
        assert_eq!(matched.end_ms, 75_000);

        // 250ms hysteresis near end_ms prevents seek re-trigger loops
        assert!(SponsorBlockClient::find_segment_at(&segments, 74_800).is_none());
        assert!(SponsorBlockClient::find_segment_at(&segments, 75_000).is_none());
        assert!(SponsorBlockClient::find_segment_at(&segments, 30_000).is_none());
    }

    #[tokio::test]
    async fn fetches_caches_and_handles_404_quietly() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let request_count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count_srv = std::sync::Arc::clone(&request_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let counter = std::sync::Arc::clone(&count_srv);
                tokio::spawn(async move {
                    counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let mut reader = BufReader::new(&mut socket);
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line).await;
                    let target = line.split_whitespace().nth(1).unwrap_or("");
                    let resp = if target.contains("videoID=vid-ok") {
                        let body = r#"[{"segment":[10.0,20.0],"category":"sponsor"}]"#;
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

        let client = SponsorBlockClient::with_base_url(format!("http://127.0.0.1:{port}"));
        let segs = client.fetch_segments("vid-ok").await;
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0].start_ms, 10_000);

        // Second fetch hits in-memory cache
        let cached = client.fetch_segments("vid-ok").await;
        assert_eq!(cached, segs);
        assert_eq!(request_count.load(std::sync::atomic::Ordering::SeqCst), 1);

        // 404 returns empty quietly without error
        let missing = client.fetch_segments("vid-missing").await;
        assert!(missing.is_empty());
    }
}
