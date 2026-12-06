# Project Plan: Cross-Platform Plugin-Based Music Client

> **Reference Architecture**: Inspired by [noFAYZ/zuno](https://github.com/noFAYZ/zuno) (Tauri + React + TypeScript + Rust), re-architected for **Desktop + Mobile (Tauri v2)** and a **decoupled Plugin System**.

---

## 1. High-Level Architecture

To support both **PCs (Windows, macOS, Linux)** and **Phones (Android, iOS)** with a single codebase while keeping Spotify and YouTube Music completely modular, the app is split into four layers:

```text
┌─────────────────────────────────────────────────────────────────┐
│                    Adaptive UI Layer (React + TS)               │
│   Desktop Layout (Sidebar, Queue Rail, Mini-Player)             │
│   Mobile Layout (Bottom Tabs, Swipeable Now-Playing Sheet)      │
└───────────────────────────────┬─────────────────────────────────┘
                                │ Tauri IPC (Commands & Events)
┌───────────────────────────────▼─────────────────────────────────┐
│                     Core Host Engine (Rust)                     │
│  ┌──────────────┐  ┌──────────────────┐  ┌───────────────────┐  │
│  │ Plugin Host  │  │  Track Matcher   │  │ SQLite Cache & DB │  │
│  │  & Registry  │  │ (ISRC / Fuzzy)   │  │ (Library/Offline) │  │
│  └──────┬───────┘  └────────┬─────────┘  └───────────────────┘  │
│         │                   │                                   │
│  ┌──────▼───────────────────▼────────────────────────────────┐  │
│  │               Unified Audio & Media Controller            │  │
│  │  Desktop: Rust Audio / Souvlaki  |  Mobile: ExoPlayer/AV  │  │
│  └───────────────────────────────────────────────────────────┘  │
└───────────────────────────────┬─────────────────────────────────┘
                                │ Standardized Plugin Contract
┌───────────────────────────────▼─────────────────────────────────┐
│                         Plugin Ecosystem                        │
│  [Spotify Catalog]  [YT Music Catalog+Stream]  [Local]  [Lyrics]│
└─────────────────────────────────────────────────────────────────┘
```

### How Ad-Free Playback Works Across Services
1. **Cataloging**: The **Spotify Plugin** authenticates via OAuth (PKCE) or public metadata endpoints to fetch your playlists, liked songs, and search results, including each track's **ISRC** (International Standard Recording Code), title, artist, and duration.
2. **Resolution**: When you press Play on a Spotify track, the Core **Track Matcher** passes the track metadata to the active **Stream Resolver Plugin** (e.g., YouTube Music).
3. **Playback**: The YouTube Music plugin resolves a direct, ad-free audio stream URL (Opus/AAC) via InnerTube and hands it to the native Audio Engine.

---

## 2. Plugin Interface Specification

Every plugin declares a `plugin.json` manifest and implements one or more standard capabilities:

```typescript
export interface Track {
  id: string;                 // Unique within plugin
  pluginId: string;           // e.g., "spotify" | "ytmusic" | "local"
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  isrc?: string;              // Critical for accurate cross-plugin matching
  artworkUrl?: string;
  explicit?: boolean;
}

export interface AudioStream {
  url: string;
  mimeType: string;           // e.g., "audio/webm; codecs=opus"
  bitrate: number;
  expiresAt?: number;         // Timestamp for stream URL refresh
  headers?: Record<String, string>;
}

export interface CatalogPlugin {
  search(query: string, type: 'track' | 'album' | 'artist' | 'playlist'): Promise<SearchResult>;
  getHomeFeed?(): Promise<FeedSection[]>;
  getUserPlaylists?(): Promise<Playlist[]>;
  getPlaylistTracks(playlistId: string): Promise<Track[]>;
}

export interface StreamResolverPlugin {
  // Resolves a track (from ANY catalog plugin) into a playable audio stream
  resolveStream(track: Track, quality: 'low' | 'medium' | 'high'): Promise<AudioStream>;
}
```

---

## 3. Repository Structure

```text
music-app/
├── src/                        # React + TypeScript Frontend
│   ├── components/
│   │   ├── desktop/            # Sidebar, QueueRail, Titlebar, MiniPlayer
│   │   ├── mobile/             # BottomNav, NowPlayingSheet
│   │   └── shared/             # VirtualizedTrackList, LyricsView, SearchModal
│   ├── stores/                 # Zustand stores (player, queue, plugins, settings)
│   ├── hooks/                  # usePlatform(), useMediaKeys(), usePlugin()
│   └── styles/                 # Tailwind CSS + Theme tokens (Light/Dark)
├── src-tauri/                  # Rust Backend & Mobile Bridges
│   ├── src/
│   │   ├── core/               # Database (SQLite), Cache, Crypto/Keychain
│   │   ├── audio/              # Playback state machine, Queue manager
│   │   ├── plugins/            # Plugin Host, Trait definitions, Matcher
│   │   └── commands/           # Tauri IPC commands exposed to React
│   ├── gen/                    # Auto-generated Android & iOS Tauri projects
│   └── Cargo.toml
├── plugins/                    # Official First-Party Plugins
│   ├── ytmusic/                # Catalog + Stream Resolver (InnerTube)
│   ├── spotify/                # Catalog Provider (Web API + PKCE Auth)
│   ├── local-files/            # Local folder scanner + ID3 tagger
│   └── lrclib-lyrics/          # Synced LRC lyrics provider
├── plan.md
└── prompt.md
```

---

## 4. Phased Implementation Roadmap

### Phase 1: Foundation & Plugin Host (Weeks 1–2)
- [ ] Initialize **Tauri v2** project with React, TypeScript, Tailwind CSS, and Vite.
- [ ] Configure Android (`tauri android init`) and iOS (`tauri ios init`) targets.
- [ ] Build the Rust `PluginHost` registry and standardized `Track` / `Playlist` / `AudioStream` schemas.
- [ ] Set up local **SQLite** database (`rusqlite`) for caching metadata, user settings, and playlists.
- [ ] Implement secure token storage (OS Keychain / Credential Manager / Android Keystore).

### Phase 2: Audio Engine & Core UI (Weeks 3–4)
- [ ] Build the responsive layout shell (auto-switching between Desktop and Mobile layouts).
- [ ] Implement the Queue Manager (Next Up, Auto-queue, Shuffle, Repeat).
- [ ] Integrate native audio playback:
  - **Desktop**: Background audio + OS media controls (MPRIS on Linux, SMTC on Windows, Now Playing on macOS).
  - **Mobile**: Native foreground service (Android Media3/ExoPlayer) and background audio session (iOS AVPlayer) so music plays with the screen locked.
- [ ] Add virtualized tracklists for smooth scrolling on large libraries.

### Phase 3: Official Plugins (Weeks 5–7)
- [ ] **YouTube Music Plugin**:
  - Implement InnerTube client for search, browse, and direct audio stream extraction.
  - Handle stream URL expiration and automatic refresh.
- [ ] **Spotify Plugin**:
  - Implement OAuth 2.0 PKCE login flow (deep-linking back into the app on Desktop & Mobile).
  - Sync user playlists, liked songs, and albums.
- [ ] **Track Matcher Engine**:
  - Match Spotify tracks to YouTube Music streams using `ISRC` first, falling back to normalized `Title + Artist + Duration` scoring.
  - Cache verified matches in SQLite so subsequent plays are instant.
- [ ] **Local Files Plugin**:
  - Scan user-selected directories and read metadata tags.

### Phase 4: Polish & Power Features (Weeks 8–9)
- [ ] **Synced Lyrics Plugin**: Line-by-line synced lyrics with click-to-seek and timing offset controls.
- [ ] **Offline Downloads**: Download resolved audio streams locally with a user-configurable disk space cap.
- [ ] **Desktop Extras**: Global search shortcut (`Ctrl+Space`), system tray minimization, Discord Rich Presence, and Last.fm scrobbling.
- [ ] **External Plugin Loader**: Allow users to install third-party community plugins via GitHub URLs or `.zip`/`.wasm` packages.

---

## 5. Key Technical Challenges & Mitigations

| Challenge | Solution |
| :--- | :--- |
| **Mobile Background Playback** | WebView audio pauses when phones lock. Use a Tauri v2 Mobile plugin wrapping **Android Media3 (ExoPlayer)** and **iOS AVPlayer** for native background playback and lock-screen notifications. |
| **Track Matching Accuracy** | Prioritize ISRC matching when resolving Spotify tracks on YouTube Music. Cache `(source_id -> resolved_id)` pairs in SQLite and allow users to manually "Fix Match" if a wrong version (e.g., remix/live) is picked. |
| **Stream URL Expiration** | YouTube audio URLs expire after ~6 hours. Store `expiresAt` in the stream object and transparently re-resolve if a cached URL is stale. |
| **Linux WebKitGTK Quirks** | Borrow Zuno's Nvidia/Wayland workarounds (`__NV_DISABLE_EXPLICIT_SYNC=1` / `WEBKIT_DISABLE_DMABUF_RENDERER=1`) for reliable Linux desktop rendering. |
