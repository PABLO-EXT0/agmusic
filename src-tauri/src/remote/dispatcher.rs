//! Maps validated remote commands onto [`PlaybackController`] calls.

use agmusic_plugin_api::PlaybackStatus;

use crate::audio::SleepTimerMode;

use crate::audio::controller::STALE_QUEUE_ERR;
use crate::audio::PlaybackController;
use crate::error::AppError;

use super::library;
use super::protocol::{error_code, ClientCommand, DataPayload, MAX_SLEEP_MINUTES};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchError {
    pub code: &'static str,
    pub message: String,
}

impl DispatchError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn stale() -> Self {
        Self::new(
            error_code::STALE_QUEUE,
            "queue changed since your last update; refreshed state sent",
        )
    }
}

impl From<AppError> for DispatchError {
    fn from(err: AppError) -> Self {
        match err {
            AppError::InvalidInput(m) if m == STALE_QUEUE_ERR => Self::stale(),
            AppError::InvalidInput(m) => Self::new(error_code::OUT_OF_RANGE, m),
            other => {
                // Detail stays on the desktop; the phone only gets a generic message.
                tracing::warn!(error = %other, "remote command failed");
                Self::new(error_code::INTERNAL, "internal error")
            }
        }
    }
}

fn check_revision(ctrl: &PlaybackController, revision: u64) -> Result<(), DispatchError> {
    if ctrl.queue_revision() == revision {
        Ok(())
    } else {
        Err(DispatchError::stale())
    }
}

fn check_index(len: usize, index: usize) -> Result<(), DispatchError> {
    if index < len {
        Ok(())
    } else {
        Err(DispatchError::new(
            error_code::OUT_OF_RANGE,
            format!("index {index} out of range (queue length {len})"),
        ))
    }
}

/// Executes `command`. `Ping` is handled by the connection loop and is a no-op here.
/// Commands that return data (lyrics, search, browse) yield `Some(payload)` instead of a plain ack.
pub async fn dispatch(
    ctrl: &PlaybackController,
    command: ClientCommand,
) -> Result<Option<DataPayload>, DispatchError> {
    match command {
        ClientCommand::GetLyrics => return library::lyrics(ctrl).await.map(Some),
        ClientCommand::Search { query, offset, limit } => {
            return library::search(ctrl, &query, offset, limit).await.map(Some)
        }
        ClientCommand::Browse { what, offset, limit } => {
            return library::browse(ctrl, what, offset, limit).map(Some)
        }
        ClientCommand::GetTracks { source, offset, limit } => {
            return library::get_tracks(ctrl, &source, offset, limit).await.map(Some)
        }
        other => dispatch_simple(ctrl, other).await?,
    }
    Ok(None)
}

