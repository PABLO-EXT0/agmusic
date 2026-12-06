# AGMusic

Cross-platform music player for **Android**, **Linux**, and **Windows**, built with Tauri v2, Rust, and React.

## Download

Grab the latest builds from [GitHub Releases](https://github.com/PABLO-EXT0/agmusic/releases/latest):

- **Android**: `.apk` (arm64)
- **Linux**: `.AppImage` / `.deb` (x86_64)
- **Windows**: `-setup.exe` installer (x86_64)

All platforms include built-in auto-updates via Settings.

## Features

- **YouTube Music Integration**: Browse home feeds, search tracks/albums/artists/playlists/videos, view related tracks, and sign in to access personal playlists.
- **Offline Downloads & Local Files**: Download tracks or entire playlists with automatic retries and pause/resume support, plus import local music folders (`mp3`, `m4a`, `flac`, `ogg`, `opus`, `wav`, `aac`, `webm`) with metadata tagging.
- **Audio & Playback Controls**: Adaptive stream quality (Wi-Fi vs. cellular/download), queue management, shuffle/repeat, playback speed (`0.75x`–`2x`), loudness normalization, sleep timer, equalizer, and OS media controls / background playback.
- **Synced Lyrics**: Time-synced and plain lyrics powered by LRCLIB.
- **Library & Backups**: Liked songs, listening history, saved albums/artists, custom playlists (with deduplication & playlist merge), and JSON export/restore across devices.
- **Modular Plugin System**: Pluggable catalog, stream resolver, lyrics, and `yt-dlp` fallback engine.

## Development

```bash
npm install
npm run tauri dev          # Run desktop app
npm test                   # Frontend unit tests
cargo test --workspace     # Rust workspace tests
```
