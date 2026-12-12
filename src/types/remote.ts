import type { Album, Artist, Lyrics, Playlist, Track } from './media';
import type { UserPlaylist } from './library';

/** Status of the desktop LAN remote control server (`remote_status`). */
export interface RemoteStatus {
  enabled: boolean;
  running: boolean;
  port: number | null;
  addresses: string[];
  serverName: string;
}

/** Single-use pairing info returned by `remote_create_pairing`. `payload` is the QR content. */
export interface RemotePairingInfo {
  code: string;
  expiresInSecs: number;
  port: number;
  addresses: string[];
  serverName: string;
  payload: string;
}

/** A phone paired with this desktop. Timestamps are unix seconds. */
export interface RemoteDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number | null;
}

/** Payload of the `remote-device-paired` / `remote-device-connected` events. */
export interface RemoteDeviceEvent {
  kind: 'device_paired' | 'device_connected';
  id: string;
  name: string;
}

/** A track referenced by id (for actions on a track other than the current one). */
export interface RemoteTrackRef {
  plugin_id: string;
  id: string;
}

/** Library item the phone references by id; the desktop resolves it (never raw stream data). */
export type RemoteLibrarySource =
  | { kind: 'track'; plugin_id: string; id: string }
  /** Local playlist, or a catalog playlist when `plugin_id` is set. */
  | { kind: 'playlist'; id: string; plugin_id?: string }
  /** Saved (offline) playlist. */
  | { kind: 'offline_playlist'; plugin_id: string; id: string }
  | { kind: 'album'; plugin_id: string; id: string }
  /** Top tracks of an artist. */
  | { kind: 'artist'; plugin_id: string; id: string }
  | { kind: 'liked' };

export type RemoteQueuePosition = 'end' | 'next';
export type RemoteBrowseKind = 'playlists' | 'offline_playlists' | 'albums' | 'artists';

/** Paged `data` replies from the desktop. `total` counts items before paging. */
export type RemoteDataPayload =
  | { kind: 'lyrics'; track_id: string; lyrics: Lyrics | null }
  | { kind: 'tracks'; items: Track[]; total: number; offset: number }
  | { kind: 'playlists'; items: UserPlaylist[]; total: number; offset: number }
  | { kind: 'offline_playlists'; items: Playlist[]; total: number; offset: number }
  | { kind: 'albums'; items: Album[]; total: number; offset: number }
  | { kind: 'artists'; items: Artist[]; total: number; offset: number };

/** Items per page limit enforced by the desktop (`limit` 1..=50). */
export const REMOTE_MAX_PAGE_LIMIT = 50;
export const REMOTE_MAX_QUERY_CHARS = 200;
export const REMOTE_MAX_SLEEP_MINUTES = 720;

/** `GET /art` selectors. `current` needs no ids; `playlist` needs only `id`. */
export type RemoteArtKind = 'current' | 'track' | 'album' | 'artist' | 'playlist';
