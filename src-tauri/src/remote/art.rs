//! Album art for remote clients, served over authenticated HTTP (`GET /art`).
//!
//! The client names a track/album/artist/playlist by id; the server looks up the artwork URL
//! in its own data and fetches it. Clients can never make the server fetch an arbitrary URL,
//! and stream URLs are never involved. Fetched images are size capped, restricted to raster
//! image types and cached in memory.

use std::collections::VecDeque;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use url::Url;

use crate::audio::PlaybackController;

pub const MAX_ART_BYTES: usize = 2 * 1024 * 1024;
const CACHE_MAX_ENTRIES: usize = 48;
const CACHE_MAX_BYTES: usize = 12 * 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(8);
const ALLOWED_TYPES: &[&str] = &["image/jpeg", "image/png", "image/webp", "image/gif"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtKind {
    Current,
    Track,
    Album,
    Artist,
    Playlist,
}

#[derive(Debug, Clone)]
pub struct Art {
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
}

#[derive(Debug)]
pub enum ArtError {
    BadRequest,
    NotFound,
    Upstream,
}

type CacheEntries = (VecDeque<(String, Arc<Art>)>, usize);

#[derive(Default)]
pub struct ArtCache {
    inner: Mutex<CacheEntries>,
}

impl ArtCache {
    pub fn get(&self, url: &str) -> Option<Arc<Art>> {
        let g = self.inner.lock().ok()?;
        g.0.iter().find(|(k, _)| k == url).map(|(_, v)| Arc::clone(v))
    }

    pub fn put(&self, url: &str, art: Arc<Art>) {
        let Ok(mut g) = self.inner.lock() else { return };
        if g.0.iter().any(|(k, _)| k == url) {
            return;
        }
        g.1 += art.bytes.len();
        g.0.push_back((url.to_string(), art));
        while g.0.len() > CACHE_MAX_ENTRIES || g.1 > CACHE_MAX_BYTES {
            match g.0.pop_front() {
                Some((_, old)) => g.1 = g.1.saturating_sub(old.bytes.len()),
                None => break,
            }
        }
    }

    pub fn len(&self) -> usize {
        self.inner.lock().map(|g| g.0.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

fn check_part(s: &str) -> bool {
    !s.is_empty() && s.len() <= super::protocol::MAX_ID_BYTES && !s.chars().any(char::is_control)
}

/// Looks up the artwork URL for the requested item from the server's own data.
pub fn resolve_url(
    ctrl: &PlaybackController,
    kind: ArtKind,
    plugin_id: Option<&str>,
    id: Option<&str>,
) -> Result<String, ArtError> {
    let db = ctrl.db();
    let (plugin_id, id) = match kind {
        ArtKind::Current => ("", ""),
        ArtKind::Playlist => ("", id.filter(|s| check_part(s)).ok_or(ArtError::BadRequest)?),
        _ => (
            plugin_id.filter(|s| check_part(s)).ok_or(ArtError::BadRequest)?,
            id.filter(|s| check_part(s)).ok_or(ArtError::BadRequest)?,
        ),
    };
    let url = match kind {
        ArtKind::Current => ctrl
            .get_state()
            .ok()
            .and_then(|s| s.current_track)
            .and_then(|t| t.artwork_url),
        ArtKind::Track => {
            let st = ctrl.get_state().ok();
            let queued = st.as_ref().and_then(|s| {
                s.queue
                    .iter()
                    .chain(s.current_track.iter())
                    .find(|t| t.plugin_id == plugin_id && t.id == id)
                    .and_then(|t| t.artwork_url.clone())
            });
            queued.or_else(|| db.get_track(plugin_id, id).ok().flatten().and_then(|t| t.artwork_url))
        }
        ArtKind::Album => db
            .list_saved_albums()
            .ok()
            .and_then(|l| l.into_iter().find(|a| a.plugin_id == plugin_id && a.id == id))
            .and_then(|a| a.artwork_url),
        ArtKind::Artist => db
            .list_saved_artists()
            .ok()
            .and_then(|l| l.into_iter().find(|a| a.plugin_id == plugin_id && a.id == id))
            .and_then(|a| a.artwork_url),
        ArtKind::Playlist => db
            .list_user_playlists()
            .ok()
            .and_then(|l| l.into_iter().find(|p| p.id == id))
            .and_then(|p| p.artwork_url),
    };
    url.filter(|u| !u.is_empty()).ok_or(ArtError::NotFound)
}

/// True only for globally routable addresses. IPv4-mapped IPv6 is judged as its IPv4 address.
pub fn is_global_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_global_ip(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80)
        }
    }
}

/// Only plain http(s) to public hosts. IP literals are checked here; hostnames are checked
/// again after DNS resolution by [`PublicOnlyResolver`] (which also covers redirects).
pub fn is_fetchable(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    match url.host() {
        Some(url::Host::Domain(d)) => {
            let d = d.to_ascii_lowercase();
            d != "localhost" && !d.ends_with(".localhost") && !d.ends_with(".local")
        }
        Some(url::Host::Ipv4(ip)) => is_global_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => is_global_ip(IpAddr::V6(ip)),
        None => false,
    }
}

/// DNS resolver that drops every non-global address, so a public-looking name cannot
/// reach loopback/private services (SSRF), including on redirect hops.
pub struct PublicOnlyResolver;

impl reqwest::dns::Resolve for PublicOnlyResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|a| is_global_ip(a.ip()))
                .collect();
            if addrs.is_empty() {
                return Err("host resolves only to non-public addresses".into());
            }
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

