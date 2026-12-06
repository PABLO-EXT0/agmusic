use std::collections::HashMap;
use std::io::SeekFrom;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use agmusic_plugin_api::{AudioStream, Track};
use async_trait::async_trait;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::OnceCell;
use tracing::warn;
use uuid::Uuid;

use crate::audio::controller::BackendPlaybackSnapshot;
use crate::audio::AudioBackend;
use crate::error::{AppError, AppResult};

pub const DESKTOP_AUDIO_EVENT: &str = "desktop-audio://command";

#[derive(Debug, Clone)]
struct ActiveStream {
    token: String,
    url: String,
    mime_type: String,
    headers: HashMap<String, String>,
}

#[derive(Debug)]
struct DesktopAudioState {
    active_stream: Option<ActiveStream>,
    snapshot: BackendPlaybackSnapshot,
    volume: f32,
    speed: f32,
    normalization: bool,
}

impl Default for DesktopAudioState {
    fn default() -> Self {
        Self {
            active_stream: None,
            snapshot: BackendPlaybackSnapshot::default(),
            volume: 1.0,
            speed: 1.0,
            normalization: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopAudioCommand<'a> {
    action: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mime_type: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    speed: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    normalization: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    track: Option<&'a Track>,
}

/// Desktop [`AudioBackend`] powered by a local HTTP Range proxy + WebAudio frontend bridge.
pub struct DesktopAudioBackend {
    app: Option<AppHandle>,
    state: Arc<RwLock<DesktopAudioState>>,
    port: OnceCell<u16>,
    client: reqwest::Client,
}

impl DesktopAudioBackend {
    /// Creates a new [`DesktopAudioBackend`] bound to `app_handle`.
    pub fn new(app_handle: AppHandle) -> Self {
        Self::with_app(Some(app_handle))
    }

    fn with_app(app: Option<AppHandle>) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            app,
            state: Arc::new(RwLock::new(DesktopAudioState::default())),
            port: OnceCell::new(),
            client,
        }
    }

    #[cfg(test)]
    pub(crate) fn new_for_test() -> Self {
        Self::with_app(None)
    }

    /// Updates playback timing and state reported by the desktop WebAudio bridge.
    pub fn report_state(&self, position_ms: u64, duration_ms: u64, is_playing: bool, ended: bool) {
        if let Ok(mut guard) = self.state.write() {
            guard.snapshot.position_ms = position_ms;
            if duration_ms > 0 {
                guard.snapshot.duration_ms = duration_ms;
            }
            guard.snapshot.is_playing = is_playing;
            guard.snapshot.ended = ended;
        }
    }

    async fn ensure_proxy_port(&self) -> AppResult<u16> {
        let port = self
            .port
            .get_or_try_init(|| async {
                let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|err| {
                    AppError::Audio(format!("failed to bind desktop audio proxy: {err}"))
                })?;
                let local_port = listener
                    .local_addr()
                    .map_err(|err| {
                        AppError::Audio(format!("failed to read proxy address: {err}"))
                    })?
                    .port();

                let state = Arc::clone(&self.state);
                let client = self.client.clone();
                tokio::spawn(async move {
                    run_proxy_loop(listener, state, client).await;
                });

                Ok::<u16, AppError>(local_port)
            })
            .await?;
        Ok(*port)
    }

    fn emit_command(&self, command: &DesktopAudioCommand<'_>) {
        if let Some(app) = &self.app {
            if let Err(err) = app.emit(DESKTOP_AUDIO_EVENT, command) {
                warn!(error = %err, action = command.action, "failed to emit desktop audio command");
            }
        }
    }
}

