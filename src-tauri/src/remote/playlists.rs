//! Playlist listing and resolution for remote clients (ids only; tracks never come from the phone).
//!
//! Mirrors the desktop "Add to queue" sources: local user playlists, offline (saved) playlists
//! and playlists exposed by catalog plugins.

use std::future::Future;
use std::time::Duration;

use agmusic_plugin_api::Track;

use crate::audio::PlaybackController;
use crate::error::AppResult;

use super::dispatcher::DispatchError;
use super::protocol::{error_code, PlaylistSource, PlaylistSummary};

fn not_found() -> DispatchError {
    DispatchError::new(error_code::NOT_FOUND, "playlist not found")
}

fn composite_id(plugin_id: &str, playlist_id: &str) -> String {
    format!("{plugin_id}:{playlist_id}")
}

/// Splits `"<plugin_id>:<playlist_id>"`. Plugin ids may themselves contain ':', so the longest
/// known plugin id that prefixes the string wins; unknown ids fall back to the first ':'.
fn split_composite<'a>(id: &'a str, known: &[String]) -> Result<(&'a str, &'a str), DispatchError> {
    let best = known
        .iter()
        .filter(|k| id.len() > k.len() + 1 && id.starts_with(k.as_str()) && id.as_bytes()[k.len()] == b':')
        .max_by_key(|k| k.len());
    if let Some(k) = best {
        return Ok((&id[..k.len()], &id[k.len() + 1..]));
    }
    match id.split_once(':') {
        Some((p, l)) if !p.is_empty() && !l.is_empty() => Ok((p, l)),
        _ => Err(DispatchError::new(
            error_code::INVALID_ARGUMENT,
            "id must be \"<plugin_id>:<playlist_id>\" for this source",
        )),
    }
}

fn known_plugin_ids(ctrl: &PlaybackController) -> Vec<String> {
    ctrl.plugin_host()
        .list_plugins()
        .map(|l| l.into_iter().map(|i| i.manifest.id).collect())
        .unwrap_or_default()
}

/// Upper bound for any plugin (network) call so a slow plugin cannot stall the socket loop.
const PLUGIN_TIMEOUT: Duration = Duration::from_secs(10);

/// Runs a plugin future with [`PLUGIN_TIMEOUT`], mapping expiry to an `internal` error.
async fn with_timeout<T>(
    limit: Duration,
    fut: impl Future<Output = AppResult<T>>,
) -> Result<T, DispatchError> {
    match tokio::time::timeout(limit, fut).await {
        Ok(r) => Ok(r?),
        Err(_) => Err(DispatchError::new(error_code::INTERNAL, "timed out waiting for the plugin")),
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> Result<T, DispatchError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| DispatchError::new(error_code::INTERNAL, "internal error"))?
        .map_err(Into::into)
}

/// Lists every playlist the desktop can enqueue. Plugin (remote) playlist failures are
/// logged and skipped so local playlists still show up.
pub async fn list_playlists(ctrl: &PlaybackController) -> Result<Vec<PlaylistSummary>, DispatchError> {
    let mut items = Vec::new();
    let db = ctrl.database().clone();
    let (user, offline) = blocking(move || Ok((db.list_user_playlists()?, db.list_offline_playlists()?))).await?;
    for p in user {
        items.push(PlaylistSummary {
            id: p.id,
            source: PlaylistSource::User,
            name: p.title,
            track_count: Some(p.track_count),
        });
    }
    for p in offline {
        let pl = p.playlist;
        items.push(PlaylistSummary {
            id: composite_id(&pl.plugin_id, &pl.id),
            source: PlaylistSource::Offline,
            name: pl.title,
            track_count: Some(u32::try_from(p.tracks.len()).unwrap_or(u32::MAX)),
        });
    }
    match with_timeout(PLUGIN_TIMEOUT, ctrl.plugin_host().get_user_playlists(None)).await {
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
        Err(e) => tracing::warn!(error = %e.message, "remote: listing plugin playlists failed"),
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
            let db = ctrl.database().clone();
            let id = id.to_string();
            blocking(move || {
                // No single-playlist lookup exists; the user list is metadata only (cheap).
                if !db.list_user_playlists()?.iter().any(|p| p.id == id) {
                    return Ok(None);
                }
                db.get_user_playlist_tracks(&id).map(Some)
            })
            .await?
            .ok_or_else(not_found)
        }
        PlaylistSource::Offline => {
            let (plugin_id, playlist_id) = {
                let (p, l) = split_composite(id, &known_plugin_ids(ctrl))?;
                (p.to_string(), l.to_string())
            };
            let db = ctrl.database().clone();
            blocking(move || {
                Ok(db
                    .list_offline_playlists()?
                    .into_iter()
                    .find(|p| p.playlist.plugin_id == plugin_id && p.playlist.id == playlist_id)
                    .map(|p| p.tracks))
            })
            .await?
            .ok_or_else(not_found)
        }
        PlaylistSource::Plugin => {
            let (plugin_id, playlist_id) = split_composite(id, &known_plugin_ids(ctrl))?;
            let host = ctrl.plugin_host();
            let known = with_timeout(PLUGIN_TIMEOUT, host.get_user_playlists(Some(plugin_id)))
                .await
                .map(|l| l.iter().any(|p| p.id == playlist_id))
                .unwrap_or(false);
            if !known {
                return Err(not_found());
            }
            with_timeout(PLUGIN_TIMEOUT, host.get_playlist_tracks(plugin_id, playlist_id)).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_prefers_known_plugin_id_with_colon() {
        let known = vec!["a".to_string(), "a:b".to_string()];
        assert_eq!(split_composite("a:b:pl1", &known).unwrap(), ("a:b", "pl1"));
        assert_eq!(split_composite("a:pl1", &known).unwrap(), ("a", "pl1"));
        assert_eq!(split_composite("x:y:z", &known).unwrap(), ("x", "y:z"));
        assert!(split_composite("nocolon", &known).is_err());
    }

    #[tokio::test]
    async fn plugin_call_times_out() {
        let r: Result<(), _> = with_timeout(Duration::from_millis(20), async {
            tokio::time::sleep(Duration::from_secs(5)).await;
            Ok(())
        })
        .await;
        assert_eq!(r.unwrap_err().code, error_code::INTERNAL);
    }
}
