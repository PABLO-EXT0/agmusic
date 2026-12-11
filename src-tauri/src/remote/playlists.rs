//! Playlist listing and resolution for remote clients (ids only; tracks never come from the phone).
//!
//! Mirrors the desktop "Add to queue" sources: local user playlists, offline (saved) playlists
//! and playlists exposed by catalog plugins.

use agmusic_plugin_api::Track;

use crate::audio::PlaybackController;

use super::dispatcher::DispatchError;
use super::protocol::{error_code, PlaylistSource, PlaylistSummary};

fn not_found() -> DispatchError {
    DispatchError::new(error_code::NOT_FOUND, "playlist not found")
}

fn composite_id(plugin_id: &str, playlist_id: &str) -> String {
    format!("{plugin_id}:{playlist_id}")
}

fn split_composite(id: &str) -> Result<(&str, &str), DispatchError> {
    match id.split_once(':') {
        Some((p, l)) if !p.is_empty() && !l.is_empty() => Ok((p, l)),
        _ => Err(DispatchError::new(
            error_code::INVALID_ARGUMENT,
            "id must be \"<plugin_id>:<playlist_id>\" for this source",
        )),
    }
}

/// Lists every playlist the desktop can enqueue. Plugin (remote) playlist failures are
/// logged and skipped so local playlists still show up.
pub async fn list_playlists(ctrl: &PlaybackController) -> Result<Vec<PlaylistSummary>, DispatchError> {
    let mut items = Vec::new();
    for p in ctrl.database().list_user_playlists()? {
        items.push(PlaylistSummary {
            id: p.id,
            source: PlaylistSource::User,
            name: p.title,
            track_count: Some(p.track_count),
        });
    }
    for p in ctrl.database().list_offline_playlists()? {
        let pl = p.playlist;
        items.push(PlaylistSummary {
            id: composite_id(&pl.plugin_id, &pl.id),
            source: PlaylistSource::Offline,
            name: pl.title,
            track_count: Some(u32::try_from(p.tracks.len()).unwrap_or(u32::MAX)),
        });
    }
    match ctrl.plugin_host().get_user_playlists(None).await {
        Ok(list) => {
            for pl in list {
                items.push(PlaylistSummary {
                    id: composite_id(&pl.plugin_id, &pl.id),
                    source: PlaylistSource::Plugin,
                    name: pl.title,
                    track_count: Some(pl.track_count),
                });
            }
        }
        Err(e) => tracing::warn!(error = %e, "remote: listing plugin playlists failed"),
    }
    Ok(items)
}

/// Resolves a playlist reference to its ordered tracks. `not_found` if it does not exist.
pub async fn playlist_tracks(
    ctrl: &PlaybackController,
    source: PlaylistSource,
    id: &str,
) -> Result<Vec<Track>, DispatchError> {
    match source {
        PlaylistSource::User => {
            let exists = ctrl.database().list_user_playlists()?.iter().any(|p| p.id == id);
            if !exists {
                return Err(not_found());
            }
            Ok(ctrl.database().get_user_playlist_tracks(id)?)
        }
        PlaylistSource::Offline => {
            let (plugin_id, playlist_id) = split_composite(id)?;
            ctrl.database()
                .list_offline_playlists()?
                .into_iter()
                .find(|p| p.playlist.plugin_id == plugin_id && p.playlist.id == playlist_id)
                .map(|p| p.tracks)
                .ok_or_else(not_found)
        }
        PlaylistSource::Plugin => {
            let (plugin_id, playlist_id) = split_composite(id)?;
            let known = ctrl
                .plugin_host()
                .get_user_playlists(Some(plugin_id))
                .await
                .map(|l| l.iter().any(|p| p.id == playlist_id))
                .unwrap_or(false);
            if !known {
                return Err(not_found());
            }
            Ok(ctrl.plugin_host().get_playlist_tracks(plugin_id, playlist_id).await?)
        }
    }
}
