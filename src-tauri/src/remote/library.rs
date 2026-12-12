//! Library commands for remote clients: search, browse, enqueue, likes, lyrics, playlists.
//!
//! Every argument is validated here; clients only pass ids and the server resolves them to
//! tracks from the local cache / catalog plugins. Stream URLs are never part of any reply.

use std::time::Duration;

use agmusic_plugin_api::{PluginError, SearchType, Track};

use crate::audio::PlaybackController;
use crate::error::AppError;

use super::dispatcher::DispatchError;
use super::protocol::{
    error_code, BrowseKind, DataPayload, LibrarySource, QueuePosition, TrackRef, MAX_PLAYLIST_NAME_CHARS, DEFAULT_PAGE_LIMIT,
    MAX_ENQUEUE_TRACKS, MAX_ID_BYTES, MAX_PAGE_LIMIT, MAX_PAGE_OFFSET, MAX_QUERY_CHARS,
};

/// Upper bound for any catalog/plugin call made on behalf of a phone.
const PLUGIN_TIMEOUT: Duration = Duration::from_secs(12);

type Res<T> = Result<T, DispatchError>;

fn invalid(msg: impl Into<String>) -> DispatchError {
    DispatchError { code: error_code::INVALID_ARGUMENT, message: msg.into() }
}

fn not_found(msg: impl Into<String>) -> DispatchError {
    DispatchError { code: error_code::NOT_FOUND, message: msg.into() }
}

pub(crate) fn check_id(field: &str, id: &str) -> Res<()> {
    if id.is_empty() || id.len() > MAX_ID_BYTES || id.chars().any(char::is_control) {
        return Err(invalid(format!("{field} must be 1-{MAX_ID_BYTES} characters")));
    }
    Ok(())
}

fn check_page(offset: usize, limit: usize) -> Res<()> {
    if limit == 0 || limit > MAX_PAGE_LIMIT {
        return Err(invalid(format!("limit must be between 1 and {MAX_PAGE_LIMIT}")));
    }
    if offset > MAX_PAGE_OFFSET {
        return Err(invalid("offset too large"));
    }
    Ok(())
}

fn check_source(source: &LibrarySource) -> Res<()> {
    match source {
        LibrarySource::Track { plugin_id, id }
        | LibrarySource::OfflinePlaylist { plugin_id, id }
        | LibrarySource::Album { plugin_id, id }
        | LibrarySource::Artist { plugin_id, id } => {
            check_id("plugin_id", plugin_id)?;
            check_id("id", id)
        }
        LibrarySource::Playlist { id, plugin_id } => {
            if let Some(p) = plugin_id {
                check_id("plugin_id", p)?;
            }
            check_id("id", id)
        }
        LibrarySource::Liked => Ok(()),
    }
}

fn page<T: Clone>(all: &[T], offset: usize, limit: usize) -> Vec<T> {
    all.iter().skip(offset).take(limit).cloned().collect()
}

fn plugin_err(err: AppError) -> DispatchError {
    match err {
        AppError::InvalidInput(m) => DispatchError { code: error_code::NOT_FOUND, message: m },
        AppError::Plugin(
            PluginError::NotFound(_)
            | PluginError::Disabled(_)
            | PluginError::UnsupportedCapability(_)
            | PluginError::Unsupported(_),
        ) => not_found("not available from this source"),
        other => DispatchError::from(other),
    }
}

async fn timed<T>(fut: impl std::future::Future<Output = Result<T, AppError>>) -> Res<T> {
    match tokio::time::timeout(PLUGIN_TIMEOUT, fut).await {
        Ok(r) => r.map_err(plugin_err),
        Err(_) => Err(DispatchError {
            code: error_code::INTERNAL,
            message: "the library took too long to respond".into(),
        }),
    }
}

pub async fn search(ctrl: &PlaybackController, query: &str, offset: usize, limit: usize) -> Res<DataPayload> {
    let q = query.trim();
    if q.is_empty() || q.chars().count() > MAX_QUERY_CHARS || q.chars().any(char::is_control) {
        return Err(invalid(format!("query must be 1-{MAX_QUERY_CHARS} characters")));
    }
    check_page(offset, limit)?;
    let result = timed(ctrl.plugin_host().search(q, SearchType::Track, None)).await?;
    Ok(DataPayload::Tracks {
        total: result.tracks.len(),
        items: page(&result.tracks, offset, limit),
        offset,
    })
}

pub fn browse(ctrl: &PlaybackController, what: BrowseKind, offset: usize, limit: usize) -> Res<DataPayload> {
    check_page(offset, limit)?;
    let db = ctrl.db();
    Ok(match what {
        BrowseKind::Playlists => {
            let all = db.list_user_playlists()?;
            DataPayload::Playlists { total: all.len(), items: page(&all, offset, limit), offset }
        }
        BrowseKind::OfflinePlaylists => {
            let all: Vec<_> = db.list_offline_playlists()?.into_iter().map(|p| p.playlist).collect();
            DataPayload::OfflinePlaylists { total: all.len(), items: page(&all, offset, limit), offset }
        }
        BrowseKind::Albums => {
            let all = db.list_saved_albums()?;
            DataPayload::Albums { total: all.len(), items: page(&all, offset, limit), offset }
        }
        BrowseKind::Artists => {
            let all = db.list_saved_artists()?;
            DataPayload::Artists { total: all.len(), items: page(&all, offset, limit), offset }
        }
    })
}

