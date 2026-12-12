use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use agmusic_plugin_api::{AudioStream, PluginError};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

const YTDLP_CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// Returns the managed binary path for desktop `yt-dlp` inside app data.
pub fn managed_ytdlp_path(app: &AppHandle) -> AppResult<PathBuf> {
    let bin_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| AppError::Audio(format!("failed to resolve app data dir: {err}")))?
        .join("bin");
    Ok(dir.join(bin_name))
}

fn official_ytdlp_url() -> &'static str {
    if cfg!(target_os = "windows") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else if cfg!(target_os = "macos") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    }
}

fn find_ytdlp_on_path() -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

async fn download_managed_ytdlp(dest: &Path) -> AppResult<()> {
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|err| {
            AppError::Audio(format!("failed to create bin directory: {err}"))
        })?;
    }

    let client = reqwest::Client::builder()
        .connect_timeout(YTDLP_CONNECT_TIMEOUT)
        .timeout(Duration::from_secs(120))
        .user_agent("AGMusic/1.0")
        .build()
        .map_err(|err| AppError::Audio(format!("failed to build HTTP client: {err}")))?;

    let resp = client
        .get(official_ytdlp_url())
        .send()
        .await
        .map_err(|err| AppError::Audio(format!("failed to download yt-dlp: {err}")))?;

    if !resp.status().is_success() {
        return Err(AppError::Audio(format!(
            "yt-dlp download failed with HTTP {}",
            resp.status()
        )));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|err| AppError::Audio(format!("failed to read yt-dlp binary: {err}")))?;

    let tmp_path = dest.with_extension("part");
    tokio::fs::write(&tmp_path, &bytes)
        .await
        .map_err(|err| AppError::Audio(format!("failed to write yt-dlp binary: {err}")))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o755);
        tokio::fs::set_permissions(&tmp_path, perms)
            .await
            .map_err(|err| AppError::Audio(format!("failed to chmod yt-dlp binary: {err}")))?;
    }

    tokio::fs::rename(&tmp_path, dest)
        .await
        .map_err(|err| AppError::Audio(format!("failed to finalize yt-dlp binary: {err}")))?;

    Ok(())
}

/// Locates an existing `yt-dlp` binary or downloads the official standalone release into app data.
pub async fn find_or_download_ytdlp(app: &AppHandle) -> AppResult<PathBuf> {
    let managed = managed_ytdlp_path(app)?;
    if managed.is_file() {
        return Ok(managed);
    }
    if let Some(sys) = find_ytdlp_on_path() {
        return Ok(sys);
    }
    download_managed_ytdlp(&managed).await?;
    Ok(managed)
}

/// Downloads or updates the managed `yt-dlp` binary and returns its installed version status.
pub async fn update_desktop_ytdlp(app: &AppHandle) -> AppResult<String> {
    let managed = managed_ytdlp_path(app)?;
    download_managed_ytdlp(&managed).await?;

    let mut cmd = tokio::process::Command::new(&managed);
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    let out = cmd
        .output()
        .await
        .map_err(|err| AppError::Audio(format!("failed to verify yt-dlp version: {err}")))?;

    let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.status.success() && !version.is_empty() {
        Ok(format!("yt-dlp updated to {version}"))
    } else {
        Ok("yt-dlp updated cleanly".to_string())
    }
}

struct TempCookieFile(PathBuf);

impl Drop for TempCookieFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Converts a browser `Cookie` header string into Netscape cookie file format.
pub fn format_netscape_cookies(cookie_header: &str) -> String {
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        let Some((name, value)) = trimmed.split_once('=') else {
            continue;
        };
        let key = name.trim();
        let val = value.trim();
        if key.is_empty() {
            continue;
        }
        for domain in [".youtube.com", ".google.com"] {
            out.push_str(&format!("{domain}\tTRUE\t/\tTRUE\t2147483647\t{key}\t{val}\n"));
        }
    }
    out
}

fn mime_type_from_ext(ext: Option<&str>, acodec: Option<&str>) -> String {
    match ext.unwrap_or_default().to_ascii_lowercase().as_str() {
        "m4a" | "mp4" | "aac" => "audio/mp4".to_string(),
        "webm" => "audio/webm".to_string(),
        "opus" => "audio/opus".to_string(),
        "ogg" => "audio/ogg".to_string(),
        "mp3" => "audio/mpeg".to_string(),
        "flac" => "audio/flac".to_string(),
        "wav" => "audio/wav".to_string(),
        _ => match acodec.unwrap_or_default().to_ascii_lowercase().as_str() {
            c if c.contains("opus") => "audio/webm".to_string(),
            c if c.contains("mp4a") => "audio/mp4".to_string(),
            _ => "audio/mpeg".to_string(),
        },
    }
}

