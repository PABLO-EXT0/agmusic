use agmusic_plugin_api::{Album, Artist, Playlist, SearchType, Track};
use serde::Serialize;
use tauri::State;

use crate::core::{ImportBackupResult, LibraryBackup, ListeningStats, UserPlaylist};
use crate::error::{AppError, AppResult};
use crate::AppState;

/// Summary returned after importing an audio folder into a local playlist with offline files.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLocalFolderResult {
    pub playlist: UserPlaylist,
    pub added_count: u32,
    pub skipped_count: u32,
}

/// Summary returned after merging a remote playlist into an existing local user playlist.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePlaylistResult {
    pub playlist: UserPlaylist,
    pub added_count: u32,
    pub skipped_count: u32,
}

/// Summary returned after importing tracks from CSV text into a local playlist.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCsvResult {
    pub playlist: UserPlaylist,
    pub added_count: u32,
    pub skipped_count: u32,
    pub failed_count: u32,
}

/// Toggles liked status for `track`, returning whether the track is now liked.
#[tauri::command]
pub fn toggle_like_track(state: State<'_, AppState>, track: Track) -> AppResult<bool> {
    state.db.toggle_like_track(&track)
}

/// Lists all liked tracks ordered by most recently liked.
#[tauri::command]
pub fn list_liked_tracks(state: State<'_, AppState>) -> AppResult<Vec<Track>> {
    state.db.list_liked_tracks()
}

/// Lists recently played tracks up to `limit` (default `100`).
#[tauri::command]
pub fn list_history(state: State<'_, AppState>, limit: Option<usize>) -> AppResult<Vec<Track>> {
    state.db.list_history(limit.unwrap_or(100))
}

/// Toggles saved status for `album`, returning whether the album is now saved.
#[tauri::command]
pub fn toggle_save_album(state: State<'_, AppState>, album: Album) -> AppResult<bool> {
    state.db.toggle_save_album(&album)
}

/// Lists all saved albums ordered by most recently saved.
#[tauri::command]
pub fn list_saved_albums(state: State<'_, AppState>) -> AppResult<Vec<Album>> {
    state.db.list_saved_albums()
}

/// Toggles saved status for `artist`, returning whether the artist is now saved.
#[tauri::command]
pub fn toggle_save_artist(state: State<'_, AppState>, artist: Artist) -> AppResult<bool> {
    state.db.toggle_save_artist(&artist)
}

/// Lists all saved artists ordered by most recently saved.
#[tauri::command]
pub fn list_saved_artists(state: State<'_, AppState>) -> AppResult<Vec<Artist>> {
    state.db.list_saved_artists()
}

/// Records a search query in local search history.
#[tauri::command]
pub fn add_search_history(state: State<'_, AppState>, query: String) -> AppResult<()> {
    state.db.add_search_history(&query)
}

/// Lists recent search queries up to `limit` (default `20`).
#[tauri::command]
pub fn list_search_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<String>> {
    state.db.list_search_history(limit.unwrap_or(20))
}

/// Clears all entries from local search history.
#[tauri::command]
pub fn clear_search_history(state: State<'_, AppState>) -> AppResult<()> {
    state.db.clear_search_history()
}

/// Creates a new local user playlist.
#[tauri::command]
pub fn create_user_playlist(
    state: State<'_, AppState>,
    title: String,
    description: Option<String>,
) -> AppResult<UserPlaylist> {
    state
        .db
        .create_user_playlist(&title, description.as_deref())
}

/// Renames an existing local user playlist.
#[tauri::command]
pub fn rename_user_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    title: String,
) -> AppResult<()> {
    state.db.rename_user_playlist(&playlist_id, &title)
}

/// Deletes a local user playlist and its track entries.
#[tauri::command]
pub fn delete_user_playlist(state: State<'_, AppState>, playlist_id: String) -> AppResult<()> {
    state.db.delete_user_playlist(&playlist_id)
}

/// Lists all local user playlists.
#[tauri::command]
pub fn list_user_playlists_local(state: State<'_, AppState>) -> AppResult<Vec<UserPlaylist>> {
    state.db.list_user_playlists()
}