async fn dispatch_simple(ctrl: &PlaybackController, command: ClientCommand) -> Result<(), DispatchError> {
    match command {
        ClientCommand::GetLyrics
        | ClientCommand::Search { .. }
        | ClientCommand::Browse { .. }
        | ClientCommand::GetTracks { .. } => {}
        ClientCommand::VolumeStep { delta } => {
            if !delta.is_finite() || !(-1.0..=1.0).contains(&delta) {
                return Err(DispatchError::new(
                    error_code::INVALID_ARGUMENT,
                    "delta must be between -1.0 and 1.0",
                ));
            }
            let volume = (ctrl.get_state()?.volume + delta).clamp(0.0, 1.0);
            ctrl.set_volume(volume).await?;
        }
        ClientCommand::Enqueue { source, position } => {
            library::enqueue(ctrl, &source, position).await?;
        }
        ClientCommand::SetLike { liked, track } => library::set_like(ctrl, liked, track.as_ref())?,
        ClientCommand::AddToPlaylist { playlist_id, track } => {
            library::add_to_playlist(ctrl, &playlist_id, track.as_ref())?
        }
        ClientCommand::SaveQueueAsPlaylist { name } => library::save_queue_as_playlist(ctrl, &name)?,
        ClientCommand::SetSleepTimer { minutes, end_of_track } => {
            let mode = match (minutes, end_of_track) {
                (Some(m), false) if (1..=MAX_SLEEP_MINUTES).contains(&m) => SleepTimerMode::Minutes(m),
                (None, true) => SleepTimerMode::EndOfTrack,
                _ => {
                    return Err(DispatchError::new(
                        error_code::INVALID_ARGUMENT,
                        format!("set either minutes (1-{MAX_SLEEP_MINUTES}) or end_of_track"),
                    ))
                }
            };
            ctrl.set_sleep_timer(mode)?;
        }
        ClientCommand::CancelSleepTimer => {
            ctrl.set_sleep_timer(SleepTimerMode::Off)?;
        }
        ClientCommand::Ping => {}
        ClientCommand::Play => {
            let st = ctrl.get_state()?;
            if st.status != PlaybackStatus::Playing && st.status != PlaybackStatus::Loading {
                ctrl.toggle_play_pause().await?;
            }
        }
        ClientCommand::Pause => {
            if ctrl.get_state()?.status == PlaybackStatus::Playing {
                ctrl.toggle_play_pause().await?;
            }
        }
        ClientCommand::Toggle => {
            ctrl.toggle_play_pause().await?;
        }
        ClientCommand::Next => {
            ctrl.next_track().await?;
        }
        ClientCommand::Prev => {
            ctrl.prev_track().await?;
        }
        ClientCommand::Seek { position_ms } => {
            let st = ctrl.get_state()?;
            if st.current_track.is_none() {
                return Err(DispatchError::new(error_code::INVALID_ARGUMENT, "nothing is playing"));
            }
            let pos = if st.duration_ms > 0 {
                position_ms.min(st.duration_ms)
            } else {
                position_ms
            };
            ctrl.seek_to(pos).await?;
        }
        ClientCommand::SetVolume { volume } => {
            if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
                return Err(DispatchError::new(
                    error_code::INVALID_ARGUMENT,
                    "volume must be between 0.0 and 1.0",
                ));
            }
            ctrl.set_volume(volume).await?;
        }
        ClientCommand::SetRepeat { mode } => {
            ctrl.set_repeat_mode(mode)?;
        }
        ClientCommand::ToggleShuffle => {
            ctrl.toggle_shuffle()?;
        }
        ClientCommand::PlayIndex { index, revision } => {
            check_revision(ctrl, revision)?;
            check_index(ctrl.get_state()?.queue.len(), index)?;
            ctrl.play_at_index_checked(index, None, Some(revision)).await?;
        }
        ClientCommand::Remove { index, revision } => {
            check_revision(ctrl, revision)?;
            check_index(ctrl.get_state()?.queue.len(), index)?;
            ctrl.remove_from_queue_checked(index, Some(revision))?;
        }
        ClientCommand::Reorder { from, to, revision } => {
            check_revision(ctrl, revision)?;
            let len = ctrl.get_state()?.queue.len();
            check_index(len, from)?;
            check_index(len, to)?;
            ctrl.reorder_queue_checked(from, to, Some(revision))?;
        }
        ClientCommand::ClearQueue => {
            ctrl.clear_queue().await?;
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::Arc;

    use agmusic_plugin_api::{Plugin, SearchType, Track};
    use agmusic_plugin_mock::MockPlugin;

    use crate::audio::{PlaybackController, SimulatedAudioBackend};
    use crate::core::Database;
    use crate::plugins::PluginHost;

    /// Controller backed by the simulated audio backend and the mock plugin, with a 3-track queue.
    pub async fn controller_with_queue() -> (Arc<PlaybackController>, Arc<Database>, Vec<Track>) {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        let plugin = Arc::new(MockPlugin::new().unwrap());
        let catalog = plugin.as_catalog().expect("mock has catalog");
        let found = catalog.search("", SearchType::Track).await.unwrap();
        let mut tracks = found.tracks;
        assert!(tracks.len() >= 3, "mock plugin should seed at least 3 tracks");
        tracks.truncate(3);
        host.register(plugin).unwrap();
        let ctrl = Arc::new(PlaybackController::new(
            host,
            Arc::new(SimulatedAudioBackend::default()),
            Arc::clone(&db),
        ));
        for t in &tracks {
            ctrl.enqueue_track(t.clone()).unwrap();
        }
        (ctrl, db, tracks)
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::controller_with_queue;
    use super::*;

    #[tokio::test]
    async fn volume_is_validated() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        for bad in [-0.1_f32, 1.1, f32::NAN, f32::INFINITY] {
            let e = dispatch(&ctrl, ClientCommand::SetVolume { volume: bad }).await.unwrap_err();
            assert_eq!(e.code, error_code::INVALID_ARGUMENT);
        }
        dispatch(&ctrl, ClientCommand::SetVolume { volume: 0.5 }).await.unwrap();
        assert!((ctrl.get_state().unwrap().volume - 0.5).abs() < 1e-6);
    }

    #[tokio::test]
    async fn queue_index_bounds_are_checked() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        let rev = ctrl.queue_revision();
        let e = dispatch(&ctrl, ClientCommand::Remove { index: 3, revision: rev }).await.unwrap_err();
        assert_eq!(e.code, error_code::OUT_OF_RANGE);
        let e = dispatch(&ctrl, ClientCommand::Reorder { from: 0, to: 9, revision: rev }).await.unwrap_err();
        assert_eq!(e.code, error_code::OUT_OF_RANGE);
        let e = dispatch(&ctrl, ClientCommand::PlayIndex { index: 99, revision: rev }).await.unwrap_err();
        assert_eq!(e.code, error_code::OUT_OF_RANGE);
        assert_eq!(ctrl.get_state().unwrap().queue.len(), 3);
    }

    #[tokio::test]
    async fn stale_revision_is_rejected_and_fresh_revision_applies() {
        let (ctrl, _db, tracks) = controller_with_queue().await;
        let rev = ctrl.queue_revision();
        // Desktop reorders the queue behind the phone's back.
        ctrl.reorder_queue(0, 2).unwrap();
        assert_ne!(ctrl.queue_revision(), rev);
        let e = dispatch(&ctrl, ClientCommand::Remove { index: 0, revision: rev }).await.unwrap_err();
        assert_eq!(e.code, error_code::STALE_QUEUE);
        assert_eq!(ctrl.get_state().unwrap().queue.len(), 3);

        let rev = ctrl.queue_revision();
        dispatch(&ctrl, ClientCommand::Remove { index: 0, revision: rev }).await.unwrap();
        let q = ctrl.get_state().unwrap().queue;
        assert_eq!(q.len(), 2);
        assert!(q.iter().all(|t| t.id != tracks[1].id));
        assert_ne!(ctrl.queue_revision(), rev);
    }

    #[tokio::test]
    async fn checked_mutations_reject_stale_revision_atomically() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        let rev = ctrl.queue_revision();
        ctrl.reorder_queue(0, 2).unwrap();
        for r in [
            ctrl.remove_from_queue_checked(0, Some(rev)).map(|_| ()),
            ctrl.reorder_queue_checked(0, 1, Some(rev)).map(|_| ()),
            ctrl.play_at_index_checked(0, None, Some(rev)).await.map(|_| ()),
        ] {
            assert!(matches!(r, Err(AppError::InvalidInput(m)) if m == STALE_QUEUE_ERR));
        }
        assert_eq!(ctrl.get_state().unwrap().queue.len(), 3);
        assert!(ctrl.remove_from_queue_checked(0, Some(ctrl.queue_revision())).is_ok());
    }

    #[test]
    fn internal_errors_are_generic() {
        let e: DispatchError = AppError::Audio("secret path /home/x".into()).into();
        assert_eq!(e.code, error_code::INTERNAL);
        assert_eq!(e.message, "internal error");
    }

    #[tokio::test]
    async fn revision_is_stable_without_changes() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        let a = ctrl.queue_revision();
        assert_eq!(a, ctrl.queue_revision());
        ctrl.toggle_shuffle().unwrap();
        assert_eq!(a, ctrl.queue_revision(), "non-queue changes keep the revision");
    }

    #[tokio::test]
    async fn seek_requires_track_and_clamps() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        let e = dispatch(&ctrl, ClientCommand::Seek { position_ms: 10 }).await.unwrap_err();
        assert_eq!(e.code, error_code::INVALID_ARGUMENT);
        let rev = ctrl.queue_revision();
        dispatch(&ctrl, ClientCommand::PlayIndex { index: 1, revision: rev }).await.unwrap();
        dispatch(&ctrl, ClientCommand::Seek { position_ms: u64::MAX }).await.unwrap();
        let st = ctrl.get_state().unwrap();
        assert!(st.position_ms <= st.duration_ms);
    }

    // ---- library / extended commands ----

    use crate::remote::protocol::{BrowseKind, DataPayload, LibrarySource, QueuePosition, TrackRef};

    async fn start_playing(ctrl: &PlaybackController) {
        let rev = ctrl.queue_revision();
        dispatch(ctrl, ClientCommand::PlayIndex { index: 0, revision: rev }).await.unwrap();
    }

    fn code_of<T: std::fmt::Debug>(r: Result<T, DispatchError>) -> &'static str {
        r.unwrap_err().code
    }

    #[tokio::test]
    async fn volume_step_clamps_and_validates() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        dispatch(&ctrl, ClientCommand::SetVolume { volume: 0.5 }).await.unwrap();
        dispatch(&ctrl, ClientCommand::VolumeStep { delta: 0.25 }).await.unwrap();
        assert!((ctrl.get_state().unwrap().volume - 0.75).abs() < 1e-6);
        dispatch(&ctrl, ClientCommand::VolumeStep { delta: 1.0 }).await.unwrap();
        assert!((ctrl.get_state().unwrap().volume - 1.0).abs() < 1e-6);
        dispatch(&ctrl, ClientCommand::VolumeStep { delta: -1.0 }).await.unwrap();
        assert!(ctrl.get_state().unwrap().volume.abs() < 1e-6);
        for bad in [1.5_f32, -1.5, f32::NAN, f32::INFINITY] {
            assert_eq!(code_of(dispatch(&ctrl, ClientCommand::VolumeStep { delta: bad }).await), error_code::INVALID_ARGUMENT);
        }
    }

    #[tokio::test]
    async fn sleep_timer_set_and_cancel_with_validation() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        dispatch(&ctrl, ClientCommand::SetSleepTimer { minutes: Some(10), end_of_track: false }).await.unwrap();
        let st = ctrl.get_sleep_timer();
        assert_eq!(st.mode, SleepTimerMode::Minutes(10));
        assert!(st.remaining_seconds.unwrap() > 590);
        dispatch(&ctrl, ClientCommand::SetSleepTimer { minutes: None, end_of_track: true }).await.unwrap();
        assert_eq!(ctrl.get_sleep_timer().mode, SleepTimerMode::EndOfTrack);
        dispatch(&ctrl, ClientCommand::CancelSleepTimer).await.unwrap();
        assert_eq!(ctrl.get_sleep_timer().mode, SleepTimerMode::Off);
        for (m, e) in [(Some(0), false), (Some(721), false), (None, false), (Some(5), true)] {
            let r = dispatch(&ctrl, ClientCommand::SetSleepTimer { minutes: m, end_of_track: e }).await;
            assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
        }
        assert_eq!(ctrl.get_sleep_timer().mode, SleepTimerMode::Off);
    }

    #[tokio::test]
    async fn search_validates_and_pages() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        for q in ["", "   ", &"x".repeat(201)] {
            let r = dispatch(&ctrl, ClientCommand::Search { query: q.into(), offset: 0, limit: 10 }).await;
            assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
        }
        for (o, l) in [(0, 0), (0, 51), (10_001, 5)] {
            let r = dispatch(&ctrl, ClientCommand::Search { query: "a".into(), offset: o, limit: l }).await;
            assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
        }
        // The mock catalog matches on artist/title substrings; search for a known title word.
        let all = ctrl.plugin_host().search("e", agmusic_plugin_api::SearchType::Track, None).await.unwrap().tracks;
        assert!(all.len() >= 3);
        let Some(DataPayload::Tracks { items, total, offset }) =
            dispatch(&ctrl, ClientCommand::Search { query: "e".into(), offset: 1, limit: 2 }).await.unwrap()
        else {
            panic!("expected tracks")
        };
        assert_eq!(total, all.len());
        assert_eq!(offset, 1);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, all[1].id);
    }

    #[tokio::test]
    async fn enqueue_track_end_and_next_by_id() {
        let (ctrl, _db, tracks) = controller_with_queue().await;
        start_playing(&ctrl).await;
        let found = ctrl.plugin_host().search("e", agmusic_plugin_api::SearchType::Track, None).await.unwrap().tracks;
        let extra = found.iter().find(|t| !tracks.iter().any(|q| q.id == t.id)).unwrap().clone();
        let src = LibrarySource::Track { plugin_id: extra.plugin_id.clone(), id: extra.id.clone() };
        dispatch(&ctrl, ClientCommand::Enqueue { source: src.clone(), position: QueuePosition::End }).await.unwrap();
        let q = ctrl.get_state().unwrap().queue;
        assert_eq!(q.len(), 4);
        assert_eq!(q[3].id, extra.id);
        dispatch(&ctrl, ClientCommand::Enqueue { source: src, position: QueuePosition::Next }).await.unwrap();
        let q = ctrl.get_state().unwrap().queue;
        assert_eq!(q.len(), 5);
        assert_eq!(q[1].id, extra.id, "play-next goes right after the current track");
    }

    #[tokio::test]
    async fn enqueue_rejects_unknown_and_invalid_ids() {
        let (ctrl, _db, _t) = controller_with_queue().await;
        let bad = [
            LibrarySource::Track { plugin_id: "nope".into(), id: "nope".into() },
            LibrarySource::Playlist { id: "missing".into(), plugin_id: None },
            LibrarySource::Playlist { id: "missing".into(), plugin_id: Some("nope".into()) },
        ];
        for source in bad {
            let r = dispatch(&ctrl, ClientCommand::Enqueue { source, position: QueuePosition::End }).await;
            assert_eq!(code_of(r), error_code::NOT_FOUND);
        }
        for source in [
            LibrarySource::Track { plugin_id: String::new(), id: "x".into() },
            LibrarySource::Album { plugin_id: "p".into(), id: "x".repeat(300) },
            LibrarySource::Playlist { id: "a\nb".into(), plugin_id: None },
        ] {
            let r = dispatch(&ctrl, ClientCommand::Enqueue { source, position: QueuePosition::End }).await;
            assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
        }
        let r = dispatch(&ctrl, ClientCommand::Enqueue { source: LibrarySource::Liked, position: QueuePosition::End }).await;
        assert_eq!(code_of(r), error_code::NOT_FOUND, "empty liked list adds nothing");
        assert_eq!(ctrl.get_state().unwrap().queue.len(), 3);
    }

    #[tokio::test]
    async fn enqueue_local_playlist_and_catalog_album_and_playlist() {
        let (ctrl, db, tracks) = controller_with_queue().await;
        start_playing(&ctrl).await;
        let pl = db.create_user_playlist("Mix", None).unwrap();
        db.add_track_to_user_playlist(&pl.id, &tracks[0]).unwrap();
        db.add_track_to_user_playlist(&pl.id, &tracks[1]).unwrap();
        let src = LibrarySource::Playlist { id: pl.id.clone(), plugin_id: None };
        dispatch(&ctrl, ClientCommand::Enqueue { source: src.clone(), position: QueuePosition::Next }).await.unwrap();
        let q = ctrl.get_state().unwrap().queue;
        assert_eq!(q.len(), 5);
        assert_eq!((q[1].id.as_str(), q[2].id.as_str()), (tracks[0].id.as_str(), tracks[1].id.as_str()));

        let pid = tracks[0].plugin_id.clone();
        let Some(DataPayload::Tracks { total, .. }) = dispatch(
            &ctrl,
            ClientCommand::GetTracks {
                source: LibrarySource::Playlist { id: "mock-playlist-1".into(), plugin_id: Some(pid.clone()) },
                offset: 0,
                limit: 2,
            },
        )
        .await
        .unwrap() else {
            panic!("tracks")
        };
        assert_eq!(total, 5);
        dispatch(
            &ctrl,
            ClientCommand::Enqueue {
                source: LibrarySource::Playlist { id: "mock-playlist-1".into(), plugin_id: Some(pid.clone()) },
                position: QueuePosition::End,
            },
        )
        .await
        .unwrap();
        assert_eq!(ctrl.get_state().unwrap().queue.len(), 10);
        // The mock catalog has no album pages; unsupported sources map to not_found.
        let r = dispatch(
            &ctrl,
            ClientCommand::Enqueue {
                source: LibrarySource::Album { plugin_id: pid, id: "mock-album-1".into() },
                position: QueuePosition::End,
            },
        )
        .await;
        assert_eq!(code_of(r), error_code::NOT_FOUND);
        assert_eq!(ctrl.get_state().unwrap().queue.len(), 10);
    }

    #[tokio::test]
    async fn browse_lists_with_paging() {
        let (ctrl, db, tracks) = controller_with_queue().await;
        for n in ["A", "B", "C"] {
            db.create_user_playlist(n, None).unwrap();
        }
        let Some(DataPayload::Playlists { items, total, offset }) = dispatch(
            &ctrl,
            ClientCommand::Browse { what: BrowseKind::Playlists, offset: 1, limit: 1 },
        )
        .await
        .unwrap() else {
            panic!("playlists")
        };
        assert_eq!((items.len(), total, offset), (1, 3, 1));
        let album = agmusic_plugin_api::Album {
            id: "al".into(),
            plugin_id: tracks[0].plugin_id.clone(),
            title: "Al".into(),
            artists: vec![],
            artwork_url: None,
            release_year: None,
            track_count: None,
        };
        db.toggle_save_album(&album).unwrap();
        let Some(DataPayload::Albums { items, total, .. }) =
            dispatch(&ctrl, ClientCommand::Browse { what: BrowseKind::Albums, offset: 0, limit: 10 }).await.unwrap()
        else {
            panic!("albums")
        };
        assert_eq!((items.len(), total), (1, 1));
        let Some(DataPayload::Artists { total, .. }) =
            dispatch(&ctrl, ClientCommand::Browse { what: BrowseKind::Artists, offset: 0, limit: 10 }).await.unwrap()
        else {
            panic!("artists")
        };
        assert_eq!(total, 0);
        let r = dispatch(&ctrl, ClientCommand::Browse { what: BrowseKind::Albums, offset: 0, limit: 0 }).await;
        assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
    }

    #[tokio::test]
    async fn like_unlike_current_track_is_idempotent() {
        let (ctrl, db, tracks) = controller_with_queue().await;
        let r = dispatch(&ctrl, ClientCommand::SetLike { liked: true, track: None }).await;
        assert_eq!(code_of(r), error_code::INVALID_ARGUMENT, "nothing playing");
        start_playing(&ctrl).await;
        let cur = ctrl.get_state().unwrap().current_track.unwrap();
        assert_eq!(cur.id, tracks[0].id);
        for _ in 0..2 {
            dispatch(&ctrl, ClientCommand::SetLike { liked: true, track: None }).await.unwrap();
            assert!(db.is_track_liked(&cur.plugin_id, &cur.id).unwrap());
        }
        for _ in 0..2 {
            dispatch(&ctrl, ClientCommand::SetLike { liked: false, track: None }).await.unwrap();
            assert!(!db.is_track_liked(&cur.plugin_id, &cur.id).unwrap());
        }
    }

    #[tokio::test]
    async fn add_current_track_to_playlist() {
        let (ctrl, db, _t) = controller_with_queue().await;
        let pl = db.create_user_playlist("Fav", None).unwrap();
        let r = dispatch(&ctrl, ClientCommand::AddToPlaylist { playlist_id: pl.id.clone(), track: None }).await;
        assert_eq!(code_of(r), error_code::INVALID_ARGUMENT, "nothing playing");
        start_playing(&ctrl).await;
        let r = dispatch(&ctrl, ClientCommand::AddToPlaylist { playlist_id: "missing".into(), track: None }).await;
        assert_eq!(code_of(r), error_code::NOT_FOUND);
        let r = dispatch(&ctrl, ClientCommand::AddToPlaylist { playlist_id: String::new(), track: None }).await;
        assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
        dispatch(&ctrl, ClientCommand::AddToPlaylist { playlist_id: pl.id.clone(), track: None }).await.unwrap();
        dispatch(&ctrl, ClientCommand::AddToPlaylist { playlist_id: pl.id.clone(), track: None }).await.unwrap();
        assert_eq!(db.get_user_playlist_tracks(&pl.id).unwrap().len(), 1, "no duplicates");
    }

    #[tokio::test]
    async fn save_queue_creates_playlist_and_targeted_like() {
        let (ctrl, db, tracks) = controller_with_queue().await;
        let r = dispatch(&ctrl, ClientCommand::SaveQueueAsPlaylist { name: "  ".into() }).await;
        assert_eq!(code_of(r), error_code::INVALID_ARGUMENT);
        dispatch(&ctrl, ClientCommand::SaveQueueAsPlaylist { name: "Road trip".into() }).await.unwrap();
        let pls = db.list_user_playlists().unwrap();
        let pl = pls.iter().find(|p| p.title == "Road trip").expect("playlist created");
        assert_eq!(db.get_user_playlist_tracks(&pl.id).unwrap().len(), tracks.len());
        // Targeted like works without anything playing; unknown track is not_found.
        let t = &tracks[1];
        let target = Some(TrackRef { plugin_id: t.plugin_id.clone(), id: t.id.clone() });
        dispatch(&ctrl, ClientCommand::SetLike { liked: true, track: target }).await.unwrap();
        assert!(db.is_track_liked(&t.plugin_id, &t.id).unwrap());
        let missing = Some(TrackRef { plugin_id: "p".into(), id: "nope".into() });
        let r = dispatch(&ctrl, ClientCommand::SetLike { liked: true, track: missing }).await;
        assert_eq!(code_of(r), error_code::NOT_FOUND);
    }

    #[tokio::test]
    async fn lyrics_for_current_track() {
        let (ctrl, _db, tracks) = controller_with_queue().await;
        let r = dispatch(&ctrl, ClientCommand::GetLyrics).await;
        assert_eq!(code_of(r), error_code::INVALID_ARGUMENT, "nothing playing");
        start_playing(&ctrl).await;
        let Some(DataPayload::Lyrics { track_id, lyrics }) =
            dispatch(&ctrl, ClientCommand::GetLyrics).await.unwrap()
        else {
            panic!("lyrics")
        };
        assert_eq!(track_id, tracks[0].id);
        // The mock plugin provides synced lyrics when the lyrics capability is enabled.
        if let Some(l) = lyrics {
            assert!(!l.lines.is_empty() || l.plain_text.is_some());
        }
    }
}
