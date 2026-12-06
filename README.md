# AGMusic

Cross-platform, modular plugin-based music client built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, **Vite**, and **Tailwind CSS v4**.

## Architecture

- **Frontend (`src/`)**: Adaptive Desktop/Mobile React UI with Zustand state stores, TanStack Query caching, and virtualized tracklists (`@tanstack/react-virtual`).
- **Core Host (`src-tauri/`)**: Rust plugin registry, track matcher, SQLite cache/settings store, OS secure secret storage, and playback state machine.
- **Plugin API & Plugins (`crates/plugin-api/`, `plugins/`)**: Strictly decoupled `CatalogPlugin`, `StreamResolverPlugin`, `LyricsPlugin`, and `ScrobblerPlugin` implementations.

---

## Linux Desktop Development

Install frontend dependencies first:

```bash
npm install
```

Launch the Tauri desktop app on Linux (includes Nvidia/Wayland WebKitGTK workarounds):

```bash
npm run tauri:dev:linux
```

To preview the frontend UI in a standalone browser (without native Tauri IPC):

```bash
npm run dev
```

---

## Android Build Setup (Arch Linux)

To initialize and run Android builds via Tauri v2 on Arch Linux:

1. **Install Rust Android cross-compilation targets:**

   ```bash
   rustup target add \
     aarch64-linux-android \
     armv7-linux-androideabi \
     x86_64-linux-android \
     i686-linux-android
   ```

2. **Install JDK 17:**

   ```bash
   sudo pacman -S jdk17-openjdk
   sudo archlinux-java set java-17-openjdk
   ```

3. **Install Android SDK Command-Line Tools & NDK:**

   Install the Android SDK command-line tools (e.g., into `~/Android/Sdk`), then install the platform, build-tools, and NDK via `sdkmanager`:

   ```bash
   sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0" "ndk;27.2.12479018"
   ```

4. **Export required environment variables** (e.g., in `~/.bashrc` or `~/.zshrc`):

   ```bash
   export JAVA_HOME=/usr/lib/jvm/java-17-openjdk
   export ANDROID_HOME="$HOME/Android/Sdk"
   export NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"
   export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
   ```

5. **Initialize and launch the Tauri Android project:**

   ```bash
   npm run tauri:android:init
   npm run tauri:android:dev
   ```

---

## Verification & Testing

Run TypeScript type-checking and Vite production build:

```bash
npm run build
```

Run frontend unit tests (Vitest):

```bash
npm test
```

Run Rust workspace tests:

```bash
cargo test --workspace
```
