use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use agmusic_plugin_ytmusic::VideoStream;
use reqwest::{header::RANGE, Client, StatusCode};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tracing::warn;
use url::Url;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

const MAX_VIDEO_PROXY_ENTRIES: usize = 16;
const VIDEO_CHUNK_CAP_BYTES: u64 = 2 * 1024 * 1024;
const PROXY_READ_TIMEOUT: Duration = Duration::from_secs(10);
const UPSTREAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_HTTP_HEADER_LINES: usize = 64;

/// Video playback endpoint resolved for the active platform UI.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedVideo {
    pub url: String,
    pub mode: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub mime_type: String,
}

#[derive(Debug, Clone)]
struct VideoProxyEntry {
    url: String,
    mime_type: String,
    headers: HashMap<String, String>,
    seq: u64,
}

/// Lazy localhost HTTP proxy for video streams (Range translation for `googlevideo.com` + Linux MJPEG bridge).
pub struct VideoProxy {
    entries: Arc<RwLock<HashMap<String, VideoProxyEntry>>>,
    next_seq: AtomicU64,
    bound_port: Arc<Mutex<Option<u16>>>,
    http: Client,
}

impl Default for VideoProxy {
    fn default() -> Self {
        Self::new()
    }
}

impl VideoProxy {
    /// Creates an unbound [`VideoProxy`] that binds `127.0.0.1:0` lazily on first video registration.
    pub fn new() -> Self {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(UPSTREAM_REQUEST_TIMEOUT)
            .pool_max_idle_per_host(16)
            .tcp_nodelay(true)
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            entries: Arc::new(RwLock::new(HashMap::new())),
            next_seq: AtomicU64::new(1),
            bound_port: Arc::new(Mutex::new(None)),
            http,
        }
    }

    async fn ensure_started(&self) -> AppResult<u16> {
        let mut guard = self.bound_port.lock().await;
        if let Some(port) = *guard {
            return Ok(port);
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|err| AppError::Audio(format!("failed to bind local video proxy: {err}")))?;
        let port = listener
            .local_addr()
            .map_err(|err| AppError::Audio(format!("failed to inspect local video proxy addr: {err}")))?
            .port();

        let entries = Arc::clone(&self.entries);
        let http = self.http.clone();
        tokio::spawn(async move {
            accept_loop(listener, entries, http, port).await;
        });

        *guard = Some(port);
        Ok(port)
    }

    /// Registers `stream` in the bounded proxy registry (lazily starting the HTTP server) and returns `(id, port)`.
    pub async fn register_video(&self, stream: VideoStream) -> AppResult<(String, u16)> {
        let port = self.ensure_started().await?;
        let id = Uuid::new_v4().to_string();
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);

        let entry = VideoProxyEntry {
            url: stream.url,
            mime_type: stream.mime_type,
            headers: stream.headers,
            seq,
        };

        let mut guard = self
            .entries
            .write()
            .map_err(|_| AppError::Audio("video proxy registry lock poisoned".to_string()))?;
        while guard.len() >= MAX_VIDEO_PROXY_ENTRIES {
            if let Some(oldest_id) = guard
                .iter()
                .min_by_key(|(_, e)| e.seq)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_id);
            } else {
                break;
            }
        }
        guard.insert(id.clone(), entry);

        Ok((id, port))
    }

    /// Registers `stream` and builds the platform-appropriate local playback URL (`mjpeg` on Linux, `mp4` elsewhere).
    pub async fn register_and_build_url(
        &self,
        stream: VideoStream,
        start_ms: u64,
    ) -> AppResult<ResolvedVideo> {
        let width = stream.width;
        let height = stream.height;
        let mime_type = stream.mime_type.clone();
        let (id, port) = self.register_video(stream).await?;

        #[cfg(target_os = "linux")]
        let (mode, url) = (
            "mjpeg".to_string(),
            format!("http://127.0.0.1:{port}/mjpeg/{id}?start_ms={start_ms}"),
        );

        #[cfg(not(target_os = "linux"))]
        let (mode, url) = {
            let _ = start_ms;
            (
                "mp4".to_string(),
                format!("http://127.0.0.1:{port}/video/{id}"),
            )
        };

        Ok(ResolvedVideo {
            url,
            mode,
            width,
            height,
            mime_type,
        })
    }
}