/// Resolves a library source to its tracks (capped at [`MAX_ENQUEUE_TRACKS`]).
async fn resolve_source(ctrl: &PlaybackController, source: &LibrarySource) -> Res<Vec<Track>> {
    check_source(source)?;
    let host = ctrl.plugin_host();
    let db = ctrl.db();
    let mut tracks = match source {
        LibrarySource::Track { plugin_id, id } => {
            vec![db
                .get_track(plugin_id, id)?
                .ok_or_else(|| not_found("track not found; search for it first"))?]
        }
        LibrarySource::Playlist { id, plugin_id: None } => {
            if !db.list_user_playlists()?.iter().any(|p| &p.id == id) {
                return Err(not_found("playlist not found"));
            }
            db.get_user_playlist_tracks(id)?
        }
        LibrarySource::Playlist { id, plugin_id: Some(pid) } => {
            timed(host.get_playlist_tracks(pid, id)).await?
        }
        LibrarySource::OfflinePlaylist { plugin_id, id } => db
            .list_offline_playlists()?
            .into_iter()
            .find(|p| &p.playlist.plugin_id == plugin_id && &p.playlist.id == id)
            .map(|p| p.tracks)
            .ok_or_else(|| not_found("playlist not found"))?,
        LibrarySource::Album { plugin_id, id } => timed(host.get_album(plugin_id, id)).await?.tracks,
        LibrarySource::Artist { plugin_id, id } => timed(host.get_artist(plugin_id, id)).await?.top_tracks,
        LibrarySource::Liked => db.list_liked_tracks()?,
    };
    tracks.truncate(MAX_ENQUEUE_TRACKS);
    Ok(tracks)
}

pub async fn get_tracks(
    ctrl: &PlaybackController,
    source: &LibrarySource,
    offset: usize,
    limit: usize,
) -> Res<DataPayload> {
    check_page(offset, limit)?;
    let all = resolve_source(ctrl, source).await?;
    Ok(DataPayload::Tracks { total: all.len(), items: page(&all, offset, limit), offset })
}

pub async fn enqueue(ctrl: &PlaybackController, source: &LibrarySource, position: QueuePosition) -> Res<()> {
    let tracks = resolve_source(ctrl, source).await?;
    if tracks.is_empty() {
        return Err(not_found("nothing to add"));
    }
    match position {
        QueuePosition::End => ctrl.enqueue_tracks(tracks).await?,
        QueuePosition::Next => ctrl.play_next_tracks(tracks).await?,
    };
    Ok(())
}

fn current_track(ctrl: &PlaybackController) -> Res<Track> {
    ctrl.get_state()?
        .current_track
        .ok_or_else(|| invalid("nothing is playing"))
}

/// The explicitly targeted track (looked up in the desktop cache) or, by default, the current one.
fn target_track(ctrl: &PlaybackController, track: Option<&TrackRef>) -> Res<Track> {
    match track {
        None => current_track(ctrl),
        Some(t) => {
            check_id("plugin_id", &t.plugin_id)?;
            check_id("id", &t.id)?;
            ctrl.db()
                .get_track(&t.plugin_id, &t.id)?
                .ok_or_else(|| not_found("track not found; search for it first"))
        }
    }
}

pub fn set_like(ctrl: &PlaybackController, liked: bool, track: Option<&TrackRef>) -> Res<()> {
    let track = target_track(ctrl, track)?;
    let db = ctrl.db();
    if db.is_track_liked(&track.plugin_id, &track.id)? != liked {
        db.toggle_like_track(&track)?;
    }
    Ok(())
}

pub fn add_to_playlist(ctrl: &PlaybackController, playlist_id: &str, track: Option<&TrackRef>) -> Res<()> {
    check_id("playlist_id", playlist_id)?;
    let track = target_track(ctrl, track)?;
    let db = ctrl.db();
    if !db.list_user_playlists()?.iter().any(|p| p.id == playlist_id) {
        return Err(not_found("playlist not found"));
    }
    if db.get_user_playlist_tracks(playlist_id)?.iter().any(|t| t.id == track.id && t.plugin_id == track.plugin_id) {
        return Ok(());
    }
    db.add_track_to_user_playlist(playlist_id, &track)?;
    Ok(())
}

/// Creates a local playlist from the current queue (capped at [`MAX_ENQUEUE_TRACKS`]).
pub fn save_queue_as_playlist(ctrl: &PlaybackController, name: &str) -> Res<()> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_PLAYLIST_NAME_CHARS || name.chars().any(char::is_control) {
        return Err(invalid(format!("name must be 1-{MAX_PLAYLIST_NAME_CHARS} characters")));
    }
    let mut tracks = ctrl.get_state()?.queue;
    if tracks.is_empty() {
        return Err(invalid("the queue is empty"));
    }
    tracks.truncate(MAX_ENQUEUE_TRACKS);
    let db = ctrl.db();
    let playlist = db.create_user_playlist(name, None)?;
    db.add_tracks_to_user_playlist_dedup(&playlist.id, &tracks, None)?;
    Ok(())
}

pub async fn lyrics(ctrl: &PlaybackController) -> Res<DataPayload> {
    let track = current_track(ctrl)?;
    let lyrics = timed(ctrl.plugin_host().get_lyrics(&track, None)).await?;
    Ok(DataPayload::Lyrics { track_id: track.id, lyrics })
}

/// Default page size re-exported for tests.
pub const DEFAULT_LIMIT: usize = DEFAULT_PAGE_LIMIT;
