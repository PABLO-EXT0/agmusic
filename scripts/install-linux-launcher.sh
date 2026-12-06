#!/usr/bin/env bash
set -euo pipefail

BIN_DIR="${HOME}/.local/bin"
APP_DIR="${HOME}/.local/share/applications"
ICON_128_DIR="${HOME}/.local/share/icons/hicolor/128x128/apps"
ICON_512_DIR="${HOME}/.local/share/icons/hicolor/512x512/apps"

mkdir -p "${BIN_DIR}" "${APP_DIR}" "${ICON_128_DIR}" "${ICON_512_DIR}"

cat > "${BIN_DIR}/agmusic" << 'EOF'
#!/usr/bin/env bash
export __NV_DISABLE_EXPLICIT_SYNC=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
exec /mnt/storage/AGMUSIC/target/release/agmusic "$@"
EOF
chmod +x "${BIN_DIR}/agmusic"

cp /mnt/storage/AGMUSIC/src-tauri/icons/128x128.png "${ICON_128_DIR}/agmusic.png"
cp /mnt/storage/AGMUSIC/src-tauri/icons/icon.png "${ICON_512_DIR}/agmusic.png"

cat > "${APP_DIR}/agmusic.desktop" << 'EOF'
[Desktop Entry]
Version=1.0
Type=Application
Name=AGMusic
GenericName=Music Player
Comment=Cross-platform modular plugin-based music player
Exec=/home/pablo/.local/bin/agmusic
Icon=/home/pablo/.local/share/icons/hicolor/128x128/apps/agmusic.png
Terminal=false
Categories=AudioVideo;Audio;Music;Player;
Keywords=music;audio;player;streaming;spotify;youtube;
StartupWMClass=agmusic
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "${APP_DIR}"
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" || true
fi