/// Parses `--dump-single-json` stdout from `yt-dlp` into an [`AudioStream`].
pub fn parse_ytdlp_json_stream(stdout: &str) -> Result<AudioStream, PluginError> {
    let json: Value = serde_json::from_str(stdout.trim())
        .map_err(|err| PluginError::Internal(format!("invalid yt-dlp JSON output: {err}")))?;

    let stream_url = json
        .get("url")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            json.get("requested_formats")
                .and_then(Value::as_array)
                .and_then(|arr| arr.last())
                .and_then(|v| v.get("url"))
                .and_then(Value::as_str)
        })
        .ok_or_else(|| PluginError::Network("yt-dlp did not return a stream URL".into()))?
        .to_string();

    let ext = json.get("ext").and_then(Value::as_str);
    let acodec = json.get("acodec").and_then(Value::as_str);
    let mime_type = mime_type_from_ext(ext, acodec);
    let bitrate = json
        .get("abr")
        .and_then(Value::as_f64)
        .or_else(|| json.get("tbr").and_then(Value::as_f64))
        .filter(|v| *v > 0.0)
        .map(|v| v.round() as u32)
        .unwrap_or(128);

    let mut headers = HashMap::new();
    if let Some(obj) = json.get("http_headers").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                headers.insert(k.clone(), s.to_string());
            }
        }
    }

    Ok(AudioStream {
        url: stream_url,
        mime_type,
        bitrate,
        expires_at: None,
        headers: if headers.is_empty() {
            None
        } else {
            Some(headers)
        },
        resolver_plugin_id: "ytmusic".to_string(),
        resolved_track_id: None,
    })
}

/// Resolves a playable YouTube/YTMusic audio stream via desktop `yt-dlp`.
pub async fn resolve_via_desktop_ytdlp(
    app: &AppHandle,
    url: &str,
    cookie: Option<String>,
) -> Result<AudioStream, PluginError> {
    let bin = find_or_download_ytdlp(app)
        .await
        .map_err(|err| PluginError::Network(err.to_string()))?;

    let mut cmd = tokio::process::Command::new(&bin);
    cmd.kill_on_drop(true);
    cmd.args([
        "-f",
        "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio/best",
        "--no-playlist",
        "--dump-single-json",
        "--no-warnings",
    ]);

    let _cookie_guard = if let Some(raw_cookie) = cookie.filter(|c| !c.trim().is_empty()) {
        let cookie_path =
            std::env::temp_dir().join(format!("agmusic-cookies-{}.txt", uuid::Uuid::new_v4()));
        let body = format_netscape_cookies(&raw_cookie);
        tokio::fs::write(&cookie_path, body)
            .await
            .map_err(|err| PluginError::Internal(format!("failed to stage cookie file: {err}")))?;
        cmd.arg("--cookies").arg(&cookie_path);
        Some(TempCookieFile(cookie_path))
    } else {
        None
    };

    cmd.arg(url);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    let output = tokio::time::timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| PluginError::Network("yt-dlp stream resolution timed out".into()))?
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                PluginError::Network("yt-dlp is not installed or not on PATH".into())
            } else {
                PluginError::Network(format!("failed to run yt-dlp: {err}"))
            }
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let first_line = stderr.lines().next().unwrap_or("yt-dlp exited with error");
        return Err(PluginError::Network(format!(
            "yt-dlp fallback failed: {first_line}"
        )));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ytdlp_json_stream(&stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_netscape_cookies_writes_youtube_and_google_entries() {
        let formatted = format_netscape_cookies("SAPISID=abc123; PREF=f6=400");
        assert!(formatted.contains("# Netscape HTTP Cookie File"));
        assert!(formatted.contains(".youtube.com\tTRUE\t/\tTRUE\t2147483647\tSAPISID\tabc123"));
        assert!(formatted.contains(".google.com\tTRUE\t/\tTRUE\t2147483647\tPREF\tf6=400"));
    }

    #[test]
    fn parse_ytdlp_json_stream_extracts_url_headers_mime_and_bitrate() {
        let sample = r#"{
            "url": "https://rr1---sn.googlevideo.com/videoplayback?id=1",
            "ext": "webm",
            "acodec": "opus",
            "abr": 128.4,
            "http_headers": {
                "User-Agent": "Mozilla/5.0"
            }
        }"#;
        let stream = parse_ytdlp_json_stream(sample).unwrap();
        assert_eq!(stream.url, "https://rr1---sn.googlevideo.com/videoplayback?id=1");
        assert_eq!(stream.mime_type, "audio/webm");
        assert_eq!(stream.bitrate, 128);
        assert_eq!(
            stream
                .headers
                .as_ref()
                .and_then(|h| h.get("User-Agent"))
                .map(String::as_str),
            Some("Mozilla/5.0")
        );
    }
}
