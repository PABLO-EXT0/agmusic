//! Scrobbler dispatch policy and per-play listen tracking.

use agmusic_plugin_api::{PlaybackState, PlaybackStatus, Track};

/// Standard scrobble rule: the track was played for at least half its length or 4 minutes,
/// and is longer than 30 seconds.
pub fn should_scrobble(duration_ms: u64, played_ms: u64) -> bool {
    duration_ms > 30_000 && played_ms >= (duration_ms / 2).min(240_000)
}

/// Largest forward position jump between two updates still counted as listening; larger jumps are seeks.
const MAX_LISTEN_STEP_MS: u64 = 5_000;
/// A play is considered to have ended "at the end" when the last position was this close to the duration.
const END_WINDOW_MS: u64 = 5_000;
/// A position this close to zero after wrapping counts as the start of a new play.
const START_WINDOW_MS: u64 = 5_000;

/// Side effect requested by [`ScrobbleTracker::update`]; the caller dispatches it asynchronously.
#[derive(Debug, Clone, PartialEq)]
pub enum ScrobbleAction {
    NowPlaying(Track),
    Scrobble { track: Track, played_at_unix: i64 },
}

#[derive(Debug)]
struct ActivePlay {
    track: Track,
    duration_ms: u64,
    started_at: Option<i64>,
    listened_ms: u64,
    last_pos_ms: u64,
    was_playing: bool,
    now_playing_sent: bool,
    scrobbled: bool,
}

impl ActivePlay {
    fn new(track: Track, duration_ms: u64, pos_ms: u64) -> Self {
        Self {
            track,
            duration_ms,
            started_at: None,
            listened_ms: 0,
            last_pos_ms: pos_ms,
            was_playing: false,
            now_playing_sent: false,
            scrobbled: false,
        }
    }
}

/// Pure state machine turning playback state snapshots into now-playing / scrobble actions.
#[derive(Debug, Default)]
pub struct ScrobbleTracker {
    current: Option<ActivePlay>,
}

impl ScrobbleTracker {
    pub fn update_from_state(&mut self, state: &PlaybackState, now_unix: i64) -> Vec<ScrobbleAction> {
        self.update(
            state.status,
            state.current_track.as_ref(),
            state.position_ms,
            state.duration_ms,
            now_unix,
        )
    }

