//! Transport-agnostic wire protocol (v1) for LAN remote control.
//!
//! Client messages: `{ "id": 1, "type": "seek", "position_ms": 1000 }`.
//! Server messages: `{ "type": "state", ... }`, `{ "type": "ack", "id": 1 }`, etc.
//!
//! The phone cannot supply tracks. It can only act on what is already queued, or ask the
//! desktop to enqueue one of its own playlists (`list_playlists` / `enqueue_playlist`, ids only).

use agmusic_plugin_api::{PlaybackState, RepeatMode, Track};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 1;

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
    /// Request the desktop's playlists; answered with a `playlists` message.
    ListPlaylists,
    /// Append (`queue`) or insert after the current track (`next`) all tracks of a playlist.
    EnqueuePlaylist {
        source: PlaylistSource,
        playlist_id: String,
        mode: EnqueueMode,
    },
    Ping,
}

/// Where a playlist lives. For `offline` and `plugin`, ids are `"<plugin_id>:<playlist_id>"`;
/// for `user` the id is the local playlist id. (Request field is `playlist_id` because `id` is the request id.)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlaylistSource {
    User,
    Offline,
    Plugin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EnqueueMode {
    Queue,
    Next,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaylistSummary {
    pub id: String,
    pub source: PlaylistSource,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_count: Option<u32>,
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
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Hello {
        server_name: String,
        protocol_version: u32,
    },
    State(Box<StatePayload>),
    Ack {
        id: u64,
    },
    Playlists {
        id: u64,
        items: Vec<PlaylistSummary>,
    },
    Error {
        id: Option<u64>,
        code: String,
        message: String,
    },
    Pong,
}

pub mod error_code {
    pub const BAD_REQUEST: &str = "bad_request";
    pub const INVALID_ARGUMENT: &str = "invalid_argument";
    pub const OUT_OF_RANGE: &str = "out_of_range";
    pub const NOT_FOUND: &str = "not_found";
    pub const STALE_QUEUE: &str = "stale_queue";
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
    fn playlist_messages_roundtrip() {
        let m: ClientMessage = serde_json::from_str(r#"{"id":1,"type":"list_playlists"}"#).unwrap();
        assert_eq!(m.command, ClientCommand::ListPlaylists);
        let m: ClientMessage = serde_json::from_str(
            r#"{"id":2,"type":"enqueue_playlist","source":"offline","playlist_id":"p:1","mode":"next"}"#,
        )
        .unwrap();
        assert_eq!(
            m.command,
            ClientCommand::EnqueuePlaylist {
                source: PlaylistSource::Offline,
                playlist_id: "p:1".into(),
                mode: EnqueueMode::Next
            }
        );
    }

    #[test]
    fn malformed_or_unknown_messages_are_rejected() {
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"enqueue"}"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"play"}"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"remove","index":0}"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"{"id":1,"type":"seek","position_ms":-5}"#).is_err());
    }

    #[test]
    fn server_messages_serialize_with_type_tag() {
        let v = serde_json::to_value(ServerMessage::Hello {
            server_name: "pc".into(),
            protocol_version: PROTOCOL_VERSION,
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
}
