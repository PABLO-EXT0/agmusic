//! Transport-agnostic wire protocol (v1) for LAN remote control.
//!
//! Client messages: `{ "id": 1, "type": "seek", "position_ms": 1000 }`.
//! Server messages: `{ "type": "state", ... }`, `{ "type": "ack", "id": 1 }`, etc.
//!
//! Library additions (search, browse, enqueue, likes, lyrics, sleep timer, art) are additive
//! and keep protocol version 1: older clients simply never send the new commands, and newer
//! clients can check the `features` list in `hello`. Clients only ever send ids; the server
//! resolves them to tracks, and stream URLs are never exposed.
//!
//! Data replies: `{ "type": "data", "id": 1, "data": { "kind": "tracks", ... } }` follow an
//! implicit success (no separate `ack`). Album art is served over authenticated HTTP
//! (`GET /art`, see `server.rs`).

use agmusic_plugin_api::{Album, Artist, Lyrics, PlaybackState, Playlist, RepeatMode, Track};
use serde::{Deserialize, Serialize};

use crate::audio::SleepTimerState;
use crate::core::UserPlaylist;

pub const PROTOCOL_VERSION: u32 = 1;

/// Optional capabilities announced in `hello`.
pub const FEATURES: &[&str] = &[
    "art",
    "lyrics",
    "search",
    "browse",
    "enqueue",
    "like",
    "add_to_playlist",
    "sleep_timer",
    "volume_step",
    "save_queue_playlist",
    "target_track",
];

pub const MAX_QUERY_CHARS: usize = 200;
pub const MAX_ID_BYTES: usize = 256;
pub const MAX_PAGE_LIMIT: usize = 50;
pub const DEFAULT_PAGE_LIMIT: usize = 25;
pub const MAX_PAGE_OFFSET: usize = 10_000;
/// Most tracks a single enqueue command may add (whole playlists/albums are truncated at this).
pub const MAX_ENQUEUE_TRACKS: usize = 500;
pub const MAX_SLEEP_MINUTES: u32 = 720;
/// Longest playlist name accepted from a remote.
pub const MAX_PLAYLIST_NAME_CHARS: usize = 100;

fn default_limit() -> usize {
    DEFAULT_PAGE_LIMIT
}

/// Where enqueued tracks go.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QueuePosition {
    End,
    Next,
}

/// Which list `browse` returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowseKind {
    Playlists,
    /// Saved (offline) playlists.
    OfflinePlaylists,
    Albums,
    Artists,
}

/// A library item referenced by id. The server resolves it to tracks.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibrarySource {
    /// A single track previously seen by the desktop (search result, queue, library).
    Track { plugin_id: String, id: String },
    /// A local playlist (no `plugin_id`) or a catalog playlist (`plugin_id` set).
    Playlist {
        id: String,
        #[serde(default)]
        plugin_id: Option<String>,
    },
    /// A saved (offline) playlist.
    OfflinePlaylist { plugin_id: String, id: String },
    Album { plugin_id: String, id: String },
    /// Top tracks of an artist.
    Artist { plugin_id: String, id: String },
    Liked,
}

/// A track referenced by id (resolved from the desktop's cache).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct TrackRef {
    pub plugin_id: String,
    pub id: String,
}

/// A command sent by a paired client. `id` is echoed in the `ack` / `error` reply.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct ClientMessage {
    pub id: u64,
    #[serde(flatten)]
    pub command: ClientCommand,
}

/// Index-based queue edits carry the queue `revision` the client last saw. If it no longer
/// matches, the server rejects the edit with `stale_queue` and pushes a fresh `state`.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientCommand {
    Play,
    Pause,
    Toggle,
    Next,
    Prev,
    Seek { position_ms: u64 },
    SetVolume { volume: f32 },
    SetRepeat { mode: RepeatMode },
    ToggleShuffle,
    PlayIndex { index: usize, revision: u64 },
    Remove { index: usize, revision: u64 },
    Reorder { from: usize, to: usize, revision: u64 },
    ClearQueue,
    Ping,
    /// Adds `delta` (-1.0..=1.0) to the volume, clamped to 0.0..=1.0.
    VolumeStep { delta: f32 },
    /// Lyrics for the current track (reply: `data` / `lyrics`).
    GetLyrics,
    /// Track search (reply: `data` / `tracks`).
    Search {
        query: String,
        #[serde(default)]
        offset: usize,
        #[serde(default = "default_limit")]
        limit: usize,
    },
    /// Lists local playlists, saved albums or saved artists (reply: `data` / `playlists|albums|artists`).
    Browse {
        what: BrowseKind,
        #[serde(default)]
        offset: usize,
        #[serde(default = "default_limit")]
        limit: usize,
    },
    /// Tracks inside a playlist, album, artist or the liked list (reply: `data` / `tracks`).
    GetTracks {
        source: LibrarySource,
        #[serde(default)]
        offset: usize,
        #[serde(default = "default_limit")]
        limit: usize,
    },
    /// Adds the tracks behind `source` to the queue.
    Enqueue { source: LibrarySource, position: QueuePosition },
    /// Likes or unlikes the current track (idempotent).
    /// `track` (feature `target_track`) targets a track other than the current one.
    SetLike {
        liked: bool,
        #[serde(default)]
        track: Option<TrackRef>,
    },
    /// Appends the current track (or `track`, feature `target_track`) to a local playlist.
    AddToPlaylist {
        playlist_id: String,
        #[serde(default)]
        track: Option<TrackRef>,
    },
    /// Creates a local playlist named `name` from the current queue (feature `save_queue_playlist`).
    SaveQueueAsPlaylist { name: String },
    /// Starts the sleep timer: `minutes` (1..=720) or `end_of_track`, not both.
    SetSleepTimer {
        #[serde(default)]
        minutes: Option<u32>,
        #[serde(default)]
        end_of_track: bool,
    },
    CancelSleepTimer,
}