#[async_trait]
impl AudioBackend for DesktopAudioBackend {
    async fn load_and_play(&self, track: &Track, stream: &AudioStream) -> AppResult<()> {
        let port = self.ensure_proxy_port().await?;
        let token = Uuid::new_v4().to_string();
        let mime_type = if stream.mime_type.trim().is_empty() {
            "audio/mpeg".to_string()
        } else {
            stream.mime_type.clone()
        };

        let (volume, speed, normalization) = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("desktop audio state lock poisoned".into()))?;
            guard.active_stream = Some(ActiveStream {
                token: token.clone(),
                url: stream.url.clone(),
                mime_type: mime_type.clone(),
                headers: stream.headers.clone().unwrap_or_default(),
            });
            guard.snapshot = BackendPlaybackSnapshot {
                position_ms: 0,
                duration_ms: track.duration_ms,
                is_playing: true,
                ended: false,
                pending_action: None,
            };
            (guard.volume, guard.speed, guard.normalization)
        };

        let proxy_url = format!("http://127.0.0.1:{port}/stream/{token}");
        self.emit_command(&DesktopAudioCommand {
            action: "load",
            url: Some(&proxy_url),
            mime_type: Some(&mime_type),
            position_ms: Some(0),
            volume: Some(volume),
            speed: Some(speed),
            normalization: Some(normalization),
            track: Some(track),
        });
        Ok(())
    }

    async fn pause(&self) -> AppResult<()> {
        if let Ok(mut guard) = self.state.write() {
            guard.snapshot.is_playing = false;
        }
        self.emit_command(&DesktopAudioCommand {
            action: "pause",
            url: None,
            mime_type: None,
            position_ms: None,
            volume: None,
            speed: None,
            normalization: None,
            track: None,
        });
        Ok(())
    }

    async fn resume(&self) -> AppResult<()> {
        if let Ok(mut guard) = self.state.write() {
            guard.snapshot.is_playing = true;
            guard.snapshot.ended = false;
        }
        self.emit_command(&DesktopAudioCommand {
            action: "resume",
            url: None,
            mime_type: None,
            position_ms: None,
            volume: None,
            speed: None,
            normalization: None,
            track: None,
        });
        Ok(())
    }

    async fn seek(&self, position_ms: u64) -> AppResult<()> {
        if let Ok(mut guard) = self.state.write() {
            guard.snapshot.position_ms = position_ms;
            guard.snapshot.ended = false;
        }
        self.emit_command(&DesktopAudioCommand {
            action: "seek",
            url: None,
            mime_type: None,
            position_ms: Some(position_ms),
            volume: None,
            speed: None,
            normalization: None,
            track: None,
        });
        Ok(())
    }

    async fn set_volume(&self, volume: f32) -> AppResult<()> {
        let clamped = volume.clamp(0.0, 1.0);
        if let Ok(mut guard) = self.state.write() {
            guard.volume = clamped;
        }
        self.emit_command(&DesktopAudioCommand {
            action: "setVolume",
            url: None,
            mime_type: None,
            position_ms: None,
            volume: Some(clamped),
            speed: None,
            normalization: None,
            track: None,
        });
        Ok(())
    }

    async fn stop(&self) -> AppResult<()> {
        if let Ok(mut guard) = self.state.write() {
            guard.active_stream = None;
            guard.snapshot = BackendPlaybackSnapshot::default();
        }
        self.emit_command(&DesktopAudioCommand {
            action: "stop",
            url: None,
            mime_type: None,
            position_ms: None,
            volume: None,
            speed: None,
            normalization: None,
            track: None,
        });
        Ok(())
    }

    async fn get_snapshot(&self) -> Option<BackendPlaybackSnapshot> {
        self.state.read().ok().map(|guard| guard.snapshot.clone())
    }

    async fn set_playback_speed(&self, speed: f32) -> AppResult<()> {
        let clamped = speed.clamp(0.5, 2.0);
        if let Ok(mut guard) = self.state.write() {
            guard.speed = clamped;
        }
        self.emit_command(&DesktopAudioCommand {
            action: "setSpeed",
            url: None,
            mime_type: None,
            position_ms: None,
            volume: None,
            speed: Some(clamped),
            normalization: None,
            track: None,
        });
        Ok(())
    }

    async fn set_normalization(&self, enabled: bool) -> AppResult<()> {
        if let Ok(mut guard) = self.state.write() {
            guard.normalization = enabled;
        }
        self.emit_command(&DesktopAudioCommand {
            action: "setNormalization",
            url: None,
            mime_type: None,
            position_ms: None,
            volume: None,
            speed: None,
            normalization: Some(enabled),
            track: None,
        });
        Ok(())
    }
}

