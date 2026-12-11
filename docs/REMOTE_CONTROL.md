# Remote Control (LAN)

Remote Control lets a paired phone on the same Wi-Fi network control the Vesper desktop player. From the phone you can play and pause, skip, seek, set the volume, change shuffle and repeat, and edit the queue.

Remote Control is **off by default**. The desktop server only listens while the feature is enabled.

## Enable Remote Control on the desktop

1. Open **Settings > Remote Control**.
2. Turn on **Enable remote control**.
3. The status line shows the port the server is listening on and the LAN addresses of this computer. If it says "No LAN address found", connect the computer to a network first.

## Pair a phone

Pairing creates a per-device token. The phone uses it for every later connection, so you only pair once per phone.

1. On the desktop, click **Pair new phone**. A dialog shows a QR code, a text pairing code and a countdown.
2. On the phone (Android build of Vesper), open **Settings** and find the **Control a computer** section. Choose one of:
   - **Scan QR code**: scan the code on the desktop. If the camera permission is denied or scanning is unavailable, the scanner falls back to "Enter manually".
   - **Or enter manually**: type the **computer address** (the desktop LAN address, for example `192.168.1.20`), the **port** (default `47821`) and the **pairing code** shown on the desktop.
3. The phone connects to the desktop and shows a remote banner with the computer's name while it is controlled.

Pairing codes are single use and expire after **2 minutes**. If a code expires, click **Pair new phone** again to get a new one.

### Port selection

The server first tries port **47821**. If that port is busy, it tries **47822 through 47830** in order. If all of those are busy, it uses any free port chosen by the operating system. Always check the port in the status line on the desktop, and enter that port on the phone if it is not 47821.

## Troubleshooting

### The phone cannot connect

1. Confirm both devices are on the **same Wi-Fi network**. Guest networks and networks with client isolation will block the connection.
2. Confirm the host address and port match what the desktop status line shows. If the desktop address changed (DHCP), pair again with the new address.
3. Confirm the desktop app is running and Remote Control is still enabled. Quitting the app stops the server.
4. Check the firewall (below). This is the most common cause.

### Firewall: Linux (ufw)

If ufw is active, allow the port range on the desktop:

```bash
sudo ufw allow 47821:47830/tcp
sudo ufw status
```

Only allow the range you need. If the server used an operating system-assigned port, check the port shown in the status line and allow that port instead.

### Firewall: Windows Defender Firewall

1. Open **Windows Security > Firewall & network protection > Allow an app through firewall**.
2. Find Vesper in the list, or click **Allow another app** and select the Vesper executable.
3. Make sure **Private** is ticked. Remote Control does not work on public networks by design.
4. Click **OK**.

If Windows asks whether to allow Vesper to communicate on private networks when you enable Remote Control, choose **Allow**.

## Security

- **Off by default.** The server only listens while Remote Control is enabled on the desktop.
- **Local network only.** The server is meant for your home or private LAN. Do not forward its port on your router.
- **Transport is plain `ws://` in this version.** Traffic between the phone and the desktop is not encrypted. Anyone on the same network who can capture traffic could read playback commands and the device token. Use Remote Control only on networks you trust.
- **Per-device token.** Each paired phone receives its own token. Pairing codes are single use, expire after 2 minutes, and are rate limited. Repeated bad codes lock pairing for a short period.
- **Revoke devices.** Open **Settings > Remote Control** and click **Revoke** next to any phone you no longer use. The revoked phone is disconnected (WebSocket close code 4401, reason `revoked`) and cannot reconnect without pairing again. An invalid token is accepted at upgrade then closed with 4401 `unauthorized`; the phone stops retrying and shows "Re-pair needed".
- **Disable when not needed.** Turning off **Enable remote control** stops the server and disconnects all phones.

Planned for a later version: optional TLS with a self-signed certificate pinned from the QR code.

## Protocol extensions (backend)

All additions keep protocol version 1; `hello` carries a `features` list. Commands send ids only; the desktop resolves them and never sends stream URLs.

- `volume_step {delta}` (-1..1, result clamped), `get_lyrics`, `search {query, offset, limit}`, `browse {what: playlists|offline_playlists|albums|artists, offset, limit}`, `get_tracks {source, offset, limit}`, `enqueue {source, position: end|next}`, `set_like {liked}`, `add_to_playlist {playlist_id}`, `set_sleep_timer {minutes | end_of_track}`, `cancel_sleep_timer`.
- `source` is `{kind: track|playlist|offline_playlist|album|artist|liked, ...ids}` (`offline_playlist` is a saved playlist: `{plugin_id, id}`). Lists and lyrics are returned as `{type: "data", id, data: {kind, ...}}`; pages are limited to 50 items and enqueue to 500 tracks.
- `state` also carries `sleep_timer` and `liked`. All connected phones receive every state change.
- Album art: `GET /art?kind=current|track|album|artist|playlist[&plugin_id=&id=]` with `Authorization: Bearer <token>` or `?token=`. Images are raster only, capped at 2 MiB and cached.
- When the desktop quits or disables Remote Control, sockets close with code 4503 `desktop_shutdown` (show "desktop offline" and keep retrying).

## Limitations

- **QR scanning is Android/iOS only** (`tauri-plugin-barcode-scanner`, camera permission required). Desktop and web builds, or a denied permission, use manual entry (host, port and code).
- **Same Wi-Fi only.** Remote Control does not work over the internet or across different networks.
- **Desktop address changes need re-pairing.** Automatic discovery is not available, so if the desktop receives a new IP address, pair again with the new address.
- **Android background behavior.** Remote control is a foreground feature. The phone may lose its connection when the app is in the background and reconnects when it returns to the foreground.