impl ClientCommand {
    /// True for commands that never change playback or library state.
    pub fn is_read_only(&self) -> bool {
        matches!(
            self,
            ClientCommand::Ping
                | ClientCommand::GetLyrics
                | ClientCommand::Search { .. }
                | ClientCommand::Browse { .. }
                | ClientCommand::GetTracks { .. }
        )
    }
}

/// Payload of a `data` reply. Paged lists carry `total` (before paging) and the `offset` used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DataPayload {
    Lyrics { track_id: String, lyrics: Option<Lyrics> },
    Tracks { items: Vec<Track>, total: usize, offset: usize },
    Playlists { items: Vec<UserPlaylist>, total: usize, offset: usize },
    OfflinePlaylists { items: Vec<Playlist>, total: usize, offset: usize },
    Albums { items: Vec<Album>, total: usize, offset: usize },
    Artists { items: Vec<Artist>, total: usize, offset: usize },
}

/// Snapshot pushed to clients. `playback.queue` and `playback.current_stream` are stripped
/// (the queue is in `queue`; stream URLs/headers are never sent to remotes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StatePayload {
    pub playback: PlaybackState,
    pub queue: Vec<Track>,
    pub current_index: Option<usize>,
    pub position_ms: u64,
    pub queue_revision: u64,
    /// Unix epoch milliseconds when the snapshot was taken (for client-side interpolation).
    pub ts: i64,
    /// Sleep timer mode and remaining seconds (camelCase keys, like `playback`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sleep_timer: Option<SleepTimerState>,
    /// Whether the current track is liked (absent when nothing is playing).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub liked: Option<bool>,
}

