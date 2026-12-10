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