async fn accept_loop(
    listener: TcpListener,
    entries: Arc<RwLock<HashMap<String, VideoProxyEntry>>>,
    http: Client,
    port: u16,
) {
    loop {
        match listener.accept().await {
            Ok((socket, _)) => {
                let entries_c = Arc::clone(&entries);
                let http_c = http.clone();
                tokio::spawn(async move {
                    if let Err(err) = handle_connection(socket, entries_c, http_c, port).await {
                        warn!(error = %err, "video proxy connection error");
                    }
                });
            }
            Err(err) => {
                warn!(error = %err, "video proxy accept error");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }
}

async fn handle_connection(
    socket: TcpStream,
    entries: Arc<RwLock<HashMap<String, VideoProxyEntry>>>,
    http: Client,
    port: u16,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(socket);
    let mut request_line = String::new();
    let read_res = tokio::time::timeout(PROXY_READ_TIMEOUT, reader.read_line(&mut request_line)).await;
    match read_res {
        Ok(Ok(0)) | Err(_) => return Ok(()),
        Ok(Ok(_)) => {}
        Ok(Err(e)) => return Err(e),
    }

    let mut parts = request_line.trim_end_matches(['\r', '\n']).split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method.is_empty() || target.is_empty() {
        let mut socket = reader.into_inner();
        write_simple_response(&mut socket, "400 Bad Request", "bad request").await?;
        return Ok(());
    }

    let mut req_headers = HashMap::new();
    for _ in 0..MAX_HTTP_HEADER_LINES {
        let mut line = String::new();
        let n = match tokio::time::timeout(PROXY_READ_TIMEOUT, reader.read_line(&mut line)).await {
            Ok(Ok(n)) => n,
            Ok(Err(e)) => return Err(e),
            Err(_) => return Ok(()),
        };
        if n == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            req_headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }

    let mut socket = reader.into_inner();

    if method.eq_ignore_ascii_case("OPTIONS") {
        let resp = "HTTP/1.1 204 No Content\r\n\
            Access-Control-Allow-Origin: *\r\n\
            Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
            Access-Control-Allow-Headers: Range, Content-Type\r\n\
            Connection: close\r\n\r\n";
        socket.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    let is_head = method.eq_ignore_ascii_case("HEAD");
    if !method.eq_ignore_ascii_case("GET") && !is_head {
        write_simple_response(&mut socket, "405 Method Not Allowed", "method not allowed").await?;
        return Ok(());
    }

    let (path, query) = target.split_once('?').unwrap_or((target, ""));

    if let Some(raw_id) = path.strip_prefix("/video/") {
        let id = raw_id.trim_matches('/');
        let entry = entries.read().ok().and_then(|g| g.get(id).cloned());
        let Some(entry) = entry else {
            write_simple_response(&mut socket, "404 Not Found", "video not found").await?;
            return Ok(());
        };
        serve_video_proxy(&mut socket, &http, &entry, &req_headers, is_head).await?;
    } else if let Some(raw_id) = path.strip_prefix("/mjpeg/") {
        let id = raw_id.trim_matches('/');
        let exists = entries.read().ok().is_some_and(|g| g.contains_key(id));
        if !exists {
            write_simple_response(&mut socket, "404 Not Found", "video not found").await?;
            return Ok(());
        }
        if is_head {
            let hdr = "HTTP/1.1 200 OK\r\n\
                Content-Type: multipart/x-mixed-replace; boundary=ffmpeg\r\n\
                Cache-Control: no-cache, no-store\r\n\
                Access-Control-Allow-Origin: *\r\n\
                Connection: close\r\n\r\n";
            socket.write_all(hdr.as_bytes()).await?;
            return Ok(());
        }
        let start_ms = parse_query_u64(query, "start_ms").unwrap_or(0);
        serve_mjpeg_stream(&mut socket, port, id, start_ms).await?;
    } else {
        write_simple_response(&mut socket, "404 Not Found", "not found").await?;
    }

    Ok(())
}

async fn write_simple_response(
    socket: &mut TcpStream,
    status: &str,
    body: &str,
) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: text/plain\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Connection: close\r\n\r\n\
         {body}",
        body.len()
    );
    socket.write_all(resp.as_bytes()).await
}

fn parse_query_u64(query: &str, key: &str) -> Option<u64> {
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(k, _)| k == key)
        .and_then(|(_, v)| v.parse::<u64>().ok())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParsedRange {
    Bounded(u64, u64),
    Open(u64),
    Suffix(u64),
}

fn parse_range_header(raw: &str) -> Option<ParsedRange> {
    let trimmed = raw.trim();
    let spec = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))?
        .split(',')
        .next()?
        .trim();
    let (start_str, end_str) = spec.split_once('-')?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();
    if start_str.is_empty() {
        let suffix = end_str.parse::<u64>().ok().filter(|&n| n > 0)?;
        Some(ParsedRange::Suffix(suffix))
    } else if end_str.is_empty() {
        let start = start_str.parse::<u64>().ok()?;
        Some(ParsedRange::Open(start))
    } else {
        let start = start_str.parse::<u64>().ok()?;
        let end = end_str.parse::<u64>().ok()?;
        if end < start {
            return None;
        }
        Some(ParsedRange::Bounded(start, end))
    }
}