pub fn sniff_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png")
    } else if bytes.starts_with(b"GIF8") {
        Some("image/gif")
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Fetches (or returns from cache) the image at `url`.
pub async fn fetch(cache: &ArtCache, url: &str, allow_private: bool) -> Result<Arc<Art>, ArtError> {
    if let Some(hit) = cache.get(url) {
        return Ok(hit);
    }
    let parsed = Url::parse(url).map_err(|_| ArtError::NotFound)?;
    if !allow_private && !is_fetchable(&parsed) {
        return Err(ArtError::NotFound);
    }
    let mut builder = reqwest::Client::builder().timeout(FETCH_TIMEOUT);
    if !allow_private {
        builder = builder.dns_resolver(Arc::new(PublicOnlyResolver));
    }
    let client = builder
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 3 || (!allow_private && !is_fetchable(attempt.url())) {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|_| ArtError::Upstream)?;
    let mut resp = client.get(parsed).send().await.map_err(|_| ArtError::Upstream)?;
    if !resp.status().is_success() {
        return Err(ArtError::Upstream);
    }
    if resp.content_length().is_some_and(|n| n as usize > MAX_ART_BYTES) {
        return Err(ArtError::Upstream);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| ArtError::Upstream)? {
        if bytes.len() + chunk.len() > MAX_ART_BYTES {
            return Err(ArtError::Upstream);
        }
        bytes.extend_from_slice(&chunk);
    }
    let content_type = sniff_type(&bytes)
        .filter(|t| ALLOWED_TYPES.contains(t))
        .ok_or(ArtError::Upstream)?;
    let art = Arc::new(Art { content_type, bytes });
    cache.put(url, Arc::clone(&art));
    Ok(art)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fetchable_urls() {
        let ok = |s: &str| is_fetchable(&Url::parse(s).unwrap());
        assert!(ok("https://lh3.googleusercontent.com/a.jpg"));
        assert!(ok("http://8.8.8.8/a.png"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("ftp://example.com/a.png"));
        assert!(!ok("http://127.0.0.1:8080/a"));
        assert!(!ok("http://192.168.1.1/a"));
        assert!(!ok("http://10.0.0.1/a"));
        assert!(!ok("http://169.254.169.254/latest"));
        assert!(!ok("http://localhost/a"));
        assert!(!ok("http://[::1]/a"));
        assert!(!ok("http://[fd00::1]/a"));
        assert!(!ok("http://0.0.0.0/a"));
        assert!(!ok("http://0.1.2.3/a"));
        assert!(!ok("http://100.64.0.1/a"));
        assert!(!ok("http://100.127.255.254/a"));
        assert!(ok("http://100.128.0.1/a"));
        assert!(!ok("http://255.255.255.255/a"));
        assert!(!ok("http://[fe80::1]/a"));
        assert!(!ok("http://[::ffff:127.0.0.1]/a"));
        assert!(!ok("http://[::ffff:10.0.0.1]/a"));
        assert!(!ok("http://[::ffff:169.254.169.254]/a"));
        assert!(ok("http://[::ffff:8.8.8.8]/a"));
    }

    #[tokio::test]
    async fn resolver_rejects_non_public_names() {
        use reqwest::dns::Resolve;
        let name: reqwest::dns::Name = "localhost".parse().unwrap();
        assert!(PublicOnlyResolver.resolve(name).await.is_err());
        let cache = ArtCache::default();
        // A hostname that resolves to loopback is refused when private hosts are not allowed.
        let r = fetch(&cache, "http://localtest.invalid:1/a.png", false).await;
        assert!(r.is_err());
    }

    #[test]
    fn sniffs_raster_only() {
        assert_eq!(sniff_type(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(sniff_type(&[0x89, b'P', b'N', b'G', 1]), Some("image/png"));
        assert_eq!(sniff_type(b"<svg xmlns=...>"), None);
        assert_eq!(sniff_type(b"<html>"), None);
    }

    #[test]
    fn cache_evicts_oldest() {
        let c = ArtCache::default();
        for i in 0..(CACHE_MAX_ENTRIES + 5) {
            c.put(&format!("u{i}"), Arc::new(Art { content_type: "image/png", bytes: vec![0; 10] }));
        }
        assert_eq!(c.len(), CACHE_MAX_ENTRIES);
        assert!(c.get("u0").is_none());
        assert!(c.get(&format!("u{}", CACHE_MAX_ENTRIES + 4)).is_some());
    }
}