async fn run_proxy_loop(
    listener: TcpListener,
    state: Arc<RwLock<DesktopAudioState>>,
    client: reqwest::Client,
) {
    loop {
        match listener.accept().await {
            Ok((socket, _)) => {
                let state = Arc::clone(&state);
                let client = client.clone();
                tokio::spawn(async move {
                    if let Err(err) = handle_proxy_connection(socket, state, client).await {
                        warn!(error = %err, "desktop audio proxy connection error");
                    }
                });
            }
            Err(err) => {
                warn!(error = %err, "desktop audio proxy accept failed");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }
}

async fn handle_proxy_connection(
    mut socket: TcpStream,
    state: Arc<RwLock<DesktopAudioState>>,
    client: reqwest::Client,
) -> AppResult<()> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        let read = socket
            .read(&mut chunk)
            .await
            .map_err(|err| AppError::Audio(format!("proxy read failed: {err}")))?;
        if read == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..read]);
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > 16 * 1024 {
            write_simple_response(&mut socket, 431, "Request Header Fields Too Large", b"")
                .await?;
            return Ok(());
        }
    };

    let raw_headers = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = raw_headers.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let path = raw_target.split('?').next().unwrap_or("");

    if method == "OPTIONS" {
        let resp = concat!(
            "HTTP/1.1 204 No Content\r\n",
            "Access-Control-Allow-Origin: *\r\n",
            "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n",
            "Access-Control-Allow-Headers: Range\r\n",
            "Accept-Ranges: bytes\r\n",
            "Connection: close\r\n\r\n"
        );
        socket
            .write_all(resp.as_bytes())
            .await
            .map_err(|err| AppError::Audio(format!("proxy write failed: {err}")))?;
        return Ok(());
    }

    if method != "GET" && method != "HEAD" {
        write_simple_response(&mut socket, 405, "Method Not Allowed", b"").await?;
        return Ok(());
    }

    let Some(token) = path.strip_prefix("/stream/") else {
        write_simple_response(&mut socket, 404, "Not Found", b"Not found").await?;
        return Ok(());
    };

    let mut range_header = None;
    for line in lines {
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("range") {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    range_header = Some(trimmed.to_string());
                }
            }
        }
    }

    let active = state
        .read()
        .ok()
        .and_then(|g| g.active_stream.clone())
        .filter(|s| s.token == token);

    let Some(stream) = active else {
        write_simple_response(&mut socket, 404, "Not Found", b"Stream expired").await?;
        return Ok(());
    };

    let head_only = method == "HEAD";
    if stream.url.starts_with("file://") {
        serve_local_file(&mut socket, &stream, range_header.as_deref(), head_only).await
    } else {
        serve_remote_stream(&mut socket, &client, &stream, range_header.as_deref(), head_only)
            .await
    }
}

async fn serve_local_file(
    socket: &mut TcpStream,
    stream: &ActiveStream,
    range_header: Option<&str>,
    head_only: bool,
) -> AppResult<()> {
    let parsed = url::Url::parse(&stream.url)
        .map_err(|err| AppError::Audio(format!("invalid file URL '{}': {err}", stream.url)))?;
    let path = parsed
        .to_file_path()
        .map_err(|_| AppError::Audio(format!("failed to convert URL '{}' to path", stream.url)))?;

    let mut file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(_) => {
            write_simple_response(socket, 404, "Not Found", b"File not found").await?;
            return Ok(());
        }
    };

    let total_len = file
        .metadata()
        .await
        .map_err(|err| AppError::Audio(format!("file metadata failed: {err}")))?
        .len();

    if total_len == 0 {
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: 0\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
            stream.mime_type
        );
        socket
            .write_all(head.as_bytes())
            .await
            .map_err(|err| AppError::Audio(format!("proxy write failed: {err}")))?;
        return Ok(());
    }

    let (status_line, start, end) = match range_header {
        Some(hdr) => match parse_byte_range(hdr, total_len) {
            Some((s, e)) => ("HTTP/1.1 206 Partial Content", s, e),
            None => {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total_len}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                );
                socket
                    .write_all(resp.as_bytes())
                    .await
                    .map_err(|err| AppError::Audio(format!("proxy write failed: {err}")))?;
                return Ok(());
            }
        },
        None => ("HTTP/1.1 200 OK", 0, total_len - 1),
    };

    let content_len = end - start + 1;
    let mut headers = format!(
        "{status_line}\r\nContent-Type: {}\r\nContent-Length: {content_len}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n",
        stream.mime_type
    );
    if status_line.contains("206") {
        headers.push_str(&format!("Content-Range: bytes {start}-{end}/{total_len}\r\n"));
    }
    headers.push_str("Connection: close\r\n\r\n");

    socket
        .write_all(headers.as_bytes())
        .await
        .map_err(|err| AppError::Audio(format!("proxy header write failed: {err}")))?;

    if !head_only {
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(|err| AppError::Audio(format!("file seek failed: {err}")))?;
        let mut limited = file.take(content_len);
        let _ = tokio::io::copy(&mut limited, socket).await;
    }

    Ok(())
}