/// Lists ordered tracks inside a local user playlist.
#[tauri::command]
pub fn get_user_playlist_tracks(
    state: State<'_, AppState>,
    playlist_id: String,
) -> AppResult<Vec<Track>> {
    state.db.get_user_playlist_tracks(&playlist_id)
}

/// Appends `track` to a local user playlist.
#[tauri::command]
pub fn add_track_to_user_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    track: Track,
) -> AppResult<()> {
    state.db.add_track_to_user_playlist(&playlist_id, &track)
}

/// Removes the track at `position` from a local user playlist.
#[tauri::command]
pub fn remove_track_from_user_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    position: usize,
) -> AppResult<()> {
    state
        .db
        .remove_track_from_user_playlist(&playlist_id, position)
}

/// Saves a remote playlist permanently as a local user playlist so it persists across sign-out.
#[tauri::command]
pub async fn import_playlist_to_local(
    state: State<'_, AppState>,
    playlist: Playlist,
    tracks: Option<Vec<Track>>,
) -> AppResult<UserPlaylist> {
    let resolved_tracks = match tracks {
        Some(list) => list,
        None => {
            state
                .plugin_host
                .get_playlist_tracks(&playlist.plugin_id, &playlist.id)
                .await?
        }
    };
    state
        .db
        .save_remote_playlist_as_local(&playlist, &resolved_tracks)
}

/// Merges tracks from a remote playlist into an existing local playlist, skipping duplicates.
#[tauri::command]
pub async fn merge_playlist_into_local(
    state: State<'_, AppState>,
    target_playlist_id: String,
    playlist: Playlist,
    tracks: Option<Vec<Track>>,
) -> AppResult<MergePlaylistResult> {
    let resolved_tracks = match tracks {
        Some(list) => list,
        None => {
            state
                .plugin_host
                .get_playlist_tracks(&playlist.plugin_id, &playlist.id)
                .await?
        }
    };
    let (updated, added_count, skipped_count) = state.db.add_tracks_to_user_playlist_dedup(
        &target_playlist_id,
        &resolved_tracks,
        playlist.artwork_url.as_deref(),
    )?;
    Ok(MergePlaylistResult {
        playlist: updated,
        added_count,
        skipped_count,
    })
}

/// Removes duplicate tracks from a local user playlist, returning the removed count.
#[tauri::command]
pub fn deduplicate_user_playlist(state: State<'_, AppState>, playlist_id: String) -> AppResult<u32> {
    state.db.deduplicate_user_playlist(&playlist_id)
}

/// Moves a track inside a local user playlist from `from_index` to `to_index`.
#[tauri::command]
pub fn reorder_user_playlist_tracks(
    state: State<'_, AppState>,
    playlist_id: String,
    from_index: usize,
    to_index: usize,
) -> AppResult<()> {
    state
        .db
        .reorder_user_playlist_tracks(&playlist_id, from_index, to_index)
}

/// Imports a public YouTube or YouTube Music playlist URL into a permanent local user playlist.
#[tauri::command]
pub async fn import_playlist_from_url(
    state: State<'_, AppState>,
    url: String,
) -> AppResult<UserPlaylist> {
    let playlist_id = extract_playlist_id(&url)?;
    let tracks = state
        .plugin_host
        .get_playlist_tracks("ytmusic", &playlist_id)
        .await?;
    if tracks.is_empty() {
        return Err(AppError::InvalidInput(
            "Playlist returned zero playable tracks".to_string(),
        ));
    }

    let short_id: String = playlist_id.chars().take(12).collect();
    let playlist = Playlist {
        id: playlist_id,
        plugin_id: "ytmusic".to_string(),
        title: format!("YouTube Playlist ({short_id})"),
        description: Some(format!("Imported from {}", url.trim())),
        owner: Some("YouTube Music".to_string()),
        artwork_url: tracks.first().and_then(|t| t.artwork_url.clone()),
        track_count: u32::try_from(tracks.len()).unwrap_or(u32::MAX),
    };
    state.db.save_remote_playlist_as_local(&playlist, &tracks)
}