impl StatePayload {
    pub fn from_state(mut playback: PlaybackState, queue_revision: u64, ts: i64) -> Self {
        let queue = std::mem::take(&mut playback.queue);
        playback.current_stream = None;
        Self {
            current_index: playback.queue_index,
            position_ms: playback.position_ms,
            playback,
            queue,
            queue_revision,
            ts,
            sleep_timer: None,
            liked: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Hello {
        server_name: String,
        protocol_version: u32,
        /// Capabilities of this server (see [`FEATURES`]); absent from older servers.
        #[serde(default)]
        features: Vec<String>,
    },
    State(Box<StatePayload>),
    Ack {
        id: u64,
    },
    Error {
        id: Option<u64>,
        code: String,
        message: String,
    },
    Pong,
    /// Reply carrying data for request `id`.
    Data { id: u64, data: DataPayload },
}

pub mod error_code {
    pub const BAD_REQUEST: &str = "bad_request";
    pub const INVALID_ARGUMENT: &str = "invalid_argument";
    pub const OUT_OF_RANGE: &str = "out_of_range";
    pub const STALE_QUEUE: &str = "stale_queue";
    pub const NOT_FOUND: &str = "not_found";
    pub const INTERNAL: &str = "internal";
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_messages_deserialize() {
        let m: ClientMessage = serde_json::from_str(r#"{"id":7,"type":"seek","position_ms":1500}"#).unwrap();
        assert_eq!(m, ClientMessage { id: 7, command: ClientCommand::Seek { position_ms: 1500 } });
        let m: ClientMessage = serde_json::from_str(r#"{"id":1,"type":"toggle_shuffle"}"#).unwrap();
        assert_eq!(m.command, ClientCommand::ToggleShuffle);
        let m: ClientMessage =
            serde_json::from_str(r#"{"id":2,"type":"reorder","from":0,"to":3,"revision":9}"#).unwrap();
        assert_eq!(m.command, ClientCommand::Reorder { from: 0, to: 3, revision: 9 });
        let m: ClientMessage = serde_json::from_str(r#"{"id":3,"type":"set_repeat","mode":"all"}"#).unwrap();
        assert_eq!(m.command, ClientCommand::SetRepeat { mode: RepeatMode::All });
    }

    #[test]
    fn malformed_or_unknown_messages_are_rejected() {
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"enqueue"}"#).is_err());
        // Clients can never supply raw tracks or stream data, only ids.
        assert!(serde_json::from_str::<ClientMessage>(
            r#"{"id":1,"type":"enqueue","source":{"kind":"stream","url":"http://x"},"position":"end"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<ClientMessage>(
            r#"{"id":1,"type":"enqueue","source":{"kind":"liked"},"position":"sideways"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"search","limit":-1,"query":"a"}"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"play"}"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"remove","index":0}"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"seek","position_ms":-5}"#).is_err());
    }

    #[test]
    fn server_messages_serialize_with_type_tag() {
        let v = serde_json::to_value(ServerMessage::Hello {
            server_name: "pc".into(),
            protocol_version: PROTOCOL_VERSION,
            features: vec![],
        })
        .unwrap();
        assert_eq!(v["type"], "hello");
        assert_eq!(v["protocol_version"], 1);
        assert_eq!(serde_json::to_value(ServerMessage::Pong).unwrap()["type"], "pong");
        let v = serde_json::to_value(ServerMessage::Error {
            id: Some(4),
            code: error_code::STALE_QUEUE.into(),
            message: "x".into(),
        })
        .unwrap();
        assert_eq!(v["code"], "stale_queue");
        assert_eq!(v["id"], 4);
    }

    #[test]
    fn state_payload_strips_stream_and_moves_queue() {
        let mut st = PlaybackState::default();
        st.queue_index = Some(0);
        st.queue.push(Track {
            id: "a".into(),
            plugin_id: "p".into(),
            title: "t".into(),
            artists: vec![],
            album: None,
            album_id: None,
            duration_ms: 1,
            isrc: None,
            artwork_url: None,
            explicit: None,
        });
        let p = StatePayload::from_state(st, 3, 1000);
        assert!(p.playback.queue.is_empty());
        assert_eq!(p.queue.len(), 1);
        assert_eq!(p.current_index, Some(0));
        assert_eq!(p.queue_revision, 3);
        let v = serde_json::to_value(ServerMessage::State(Box::new(p))).unwrap();
        assert_eq!(v["type"], "state");
        assert_eq!(v["queue_revision"], 3);
    }

    #[test]
    fn new_commands_deserialize() {
        let p = |t: &str| serde_json::from_str::<ClientMessage>(t).unwrap().command;
        assert_eq!(p(r#"{"id":1,"type":"volume_step","delta":-0.1}"#), ClientCommand::VolumeStep { delta: -0.1 });
        assert_eq!(p(r#"{"id":1,"type":"get_lyrics"}"#), ClientCommand::GetLyrics);
        assert_eq!(
            p(r#"{"id":1,"type":"search","query":"x"}"#),
            ClientCommand::Search { query: "x".into(), offset: 0, limit: DEFAULT_PAGE_LIMIT }
        );
        assert_eq!(
            p(r#"{"id":1,"type":"browse","what":"albums","offset":5,"limit":10}"#),
            ClientCommand::Browse { what: BrowseKind::Albums, offset: 5, limit: 10 }
        );
        assert_eq!(
            p(r#"{"id":1,"type":"enqueue","source":{"kind":"playlist","id":"p"},"position":"next"}"#),
            ClientCommand::Enqueue {
                source: LibrarySource::Playlist { id: "p".into(), plugin_id: None },
                position: QueuePosition::Next
            }
        );
        assert_eq!(
            p(r#"{"id":1,"type":"get_tracks","source":{"kind":"liked"}}"#),
            ClientCommand::GetTracks { source: LibrarySource::Liked, offset: 0, limit: DEFAULT_PAGE_LIMIT }
        );
        assert_eq!(p(r#"{"id":1,"type":"set_like","liked":true}"#), ClientCommand::SetLike { liked: true, track: None });
        assert_eq!(
            p(r#"{"id":1,"type":"save_queue_as_playlist","name":"x"}"#),
            ClientCommand::SaveQueueAsPlaylist { name: "x".into() }
        );
        assert_eq!(
            p(r#"{"id":1,"type":"add_to_playlist","playlist_id":"p"}"#),
            ClientCommand::AddToPlaylist { playlist_id: "p".into(), track: None }
        );
        assert_eq!(
            p(r#"{"id":1,"type":"set_sleep_timer","minutes":15}"#),
            ClientCommand::SetSleepTimer { minutes: Some(15), end_of_track: false }
        );
        assert_eq!(p(r#"{"id":1,"type":"cancel_sleep_timer"}"#), ClientCommand::CancelSleepTimer);
    }

    #[test]
    fn data_reply_serializes() {
        let v = serde_json::to_value(ServerMessage::Data {
            id: 3,
            data: DataPayload::Tracks { items: vec![], total: 0, offset: 0 },
        })
        .unwrap();
        assert_eq!(v["type"], "data");
        assert_eq!(v["id"], 3);
        assert_eq!(v["data"]["kind"], "tracks");
    }
}
