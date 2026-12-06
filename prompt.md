# Master Build Prompt: Cross-Platform Plugin-Based Music Client

## Role & Objective
You are a Senior Full-Stack & Systems Engineer specializing in **Tauri v2 (Rust + TypeScript/React)**, cross-platform mobile/desktop development (Windows, macOS, Linux, Android, iOS), and modular plugin architectures.

Your goal is to build a fast, native-feeling, ad-free music player for **PC and Mobile** inspired by [Zuno](https://github.com/noFAYZ/zuno). Unlike Zuno (which is desktop-only and tightly coupled to YouTube Music), this application must be built from the ground up with:
1. **Cross-Platform Support**: Single codebase targeting Windows, macOS, Linux, Android, and iOS via **Tauri v2**.
2. **Modular Plugin Architecture**: Decoupled **Catalog Providers** (e.g., Spotify, YouTube Music, Local Files), **Audio Stream Resolvers** (e.g., YouTube Music InnerTube direct audio streams, Local Files), and **Utility Plugins** (e.g., Synced Lyrics, Discord RPC, Last.fm).
3. **Seamless Cross-Provider Playback**: Users can browse and sync their Spotify playlists/library while resolving and playing ad-free audio streams via an active Stream Resolver plugin (matching via ISRC, title, artist, and duration).

---

## Tech Stack Requirements
- **Framework**: Tauri v2 (Desktop + Mobile support)
- **Backend / Core Engine**: Rust (`tokio`, `reqwest`, `serde`, `rusqlite` for local caching/library DB, `keyring` / secure mobile storage for encrypted auth tokens)
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, Zustand (state management), TanStack Query (caching/async data)
- **Audio Engine**:
  - **Desktop**: Native Rust audio pipeline (`rodio` / `symphonia` or GStreamer/MediaFoundation) or hardened WebView audio with OS media controls (`souvlaki`).
  - **Mobile**: Native Android (`ExoPlayer` / `Media3`) & iOS (`AVPlayer`) background audio via Tauri Mobile plugins for lock-screen controls and background playback.
- **Plugin Runtime**: Sandboxed JavaScript/TypeScript plugins (loaded via QuickJS / Boa in Rust or isolated Web Workers) OR dynamic Rust/WASM (`extism` / `wasmtime`) plugins following a strict JSON-RPC/IPC manifest contract. *(Start with a clean TypeScript/Rust Trait-based internal plugin registry that can dynamically load external JS/WASM plugins in Phase 3).*

---

## Core Features to Implement
1. **Unified Plugin Manager**:
   - Install, enable, disable, and configure plugins via a clean UI.
   - Standard interfaces: `CatalogPlugin`, `StreamResolverPlugin`, `LyricsPlugin`, `ScrobblerPlugin`.
2. **Official Built-in / Starter Plugins**:
   - **YouTube Music Plugin**: Implements both `CatalogPlugin` and `StreamResolverPlugin` (InnerTube API for search, home feed, playlists, and direct ad-free audio stream extraction).
   - **Spotify Plugin**: Implements `CatalogPlugin` (OAuth PKCE login, library/playlists sync, search, metadata, ISRC extraction). Delegates playback to the user's preferred `StreamResolverPlugin`.
   - **Local Files Plugin**: Scans device folders, reads ID3/FLAC tags, plays offline files.
   - **Synced Lyrics Plugin**: Fetches time-synced LRC lyrics (e.g., LRCLIB) with line-by-line seek and translation support.
3. **Responsive Adaptive UI (PC + Mobile)**:
   - **Desktop**: Multi-pane layout (Sidebar, Main View, Collapsible Queue Rail, Bottom Player Bar, Mini-Player mode, Global `Ctrl+Space` search).
   - **Mobile**: Bottom navigation bar, swipeable mini-player expanding into a full-screen Now Playing sheet, touch-friendly gestures, and lock-screen media controls.
4. **Offline Caching & Downloads**:
   - Local SQLite database for instant library/playlist loading, artwork caching, and configurable offline audio downloads with a disk-space cap.

---

## Development Rules & Constraints
- **Strict Separation of Concerns**: The core app MUST NOT contain hardcoded Spotify or YouTube Music logic. All service-specific code must live inside `/plugins/<plugin-name>` and communicate strictly through the core `PluginHost` API.
- **Security**: Encrypt all OAuth tokens and session cookies using OS-native secure storage (Keychain, Windows Credential Manager, Android Keystore, iOS Keychain).
- **Performance**: Virtualize all long tracklists (`@tanstack/react-virtual`) so libraries with 10,000+ songs scroll at 60/120fps on both desktop and mobile.
- **Step-by-Step Execution**: Follow the phased roadmap in `plan.md`. Always verify builds and unit tests for each phase before moving to the next.

---

## First Task
Read `plan.md` thoroughly. Begin with **Phase 1: Project Scaffolding & Core Plugin Architecture**:
1. Initialize the Tauri v2 workspace with React, TypeScript, Tailwind CSS, and mobile targets (`android`, `ios`).
2. Define the shared TypeScript types and Rust traits for `Track`, `Playlist`, `Album`, `Artist`, `CatalogPlugin`, and `StreamResolverPlugin`.
3. Implement the `PluginManager` in Rust and expose IPC commands to the frontend.
4. Create a mock plugin to verify end-to-end search and playback state flow before implementing real network plugins.