/// Exports a local user playlist as an RFC-4180 CSV document.
#[tauri::command]
pub fn export_playlist_csv(state: State<'_, AppState>, playlist_id: String) -> AppResult<String> {
    let tracks = state.db.get_user_playlist_tracks(&playlist_id)?;
    let mut csv = String::from("title,artists,album,duration_ms,plugin_id,id,artwork_url\n");
    for track in tracks {
        let row = [
            csv_escape(&track.title),
            csv_escape(&track.artists.join("; ")),
            csv_escape(track.album.as_deref().unwrap_or("")),
            csv_escape(&track.duration_ms.to_string()),
            csv_escape(&track.plugin_id),
            csv_escape(&track.id),
            csv_escape(track.artwork_url.as_deref().unwrap_or("")),
        ];
        csv.push_str(&row.join(","));
        csv.push('\n');
    }
    Ok(csv)
}

/// Imports CSV track rows into a new local user playlist, resolving missing track IDs via search.
#[tauri::command]
pub async fn import_playlist_csv(
    state: State<'_, AppState>,
    title: String,
    csv: String,
) -> AppResult<ImportCsvResult> {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err(AppError::InvalidInput(
            "playlist title cannot be empty".to_string(),
        ));
    }
    let rows = parse_rfc4180_csv(&csv);
    if rows.is_empty() {
        return Err(AppError::InvalidInput("CSV input is empty".to_string()));
    }

    let first_lower: Vec<String> = rows[0]
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let has_header = first_lower
        .first()
        .is_some_and(|h| matches!(h.as_str(), "title" | "track" | "song" | "name"));

    let col_idx = |names: &[&str], fallback: usize| -> usize {
        if has_header {
            first_lower
                .iter()
                .position(|h| names.contains(&h.as_str()))
                .unwrap_or(fallback)
        } else {
            fallback
        }
    };

    let idx_title = col_idx(&["title", "track", "song", "name"], 0);
    let idx_artists = col_idx(&["artists", "artist", "artists_name", "author"], 1);
    let idx_album = col_idx(&["album", "album_name"], 2);
    let idx_duration = col_idx(&["duration_ms", "duration", "ms"], 3);
    let idx_plugin = col_idx(&["plugin_id", "source", "provider"], 4);
    let idx_id = col_idx(&["id", "track_id", "video_id"], 5);
    let idx_art = col_idx(&["artwork_url", "artwork", "thumbnail", "cover"], 6);

    let data_rows = if has_header { &rows[1..] } else { &rows[..] };
    let mut resolved_tracks: Vec<Track> = Vec::new();
    let mut failed_count: u32 = 0;

    for row in data_rows {
        let row_title = row.get(idx_title).map(|s| s.trim()).unwrap_or("");
        let row_artists = row.get(idx_artists).map(|s| s.trim()).unwrap_or("");
        if row_title.is_empty() && row_artists.is_empty() {
            continue;
        }

        let plugin_id = row.get(idx_plugin).map(|s| s.trim()).unwrap_or("");
        let track_id = row.get(idx_id).map(|s| s.trim()).unwrap_or("");

        if !plugin_id.is_empty() && !track_id.is_empty() && !row_title.is_empty() {
            let artists = split_csv_artists(row_artists);
            let album = row
                .get(idx_album)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let duration_ms = row
                .get(idx_duration)
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let artwork_url = row
                .get(idx_art)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            resolved_tracks.push(Track {
                id: track_id.to_string(),
                plugin_id: plugin_id.to_string(),
                title: row_title.to_string(),
                artists,
                album,
                album_id: None,
                duration_ms,
                isrc: None,
                artwork_url,
                explicit: None,
            });
            continue;
        }

        let query = if row_artists.is_empty() {
            row_title.to_string()
        } else if row_title.is_empty() {
            row_artists.to_string()
        } else {
            format!("{row_title} {row_artists}")
        };
        match state
            .plugin_host
            .search(&query, SearchType::Track, None)
            .await
        {
            Ok(res) if !res.tracks.is_empty() => {
                resolved_tracks.push(res.tracks[0].clone());
            }
            _ => {
                failed_count = failed_count.saturating_add(1);
            }
        }
    }

    let created = state.db.create_user_playlist(trimmed_title, None)?;
    let (playlist, added_count, skipped_count) = state
        .db
        .add_tracks_to_user_playlist_dedup(&created.id, &resolved_tracks, None)?;

    Ok(ImportCsvResult {
        playlist,
        added_count,
        skipped_count,
        failed_count,
    })
}