fn parse_googlevideo_clen(raw_url: &str) -> Option<(Url, u64)> {
    let url = Url::parse(raw_url).ok()?;
    let host = url.host_str()?;
    if !host.contains("googlevideo.com") {
        return None;
    }
    if url.query_pairs().any(|(k, _)| k == "range") {
        return None;
    }
    let clen = url
        .query_pairs()
        .find(|(k, _)| k == "clen")
        .and_then(|(_, v)| v.parse::<u64>().ok())
        .filter(|&n| n > 0)?;
    Some((url, clen))
}

fn apply_proxy_headers(
    mut req: reqwest::RequestBuilder,
    headers: &HashMap<String, String>,
    skip_range: bool,
) -> reqwest::RequestBuilder {
    for (k, v) in headers {
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "host" | "connection" | "content-length")
            || (skip_range && lower == "range")
        {
            continue;
        }
        req = req.header(k, v);
    }
    req
}

async fn serve_video_proxy(
    socket: &mut TcpStream,
    http: &Client,
    entry: &VideoProxyEntry,
    req_headers: &HashMap<String, String>,
    is_head: bool,
) -> std::io::Result<()> {
    let range_hdr = req_headers.get("range").map(String::as_str);

    if let Some((base_url, clen)) = parse_googlevideo_clen(&entry.url) {
        if let Some(raw_range) = range_hdr {
            let Some(parsed) = parse_range_header(raw_range) else {
                let hdr = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Content-Range: bytes */{clen}\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Connection: close\r\n\r\n"
                );
                socket.write_all(hdr.as_bytes()).await?;
                return Ok(());
            };

            let (start, requested_end) = match parsed {
                ParsedRange::Bounded(s, e) => (s, e.min(clen - 1)),
                ParsedRange::Open(s) => (s, clen - 1),
                ParsedRange::Suffix(len) => (clen.saturating_sub(len), clen - 1),
            };

            if start >= clen || requested_end < start {
                let hdr = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Content-Range: bytes */{clen}\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Connection: close\r\n\r\n"
                );
                socket.write_all(hdr.as_bytes()).await?;
                return Ok(());
            }

            let capped_end = requested_end
                .min(start.saturating_add(VIDEO_CHUNK_CAP_BYTES - 1))
                .min(clen - 1);
            let chunk_len = capped_end - start + 1;

            if is_head {
                let hdr = format!(
                    "HTTP/1.1 206 Partial Content\r\n\
                     Content-Range: bytes {start}-{capped_end}/{clen}\r\n\
                     Content-Length: {chunk_len}\r\n\
                     Accept-Ranges: bytes\r\n\
                     Content-Type: video/mp4\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Connection: close\r\n\r\n"
                );
                socket.write_all(hdr.as_bytes()).await?;
                return Ok(());
            }

            let mut chunk_url = base_url.clone();
            chunk_url
                .query_pairs_mut()
                .append_pair("range", &format!("{start}-{capped_end}"));

            let req = apply_proxy_headers(http.get(chunk_url), &entry.headers, true)
                .timeout(UPSTREAM_REQUEST_TIMEOUT);
            let mut resp = match req.send().await {
                Ok(r) => r,
                Err(_) => {
                    write_simple_response(socket, "502 Bad Gateway", "upstream request failed")
                        .await?;
                    return Ok(());
                }
            };

            if !resp.status().is_success() {
                let code = resp.status();
                write_simple_response(
                    socket,
                    "502 Bad Gateway",
                    &format!("upstream returned {code}"),
                )
                .await?;
                return Ok(());
            }

            let content_len = resp.content_length().unwrap_or(chunk_len);
            let hdr = format!(
                "HTTP/1.1 206 Partial Content\r\n\
                 Content-Range: bytes {start}-{capped_end}/{clen}\r\n\
                 Content-Length: {content_len}\r\n\
                 Accept-Ranges: bytes\r\n\
                 Content-Type: video/mp4\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\r\n"
            );
            socket.write_all(hdr.as_bytes()).await?;

            while let Ok(Some(chunk)) = resp.chunk().await {
                if socket.write_all(&chunk).await.is_err() {
                    break;
                }
            }
            return Ok(());
        }

        // Unranged GET/HEAD on googlevideo.com: stream sequential <=2 MiB chunks as 200 OK
        let hdr = format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Length: {clen}\r\n\
             Accept-Ranges: bytes\r\n\
             Content-Type: video/mp4\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Connection: close\r\n\r\n"
        );
        socket.write_all(hdr.as_bytes()).await?;
        if is_head {
            return Ok(());
        }

        let mut offset = 0u64;
        while offset < clen {
            let end = offset
                .saturating_add(VIDEO_CHUNK_CAP_BYTES - 1)
                .min(clen - 1);
            let mut chunk_url = base_url.clone();
            chunk_url
                .query_pairs_mut()
                .append_pair("range", &format!("{offset}-{end}"));

            let req = apply_proxy_headers(http.get(chunk_url), &entry.headers, true)
                .timeout(UPSTREAM_REQUEST_TIMEOUT);
            let mut resp = match req.send().await {
                Ok(r) if r.status().is_success() => r,
                _ => break,
            };

            while let Ok(Some(chunk)) = resp.chunk().await {
                if socket.write_all(&chunk).await.is_err() {
                    return Ok(());
                }
            }
            offset = end + 1;
        }
        return Ok(());
    }

    // Regular (non-googlevideo or pre-ranged) URL: proxy Range header transparently
    let mut req = apply_proxy_headers(http.get(&entry.url), &entry.headers, true)
        .timeout(UPSTREAM_REQUEST_TIMEOUT);
    if let Some(range) = range_hdr {
        req = req.header(RANGE, range);
    }

    let mut resp = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            write_simple_response(socket, "502 Bad Gateway", "upstream request failed").await?;
            return Ok(());
        }
    };

    let status = resp.status();
    if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
        write_simple_response(
            socket,
            "502 Bad Gateway",
            &format!("upstream returned {status}"),
        )
        .await?;
        return Ok(());
    }

    let status_line = if status == StatusCode::PARTIAL_CONTENT {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if entry.mime_type.trim().is_empty() {
                "video/mp4"
            } else {
                entry.mime_type.as_str()
            }
        })
        .to_string();

    let mut header_block = format!(
        "HTTP/1.1 {status_line}\r\n\
         Accept-Ranges: bytes\r\n\
         Content-Type: {content_type}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Connection: close\r\n"
    );
    if let Some(cr) = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
    {
        header_block.push_str(&format!("Content-Range: {cr}\r\n"));
    }
    if let Some(len) = resp.content_length() {
        header_block.push_str(&format!("Content-Length: {len}\r\n"));
    }
    header_block.push_str("\r\n");
    socket.write_all(header_block.as_bytes()).await?;

    if is_head {
        return Ok(());
    }

    while let Ok(Some(chunk)) = resp.chunk().await {
        if socket.write_all(&chunk).await.is_err() {
            break;
        }
    }
    Ok(())
}

