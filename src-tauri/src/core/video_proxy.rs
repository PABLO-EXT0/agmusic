//! Loopback HTTP proxy that lets the WebView's `<video>` play googlevideo URLs.
//!
//! googlevideo rejects (403) requests whose User-Agent differs from the InnerTube client that
//! resolved the URL, and a `<video src>` cannot set headers. The proxy forwards Range requests
//! upstream with the resolver's User-Agent and streams the bytes back. Only unguessable
//! per-stream tokens are served, and only on 127.0.0.1.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const MAX_REGISTERED: usize = 16;
const MAX_HEAD_BYTES: usize = 16 * 1024;

#[derive(Clone)]
struct Upstream {
    url: String,
    user_agent: String,
}

pub struct VideoProxy {
    port: u16,
    streams: Arc<Mutex<HashMap<String, Upstream>>>,
    order: Mutex<Vec<String>>,
}

impl VideoProxy {
    /// Binds a random loopback port and starts serving in the background.
    pub async fn start() -> std::io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let streams: Arc<Mutex<HashMap<String, Upstream>>> = Arc::default();
        let map = Arc::clone(&streams);
        let http = reqwest::Client::new();
        tauri::async_runtime::spawn(async move {
            while let Ok((sock, _)) = listener.accept().await {
                let (map, http) = (Arc::clone(&map), http.clone());
                tokio::spawn(async move {
                    let _ = serve(sock, map, http).await;
                });
            }
        });
        Ok(Self { port, streams, order: Mutex::default() })
    }

    /// Registers an upstream URL and returns the local URL the `<video>` element should load.
    pub fn register(&self, url: String, user_agent: String) -> String {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let mut order = self.order.lock().unwrap_or_else(|e| e.into_inner());
        let mut streams = self.streams.lock().unwrap_or_else(|e| e.into_inner());
        order.push(token.clone());
        if order.len() > MAX_REGISTERED {
            streams.remove(&order.remove(0));
        }
        streams.insert(token.clone(), Upstream { url, user_agent });
        format!("http://127.0.0.1:{}/v/{token}", self.port)
    }
}

/// Returns `(token, range_header)` from a raw HTTP request head.
fn parse_request(head: &str) -> Option<(String, Option<String>)> {
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    first.next()?; // method
    let token = first.next()?.strip_prefix("/v/")?.to_string();
    let range = lines.find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.eq_ignore_ascii_case("range").then(|| v.trim().to_string())
    });
    Some((token, range))
}

async fn serve(
    mut sock: TcpStream,
    streams: Arc<Mutex<HashMap<String, Upstream>>>,
    http: reqwest::Client,
) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = sock.read(&mut chunk).await?;
        if n == 0 || buf.len() > MAX_HEAD_BYTES {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let head = String::from_utf8_lossy(&buf);
    let Some((token, range)) = parse_request(&head) else {
        return sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
    };
    let upstream = streams.lock().unwrap_or_else(|e| e.into_inner()).get(&token).cloned();
    let Some(upstream) = upstream else {
        return sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
    };

    let mut req = http.get(&upstream.url).header("User-Agent", upstream.user_agent);
    if let Some(r) = range {
        req = req.header("Range", r);
    }
    let mut resp = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            return sock.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        }
    };

    let status = resp.status();
    let mut out = format!(
        "HTTP/1.1 {} {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or("")
    );
    for name in ["content-type", "content-length", "content-range"] {
        if let Some(v) = resp.headers().get(name).and_then(|v| v.to_str().ok()) {
            out.push_str(&format!("{name}: {v}\r\n"));
        }
    }
    out.push_str("\r\n");
    sock.write_all(out.as_bytes()).await?;
    while let Ok(Some(bytes)) = resp.chunk().await {
        sock.write_all(&bytes).await?;
    }
    sock.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_token_and_range_case_insensitively() {
        let head = "GET /v/abc123 HTTP/1.1\r\nHost: x\r\nrAnGe: bytes=10-\r\n\r\n";
        assert_eq!(parse_request(head), Some(("abc123".into(), Some("bytes=10-".into()))));
        assert_eq!(parse_request("GET /other HTTP/1.1\r\n\r\n"), None);
    }

    #[tokio::test]
    async fn forwards_range_and_user_agent_upstream() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_addr = upstream.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = upstream.accept().await.unwrap();
            let mut b = vec![0u8; 4096];
            let n = s.read(&mut b).await.unwrap();
            let req = String::from_utf8_lossy(&b[..n]).to_ascii_lowercase();
            let ok = req.contains("user-agent: test-ua") && req.contains("range: bytes=1-");
            let body = if ok { "ok" } else { "bad" };
            let resp = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            s.write_all(resp.as_bytes()).await.unwrap();
        });

        let streams: Arc<Mutex<HashMap<String, Upstream>>> = Arc::default();
        streams.lock().unwrap().insert(
            "tok".into(),
            Upstream { url: format!("http://{up_addr}/x"), user_agent: "test-ua".into() },
        );
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_addr = proxy.local_addr().unwrap();
        tokio::spawn(async move {
            let (s, _) = proxy.accept().await.unwrap();
            serve(s, streams, reqwest::Client::new()).await.unwrap();
        });

        let mut c = TcpStream::connect(proxy_addr).await.unwrap();
        c.write_all(b"GET /v/tok HTTP/1.1\r\nRange: bytes=1-\r\n\r\n").await.unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).await.unwrap();
        assert!(out.starts_with("HTTP/1.1 206"), "{out}");
        assert!(out.ends_with("ok"), "{out}");
    }
}