/// Computes aggregated listening statistics and Wrapped-style top items for `period`.
#[tauri::command]
pub fn get_listening_stats(state: State<'_, AppState>, period: String) -> AppResult<ListeningStats> {
    state.db.get_listening_stats(&period)
}

/// Exports all liked tracks and local playlists as pretty-printed JSON.
#[tauri::command]
pub fn export_library_json(state: State<'_, AppState>) -> AppResult<String> {
    let backup = state.db.export_library_backup()?;
    serde_json::to_string_pretty(&backup)
        .map_err(|err| AppError::Database(format!("failed to serialize library backup: {err}")))
}

/// Imports a JSON library backup, deduplicating tracks and playlists against existing rows.
#[tauri::command]
pub fn import_library_json(
    state: State<'_, AppState>,
    json: String,
) -> AppResult<ImportBackupResult> {
    let backup: LibraryBackup = serde_json::from_str(json.trim())
        .map_err(|err| AppError::InvalidInput(format!("invalid backup JSON: {err}")))?;
    state.db.import_library_backup(&backup)
}

/// Opens Android's folder picker, copies supported audio files offline, and saves/merges a local playlist.
#[tauri::command]
pub async fn import_local_folder(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<ImportLocalFolderResult> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        use tauri_plugin_android_audio::AndroidAudioExt;
        use crate::core::LocalAudioImportEntry;

        let downloads_dir = app
            .path()
            .app_data_dir()
            .map_err(|err| AppError::Database(format!("failed to resolve app data dir: {err}")))?
            .join("downloads");
        std::fs::create_dir_all(&downloads_dir).map_err(|err| {
            AppError::Download(format!("failed to create downloads directory: {err}"))
        })?;
        let downloads_str = downloads_dir.to_string_lossy().into_owned();

        let response = tokio::task::spawn_blocking(move || {
            app.android_audio().import_local_folder(downloads_str)
        })
        .await
        .map_err(|err| AppError::Download(format!("folder import task failed: {err}")))?
        .map_err(|err| AppError::Download(err.to_string()))?;

        let entries: Vec<LocalAudioImportEntry> = response
            .tracks
            .into_iter()
            .map(|t| LocalAudioImportEntry {
                track: agmusic_plugin_api::Track {
                    id: t.id,
                    plugin_id: "local".to_string(),
                    title: t.title,
                    artists: if t.artists.is_empty() {
                        vec!["Unknown Artist".to_string()]
                    } else {
                        t.artists
                    },
                    album: t.album,
                    album_id: None,
                    duration_ms: t.duration_ms,
                    isrc: None,
                    artwork_url: None,
                    explicit: None,
                },
                file_path: t.file_path,
                mime_type: t.mime_type,
                bitrate: t.bitrate,
                file_size: t.file_size,
            })
            .collect();

        let (playlist, added_count, skipped_count) = state
            .db
            .import_local_audio_playlist(&response.folder_name, &entries)?;
        Ok(ImportLocalFolderResult {
            playlist,
            added_count,
            skipped_count,
        })
    }

    #[cfg(not(target_os = "android"))]
    {
        use std::path::PathBuf;
        use lofty::prelude::{Accessor, AudioFile, TaggedFileExt};
        use lofty::probe::Probe;
        use tauri::Manager;
        use crate::core::LocalAudioImportEntry;

        let picked = rfd::AsyncFileDialog::new()
            .set_title("Select Music Folder")
            .pick_folder()
            .await
            .ok_or_else(|| AppError::InvalidInput("Folder selection cancelled".to_string()))?;

        let root_path: PathBuf = picked.path().to_path_buf();
        let folder_name = root_path
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Local Music")
            .to_string();

        let downloads_dir = app
            .path()
            .app_data_dir()
            .map_err(|err| AppError::Database(format!("failed to resolve app data dir: {err}")))?
            .join("downloads");

        let db_tracks = tokio::task::spawn_blocking(move || -> AppResult<Vec<LocalAudioImportEntry>> {
            std::fs::create_dir_all(&downloads_dir).map_err(|err| {
                AppError::Download(format!("failed to create downloads directory: {err}"))
            })?;

            let audio_files = collect_desktop_audio_files(&root_path)?;
            let mut entries = Vec::with_capacity(audio_files.len());

            for src_path in audio_files {
                let meta = std::fs::metadata(&src_path).map_err(|err| {
                    AppError::Download(format!("failed to read file metadata: {err}"))
                })?;
                let file_size = meta.len();
                let ext = src_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_else(|| "mp3".to_string());

                let rel = src_path.strip_prefix(&root_path).unwrap_or(&src_path);
                let hash = fnv1a_64(rel.to_string_lossy().as_bytes(), file_size);
                let track_id = format!("local_{hash:016x}");
                let dest_path = downloads_dir.join(format!("{track_id}.{ext}"));

                if !dest_path.exists() {
                    std::fs::copy(&src_path, &dest_path).map_err(|err| {
                        AppError::Download(format!(
                            "failed to copy '{}': {err}",
                            src_path.display()
                        ))
                    })?;
                }

                let fallback_title = src_path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Unknown Track")
                    .to_string();

                let mut title = fallback_title;
                let mut artists = vec!["Unknown Artist".to_string()];
                let mut album = None;
                let mut duration_ms: u64 = 0;
                let mut bitrate: u32 = 192;

                if let Ok(tagged) = Probe::open(&src_path).and_then(|p| p.read()) {
                    let props = tagged.properties();
                    let ms = props.duration().as_millis() as u64;
                    if ms > 0 {
                        duration_ms = ms;
                    }
                    if let Some(kbps) = props.audio_bitrate().filter(|&b| b > 0) {
                        bitrate = kbps;
                    }
                    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                        if let Some(t) = tag.title().filter(|v| !v.trim().is_empty()) {
                            title = t.trim().to_string();
                        }
                        if let Some(a) = tag.artist().filter(|v| !v.trim().is_empty()) {
                            artists = vec![a.trim().to_string()];
                        }
                        if let Some(al) = tag.album().filter(|v| !v.trim().is_empty()) {
                            album = Some(al.trim().to_string());
                        }
                    }
                }

                let mime_type = desktop_audio_mime(&ext).to_string();
                entries.push(LocalAudioImportEntry {
                    track: agmusic_plugin_api::Track {
                        id: track_id,
                        plugin_id: "local".to_string(),
                        title,
                        artists,
                        album,
                        album_id: None,
                        duration_ms,
                        isrc: None,
                        artwork_url: None,
                        explicit: None,
                    },
                    file_path: dest_path.to_string_lossy().into_owned(),
                    mime_type,
                    bitrate,
                    file_size,
                });
            }

            Ok(entries)
        })
        .await
        .map_err(|err| AppError::Download(format!("folder import task failed: {err}")))??;

        if db_tracks.is_empty() {
            return Err(AppError::InvalidInput(format!(
                "No supported audio files found in \"{folder_name}\""
            )));
        }

        let (playlist, added_count, skipped_count) = state
            .db
            .import_local_audio_playlist(&folder_name, &db_tracks)?;
        Ok(ImportLocalFolderResult {
            playlist,
            added_count,
            skipped_count,
        })
    }
}