async fn serve_remote_stream(
    socket: &mut TcpStream,
    client: &reqwest::Client,
    stream: &ActiveStream,
    range_header: Option<&str>,
    head_only: bool,
) -> AppResult<()> {
    let mut req = if head_only {
        client.head(&stream.url)
    } else {
        client.get(&stream.url)
    };

    for (key, value) in &stream.headers {
        let lower = key.to_ascii_lowercase();
        if matches!(lower.as_str(), "host" | "connection" | "content-length") {
            continue;
        }
        req = req.header(key, value);
    }
    if let Some(range) = range_header {
        req = req.header(reqwest::header::RANGE, range);
    }

    let mut resp = match req.send().await {
        Ok(r) => r,
        Err(err) => {
            let msg = format!("upstream stream request failed: {err}");
            write_simple_response(socket, 502, "Bad Gateway", msg.as_bytes()).await?;
            return Ok(());
        }
    };

    let status = resp.status();
    let reason = status.canonical_reason().unwrap_or("OK");
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(stream.mime_type.as_str());

    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n",
        status.as_u16(),
        reason,
        content_type
    );

    if let Some(len) = resp.headers().get(reqwest::header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()) {
        head.push_str(&format!("Content-Length: {len}\r\n"));
    }
    if let Some(cr) = resp.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()) {
        head.push_str(&format!("Content-Range: {cr}\r\n"));
    }
    let accept_ranges = resp
        .headers()
        .get(reqwest::header::ACCEPT_RANGES)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("bytes");
    head.push_str(&format!("Accept-Ranges: {accept_ranges}\r\nConnection: close\r\n\r\n"));

    socket
        .write_all(head.as_bytes())
        .await
        .map_err(|err| AppError::Audio(format!("proxy header write failed: {err}")))?;

    if !head_only {
        while let Ok(Some(bytes)) = resp.chunk().await {
            if socket.write_all(&bytes).await.is_err() {
                break;
            }
        }
    }

    Ok(())
}

async fn write_simple_response(
    socket: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &[u8],
) -> AppResult<()> {
    let head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        body.len()
    );
    socket
        .write_all(head.as_bytes())
        .await
        .map_err(|err| AppError::Audio(format!("proxy write failed: {err}")))?;
    if !body.is_empty() {
        socket
            .write_all(body)
            .await
            .map_err(|err| AppError::Audio(format!("proxy body write failed: {err}")))?;
    }
    Ok(())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

/// Parses an HTTP `Range: bytes=...` header into an inclusive `(start, end)` byte span.
pub fn parse_byte_range(header: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let spec = header.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start_str, end_str) = spec.split_once('-')?;

    if start_str.is_empty() {
        let suffix: u64 = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }

    let end = if end_str.trim().is_empty() {
        total_len - 1
    } else {
        end_str.trim().parse::<u64>().ok()?.min(total_len - 1)
    };

    if end < start {
        None
    } else {
        Some((start, end))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_byte_range_handles_standard_and_suffix_ranges() {
        assert_eq!(parse_byte_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_byte_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_byte_range("bytes=500-9999", 1000), Some((500, 999)));
        assert_eq!(parse_byte_range("bytes=1000-", 1000), None);
        assert_eq!(parse_byte_range("bytes=200-100", 1000), None);
        assert_eq!(parse_byte_range("items=0-5", 1000), None);
    }

    #[tokio::test]
    async fn desktop_backend_serves_local_file_with_range_and_tracks_snapshot() {
        let dir = std::env::temp_dir().join(format!("agmusic-desktop-test-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let file_path = dir.join("sample.mp3");
        tokio::fs::write(&file_path, b"0123456789abcdef").await.unwrap();
        let file_url = url::Url::from_file_path(&file_path).unwrap().to_string();

        let backend = DesktopAudioBackend::new_for_test();
        let track = Track {
            id: "t1".into(),
            plugin_id: "local".into(),
            title: "Sample".into(),
            artists: vec!["Artist".into()],
            album: Some("Album".into()),
            album_id: None,
            duration_ms: 120_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };
        let stream = AudioStream {
            url: file_url,
            mime_type: "audio/mpeg".into(),
            bitrate: 320,
            expires_at: None,
            headers: None,
            resolver_plugin_id: "local".into(),
            resolved_track_id: Some("t1".into()),
        };

        backend.load_and_play(&track, &stream).await.unwrap();
        let port = backend.ensure_proxy_port().await.unwrap();
        let token = backend
            .state
            .read()
            .unwrap()
            .active_stream
            .as_ref()
            .unwrap()
            .token
            .clone();

        let proxy_url = format!("http://127.0.0.1:{port}/stream/{token}");
        let full = reqwest::get(&proxy_url).await.unwrap();
        assert_eq!(full.status(), reqwest::StatusCode::OK);
        assert_eq!(
            full.headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(full.bytes().await.unwrap().as_ref(), b"0123456789abcdef");

        let partial = backend
            .client
            .get(&proxy_url)
            .header(reqwest::header::RANGE, "bytes=4-9")
            .send()
            .await
            .unwrap();
        assert_eq!(partial.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            partial
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes 4-9/16")
        );
        assert_eq!(partial.bytes().await.unwrap().as_ref(), b"456789");

        backend.report_state(42_500, 120_000, true, false);
        let snap = backend.get_snapshot().await.unwrap();
        assert_eq!(snap.position_ms, 42_500);
        assert_eq!(snap.duration_ms, 120_000);
        assert!(snap.is_playing);
        assert!(!snap.ended);
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