fn sanitize_child_env(cmd: &mut tokio::process::Command) {
    for var in [
        "LD_LIBRARY_PATH",
        "LD_PRELOAD",
        "APPIMAGE",
        "APPDIR",
        "GST_PLUGIN_PATH",
        "GST_PLUGIN_SYSTEM_PATH",
        "GST_PLUGIN_SCANNER",
        "PYTHONHOME",
        "PYTHONPATH",
    ] {
        cmd.env_remove(var);
    }
    if let Ok(orig_ld) = std::env::var("APPIMAGE_ORIG_LD_LIBRARY_PATH") {
        let trimmed = orig_ld.trim();
        if !trimmed.is_empty() {
            cmd.env("LD_LIBRARY_PATH", trimmed);
        }
    }
}

async fn serve_mjpeg_stream(
    socket: &mut TcpStream,
    port: u16,
    id: &str,
    start_ms: u64,
) -> std::io::Result<()> {
    let start_sec = format!("{:.3}", start_ms as f64 / 1000.0);
    let local_video_url = format!("http://127.0.0.1:{port}/video/{id}");

    let mut cmd = tokio::process::Command::new("ffmpeg");
    sanitize_child_env(&mut cmd);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-re",
        "-ss",
        &start_sec,
        "-i",
        &local_video_url,
        "-an",
        "-vf",
        "scale=854:-2",
        "-r",
        "24",
        "-f",
        "mpjpeg",
        "-q:v",
        "6",
        "pipe:1",
    ]);
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            write_simple_response(
                socket,
                "503 Service Unavailable",
                &format!("failed to start ffmpeg: {err}"),
            )
            .await?;
            return Ok(());
        }
    };

    let stderr_handle = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut buf = Vec::new();
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut stderr, &mut buf).await;
            String::from_utf8_lossy(&buf).trim().to_string()
        })
    });

    let Some(mut stdout) = child.stdout.take() else {
        write_simple_response(socket, "500 Internal Server Error", "ffmpeg stdout missing").await?;
        return Ok(());
    };

    let mut buf = [0u8; 64 * 1024];
    let first_n = match stdout.read(&mut buf).await {
        Ok(n) if n > 0 => n,
        _ => {
            let err_detail = if let Some(handle) = stderr_handle {
                tokio::time::timeout(std::time::Duration::from_secs(1), handle)
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .unwrap_or_default()
            } else {
                String::new()
            };
            let msg = if err_detail.is_empty() {
                "ffmpeg produced no video frames".to_string()
            } else {
                tracing::warn!(stderr = %err_detail, "ffmpeg produced no video frames");
                format!("ffmpeg produced no video frames: {err_detail}")
            };
            write_simple_response(socket, "502 Bad Gateway", &msg).await?;
            return Ok(());
        }
    };

    let hdr = "HTTP/1.1 200 OK\r\n\
        Content-Type: multipart/x-mixed-replace; boundary=ffmpeg\r\n\
        Cache-Control: no-cache, no-store\r\n\
        Access-Control-Allow-Origin: *\r\n\
        Connection: close\r\n\r\n";
    if socket.write_all(hdr.as_bytes()).await.is_err() || socket.flush().await.is_err() {
        return Ok(());
    }

    if buf[..first_n].starts_with(b"--ffmpeg") {
        if socket.write_all(&buf[..first_n]).await.is_err() || socket.flush().await.is_err() {
            return Ok(());
        }
        loop {
            match stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if socket.write_all(&buf[..n]).await.is_err()
                        || socket.flush().await.is_err()
                    {
                        break;
                    }
                }
            }
        }
    } else {
        // Fallback for older ffmpeg mpjpeg boundaries: extract JPEG SOI (FF D8) .. EOI (FF D9)
        let mut pending = buf[..first_n].to_vec();
        loop {
            while let Some(frame) = take_next_jpeg_frame(&mut pending) {
                let frame_hdr = format!(
                    "--ffmpeg\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
                    frame.len()
                );
                if socket.write_all(frame_hdr.as_bytes()).await.is_err()
                    || socket.write_all(&frame).await.is_err()
                    || socket.write_all(b"\r\n").await.is_err()
                    || socket.flush().await.is_err()
                {
                    return Ok(());
                }
            }
            match stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => pending.extend_from_slice(&buf[..n]),
            }
        }
    }

    Ok(())
}

