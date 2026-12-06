/** Track metadata returned by catalog plugins (`agmusic_plugin_api::Track`). */
export interface Track {
  id: string;
  pluginId: string;
  title: string;
  artists: string[];
  album?: string;
  albumId?: string;
  durationMs: number;
  isrc?: string;
  artworkUrl?: string;
  explicit?: boolean;
}

/** Album metadata returned by catalog plugins (`agmusic_plugin_api::Album`). */
export interface Album {
  id: string;
  pluginId: string;
  title: string;
  artists: string[];
  artworkUrl?: string;
  releaseYear?: number;
  trackCount?: number;
}

/** Artist metadata returned by catalog plugins (`agmusic_plugin_api::Artist`). */
export interface Artist {
  id: string;
  pluginId: string;
  name: string;
  artworkUrl?: string;
  followers?: number;
}

/** Playlist metadata returned by catalog plugins (`agmusic_plugin_api::Playlist`). */
export interface Playlist {
  id: string;
  pluginId: string;
  title: string;
  description?: string;
  owner?: string;
  artworkUrl?: string;
  trackCount: number;
}

/** Full album view payload containing album metadata and tracklist (`agmusic_plugin_api::AlbumDetail`). */
export interface AlbumDetail {
  album: Album;
  tracks: Track[];
}

/** Full artist profile payload (`agmusic_plugin_api::ArtistDetail`). */
export interface ArtistDetail {
  artist: Artist;
  topTracks: Track[];
  albums: Album[];
  singles: Album[];
}

/** Catalog search target type (`agmusic_plugin_api::SearchType`). */
export type SearchType = 'all' | 'track' | 'video' | 'album' | 'artist' | 'playlist';

/** Aggregated search results returned by a catalog plugin (`agmusic_plugin_api::SearchResult`). */
export interface SearchResult {
  tracks: Track[];
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
}

/** Curated home feed section (`agmusic_plugin_api::FeedSection`). */
export interface FeedSection {
  id: string;
  title: string;
  tracks: Track[];
  albums: Album[];
  playlists: Playlist[];
}

/** Preferred audio stream quality (`agmusic_plugin_api::StreamQuality`). */
export type StreamQuality = 'low' | 'medium' | 'high';

/** Resolved playable audio stream (`agmusic_plugin_api::AudioStream`). */
export interface AudioStream {
  url: string;
  mimeType: string;
  bitrate: number;
  expiresAt?: number;
  headers?: Record<string, string>;
  resolverPluginId: string;
  resolvedTrackId?: string;
}

/** Single time-synced lyric line (`agmusic_plugin_api::LyricLine`). */
export interface LyricLine {
  timeMs: number;
  text: string;
  translation?: string;
}

/** Track lyrics payload (`agmusic_plugin_api::Lyrics`). */
export interface Lyrics {
  trackId: string;
  synced: boolean;
  lines: LyricLine[];
  plainText?: string;
  source: string;
}