    pub fn update(
        &mut self,
        status: PlaybackStatus,
        track: Option<&Track>,
        position_ms: u64,
        duration_ms: u64,
        now_unix: i64,
    ) -> Vec<ScrobbleAction> {
        let Some(track) = track.filter(|_| !matches!(status, PlaybackStatus::Idle | PlaybackStatus::Error)) else {
            self.current = None;
            return Vec::new();
        };
        let duration = if track.duration_ms > 0 { track.duration_ms } else { duration_ms };

        let same_track = self
            .current
            .as_ref()
            .is_some_and(|p| p.track.plugin_id == track.plugin_id && p.track.id == track.id);
        if !same_track {
            self.current = Some(ActivePlay::new(track.clone(), duration, position_ms));
        }
        let Some(play) = self.current.as_mut() else {
            return Vec::new();
        };
        if duration > 0 {
            play.duration_ms = duration;
        }

        if same_track {
            let wrapped = position_ms < play.last_pos_ms
                && position_ms <= START_WINDOW_MS
                && (play.scrobbled
                    || (play.duration_ms > 0
                        && play.last_pos_ms + END_WINDOW_MS >= play.duration_ms));
            if wrapped {
                // Replay (e.g. repeat-one) of the same track: a fresh play.
                *play = ActivePlay::new(track.clone(), play.duration_ms, position_ms);
            } else if status == PlaybackStatus::Playing && play.was_playing {
                let delta = position_ms.saturating_sub(play.last_pos_ms);
                if delta <= MAX_LISTEN_STEP_MS {
                    play.listened_ms += delta;
                }
            }
        }
        play.last_pos_ms = position_ms;
        play.was_playing = status == PlaybackStatus::Playing;

        let mut actions = Vec::new();
        if status == PlaybackStatus::Playing {
            let started_at = *play.started_at.get_or_insert(now_unix);
            if !play.now_playing_sent {
                play.now_playing_sent = true;
                actions.push(ScrobbleAction::NowPlaying(play.track.clone()));
            }
            if !play.scrobbled && should_scrobble(play.duration_ms, play.listened_ms) {
                play.scrobbled = true;
                actions.push(ScrobbleAction::Scrobble {
                    track: play.track.clone(),
                    played_at_unix: started_at,
                });
            }
        }
        actions
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(id: &str, dur: u64) -> Track {
        Track {
            id: id.into(),
            plugin_id: "p".into(),
            title: "t".into(),
            artists: vec![],
            album: None,
            album_id: None,
            duration_ms: dur,
            isrc: None,
            artwork_url: None,
            explicit: None,
        }
    }

    /// Feeds 1s ticks of playback from `from` to `to` ms; returns all actions.
    fn play(t: &mut ScrobbleTracker, tr: &Track, from: u64, to: u64, now: i64) -> Vec<ScrobbleAction> {
        let mut out = Vec::new();
        let mut pos = from;
        while pos <= to {
            out.extend(t.update(PlaybackStatus::Playing, Some(tr), pos, tr.duration_ms, now));
            pos += 1000;
        }
        out
    }

    fn count_scrobbles(a: &[ScrobbleAction]) -> usize {
        a.iter().filter(|x| matches!(x, ScrobbleAction::Scrobble { .. })).count()
    }
    fn count_np(a: &[ScrobbleAction]) -> usize {
        a.iter().filter(|x| matches!(x, ScrobbleAction::NowPlaying(_))).count()
    }

    #[test]
    fn now_playing_once_and_scrobble_at_threshold() {
        let mut t = ScrobbleTracker::default();
        let tr = track("a", 200_000);
        let first = play(&mut t, &tr, 0, 98_000, 1000);
        assert_eq!(count_np(&first), 1);
        assert_eq!(count_scrobbles(&first), 0);
        let second = play(&mut t, &tr, 99_000, 150_000, 1010);
        assert_eq!(count_np(&second), 0);
        assert_eq!(
            second,
            vec![ScrobbleAction::Scrobble { track: tr.clone(), played_at_unix: 1000 }]
        );
    }

    #[test]
    fn loading_does_not_start_play() {
        let mut t = ScrobbleTracker::default();
        let tr = track("a", 200_000);
        assert!(t.update(PlaybackStatus::Loading, Some(&tr), 0, 200_000, 5).is_empty());
        let a = t.update(PlaybackStatus::Playing, Some(&tr), 0, 200_000, 7);
        assert_eq!(a, vec![ScrobbleAction::NowPlaying(tr)]);
    }

    #[test]
    fn pause_does_not_count() {
        let mut t = ScrobbleTracker::default();
        let tr = track("a", 100_000);
        play(&mut t, &tr, 0, 40_000, 1);
        for _ in 0..600 {
            assert!(t.update(PlaybackStatus::Paused, Some(&tr), 40_000, 100_000, 2).is_empty());
        }
        // 40s listened; 10 more seconds reaches 50%.
        let a = play(&mut t, &tr, 40_000, 49_000, 3);
        assert_eq!(count_scrobbles(&a), 0);
        let a = play(&mut t, &tr, 50_000, 50_000, 3);
        assert_eq!(count_scrobbles(&a), 1);
    }

    #[test]
    fn seek_does_not_count() {
        let mut t = ScrobbleTracker::default();
        let tr = track("a", 200_000);
        play(&mut t, &tr, 0, 10_000, 1);
        // Seek forward to 150s: no credit, no scrobble.
        let a = play(&mut t, &tr, 150_000, 160_000, 2);
        assert_eq!(count_scrobbles(&a), 0);
        // Seek back mid-track is not a new play and does not add credit.
        let a = play(&mut t, &tr, 30_000, 40_000, 3);
        assert_eq!(count_scrobbles(&a), 0);
        assert_eq!(count_np(&a), 0);
    }

    #[test]
    fn short_tracks_never_scrobble() {
        let mut t = ScrobbleTracker::default();
        let tr = track("s", 25_000);
        let a = play(&mut t, &tr, 0, 25_000, 1);
        assert_eq!(count_np(&a), 1);
        assert_eq!(count_scrobbles(&a), 0);
    }

    #[test]
    fn repeat_one_is_a_new_play() {
        let mut t = ScrobbleTracker::default();
        let tr = track("a", 60_000);
        let a = play(&mut t, &tr, 0, 59_000, 100);
        assert_eq!((count_np(&a), count_scrobbles(&a)), (1, 1));
        let b = play(&mut t, &tr, 0, 59_000, 200);
        assert_eq!((count_np(&b), count_scrobbles(&b)), (1, 1));
        assert!(b.contains(&ScrobbleAction::Scrobble { track: tr, played_at_unix: 200 }));
    }

    #[test]
    fn new_track_and_stop_reset() {
        let mut t = ScrobbleTracker::default();
        let a = track("a", 60_000);
        let b = track("b", 60_000);
        play(&mut t, &a, 0, 10_000, 1);
        let r = play(&mut t, &b, 0, 0, 2);
        assert_eq!(count_np(&r), 1);
        t.update(PlaybackStatus::Idle, None, 0, 0, 3);
        let r = play(&mut t, &b, 0, 0, 4);
        assert_eq!(count_np(&r), 1);
    }

    #[test]
    fn scrobble_rule() {
        assert!(!should_scrobble(20_000, 20_000));
        assert!(!should_scrobble(200_000, 99_000));
        assert!(should_scrobble(200_000, 100_000));
        assert!(!should_scrobble(900_000, 200_000));
        assert!(should_scrobble(900_000, 240_000));
    }
}