#[cfg(not(target_os = "android"))]
fn collect_desktop_audio_files(root: &std::path::Path) -> AppResult<Vec<std::path::PathBuf>> {
    let mut stack = vec![root.to_path_buf()];
    let mut files = Vec::new();
    while let Some(dir) = stack.pop() {
        let Ok(read_dir) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.is_file() {
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                if matches!(
                    ext.as_str(),
                    "mp3" | "m4a" | "flac" | "ogg" | "opus" | "wav" | "aac" | "webm"
                ) {
                    files.push(path);
                }
            }
        }
    }
    files.sort();
    Ok(files)
}

#[cfg(not(target_os = "android"))]
fn desktop_audio_mime(ext: &str) -> &'static str {
    match ext {
        "m4a" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "wav" => "audio/wav",
        "webm" => "audio/webm",
        _ => "audio/mpeg",
    }
}

#[cfg(not(target_os = "android"))]
fn fnv1a_64(bytes: &[u8], salt: u64) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325 ^ salt;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn extract_playlist_id(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Playlist URL or ID cannot be empty".to_string(),
        ));
    }
    if let Ok(parsed) = url::Url::parse(trimmed) {
        if let Some((_, list)) = parsed.query_pairs().find(|(k, v)| k == "list" && !v.trim().is_empty()) {
            return Ok(list.trim().to_string());
        }
        if let Some(seg) = parsed
            .path_segments()
            .and_then(|mut s| s.rfind(|part| !part.is_empty()))
        {
            if seg.starts_with("PL")
                || seg.starts_with("OLAK")
                || seg.starts_with("VL")
                || seg.starts_with("RD")
            {
                return Ok(seg.to_string());
            }
        }
        return Err(AppError::InvalidInput(
            "Could not find a `list=` playlist parameter in that URL".to_string(),
        ));
    }
    if !trimmed.contains(char::is_whitespace) {
        return Ok(trimmed.to_string());
    }
    Err(AppError::InvalidInput(
        "Enter a valid YouTube / YouTube Music playlist URL or ID".to_string(),
    ))
}

