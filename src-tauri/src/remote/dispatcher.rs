//! Maps validated remote commands onto [`PlaybackController`] calls.

use agmusic_plugin_api::PlaybackStatus;

use crate::audio::controller::STALE_QUEUE_ERR;
use crate::audio::PlaybackController;
use crate::error::AppError;

use super::protocol::{error_code, ClientCommand, EnqueueMode};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchError {
    pub code: &'static str,
    pub message: String,
}

impl DispatchError {
    pub(super) fn new(code: &'static str, message: impl Into<String>) -> Self {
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
pub async fn dispatch(ctrl: &PlaybackController, command: ClientCommand) -> Result<(), DispatchError> {
    match command {
        // Handled by the connection loop (needs a reply payload); no-ops here.
        ClientCommand::Ping | ClientCommand::ListPlaylists => {}
        ClientCommand::EnqueuePlaylist { source, playlist_id, mode } => {
            let tracks = super::playlists::playlist_tracks(ctrl, source, &playlist_id).await?;
            if tracks.is_empty() {
                return Err(DispatchError::new(error_code::INVALID_ARGUMENT, "playlist is empty"));
            }
            match mode {
                EnqueueMode::Queue => ctrl.enqueue_tracks(tracks).await?,
                EnqueueMode::Next => ctrl.play_next_tracks(tracks).await?,
            };
        }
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
}