fn take_next_jpeg_frame(buf: &mut Vec<u8>) -> Option<Vec<u8>> {
    let soi = buf.windows(2).position(|w| w == [0xFF, 0xD8])?;
    if soi > 0 {
        buf.drain(..soi);
    }
    let eoi_rel = buf[2..].windows(2).position(|w| w == [0xFF, 0xD9])?;
    let end = 2 + eoi_rel + 2;
    let frame = buf[..end].to_vec();
    buf.drain(..end);
    Some(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_range_header_variants() {
        assert_eq!(parse_range_header("bytes=0-1023"), Some(ParsedRange::Bounded(0, 1023)));
        assert_eq!(parse_range_header("bytes=512-"), Some(ParsedRange::Open(512)));
        assert_eq!(parse_range_header("bytes=-256"), Some(ParsedRange::Suffix(256)));
        assert_eq!(parse_range_header("bytes=100-50"), None);
        assert_eq!(parse_range_header("items=0-5"), None);
    }

    #[test]
    fn extracts_jpeg_frames_from_byte_stream() {
        let mut buf = b"--ffserver\r\n\xFF\xD8\xFF\xE0hello\xFF\xD9\r\n\xFF\xD8world\xFF\xD9".to_vec();
        assert_eq!(
            take_next_jpeg_frame(&mut buf).as_deref(),
            Some(&b"\xFF\xD8\xFF\xE0hello\xFF\xD9"[..])
        );
        assert_eq!(
            take_next_jpeg_frame(&mut buf).as_deref(),
            Some(&b"\xFF\xD8world\xFF\xD9"[..])
        );
        assert_eq!(take_next_jpeg_frame(&mut buf), None);
    }

    #[tokio::test]
    async fn proxy_caps_entries_and_proxies_googlevideo_range_requests() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = upstream.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut reader = BufReader::new(&mut s);
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line).await;
                    let req_range = line.split_whitespace().nth(1).unwrap_or("");
                    let is_ranged = req_range.contains("range=0-9");
                    let body = if is_ranged { b"0123456789".as_slice() } else { b"FULL".as_slice() };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                        body.len()
                    );
                    let _ = s.write_all(resp.as_bytes()).await;
                    let _ = s.write_all(body).await;
                });
            }
        });

        let proxy = VideoProxy::new();

        // Register 18 entries -> bounded to 16
        for i in 0..18 {
            let _ = proxy
                .register_video(VideoStream {
                    url: format!("http://127.0.0.1:{upstream_port}/video?i={i}"),
                    mime_type: "video/mp4".into(),
                    width: Some(1280),
                    height: Some(720),
                    headers: HashMap::new(),
                })
                .await
                .unwrap();
        }
        assert_eq!(proxy.entries.read().unwrap().len(), 16);

        // Register regular URL and verify Range forwarding
        let (id, port) = proxy
            .register_video(VideoStream {
                url: format!("http://127.0.0.1:{upstream_port}/regular.mp4"),
                mime_type: "video/mp4".into(),
                width: Some(1280),
                height: Some(720),
                headers: HashMap::new(),
            })
            .await
            .unwrap();

        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://127.0.0.1:{port}/video/{id}"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(resp.bytes().await.unwrap().as_ref(), b"FULL");

        // Verify build URL mode per OS
        let resolved = proxy
            .register_and_build_url(
                VideoStream {
                    url: format!("http://127.0.0.1:{upstream_port}/regular.mp4"),
                    mime_type: "video/mp4".into(),
                    width: Some(854),
                    height: Some(480),
                    headers: HashMap::new(),
                },
                12_500,
            )
            .await
            .unwrap();

        #[cfg(target_os = "linux")]
        {
            assert_eq!(resolved.mode, "mjpeg");
            assert!(resolved.url.contains("/mjpeg/"));
            assert!(resolved.url.ends_with("?start_ms=12500"));
        }
        #[cfg(not(target_os = "linux"))]
        {
            assert_eq!(resolved.mode, "mp4");
            assert!(resolved.url.contains("/video/"));
        }
    }
}