fn csv_escape(field: &str) -> String {
    if field.contains([',', '"', '\n', '\r']) {
        let escaped = field.replace('"', "\"\"");
        format!("\"{escaped}\"")
    } else {
        field.to_string()
    }
}

fn split_csv_artists(raw: &str) -> Vec<String> {
    let sep = if raw.contains(';') { ';' } else { ',' };
    let list: Vec<String> = raw
        .split(sep)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if list.is_empty() {
        vec!["Unknown Artist".to_string()]
    } else {
        list
    }
}

fn parse_rfc4180_csv(input: &str) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut current_field = String::new();
    let mut chars = input.strip_prefix('\u{feff}').unwrap_or(input).chars().peekable();
    let mut in_quotes = false;

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    current_field.push('"');
                    let _ = chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                current_field.push(ch);
            }
        } else {
            match ch {
                '"' if current_field.is_empty() => {
                    in_quotes = true;
                }
                ',' => {
                    current_row.push(std::mem::take(&mut current_field));
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        let _ = chars.next();
                    }
                    current_row.push(std::mem::take(&mut current_field));
                    if current_row.iter().any(|c| !c.trim().is_empty()) {
                        rows.push(std::mem::take(&mut current_row));
                    } else {
                        current_row.clear();
                    }
                }
                '\n' => {
                    current_row.push(std::mem::take(&mut current_field));
                    if current_row.iter().any(|c| !c.trim().is_empty()) {
                        rows.push(std::mem::take(&mut current_row));
                    } else {
                        current_row.clear();
                    }
                }
                _ => current_field.push(ch),
            }
        }
    }

    if !current_field.is_empty() || !current_row.is_empty() {
        current_row.push(current_field);
        if current_row.iter().any(|c| !c.trim().is_empty()) {
            rows.push(current_row);
        }
    }

    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_youtube_music_and_watch_playlist_ids() {
        assert_eq!(
            extract_playlist_id("https://music.youtube.com/playlist?list=PL123abc").unwrap(),
            "PL123abc"
        );
        assert_eq!(
            extract_playlist_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_xyz")
                .unwrap(),
            "OLAK5uy_xyz"
        );
        assert_eq!(extract_playlist_id("PLdirect99").unwrap(), "PLdirect99");
        assert!(extract_playlist_id("https://music.youtube.com/watch?v=abc").is_err());
    }

    #[test]
    fn parses_rfc4180_quoted_csv_fields() {
        let raw = "title,artists,album\n\"Hello, \"\"World\"\"\",\"Artist A; Artist B\",Album 1\n";
        let rows = parse_rfc4180_csv(raw);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1], vec!["Hello, \"World\"", "Artist A; Artist B", "Album 1"]);
    }
}
