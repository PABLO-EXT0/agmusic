/** Capability declared by an AGMusic plugin (`agmusic_plugin_api::PluginCapability`). */
export type PluginCapability = 'catalog' | 'stream_resolver' | 'lyrics' | 'scrobbler' | 'playlist_import';

/** Static plugin metadata from `plugin.json` (`agmusic_plugin_api::PluginManifest`). */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  capabilities: PluginCapability[];
  icon?: string;
  homepage?: string;
  /** Present for installed (JS) plugins. */
  permissions?: Partial<PluginPermissions>;
  settings?: PluginSetting[];
  oauth?: { authorizeUrl: string; tokenUrl: string; scopes: string[]; clientIdSetting: string };
}

export interface PluginSetting {
  key: string;
  label: string;
  kind: 'string' | 'number' | 'boolean' | 'secret';
  description?: string;
}

/** Runtime plugin status returned to the UI (`agmusic_plugin_api::PluginInfo`). */
export interface PluginInfo {
  manifest: PluginManifest;
  enabled: boolean;
  isDefaultResolver: boolean;
}

/** Permissions a plugin declares (`agmusic_plugin_api::PluginPermissions`). */
export interface PluginPermissions {
  network: string[];
  secrets: boolean;
  libraryRead: boolean;
  libraryWrite: boolean;
  playbackControl: boolean;
  playlistWrite: boolean;
}

/** One plugin in a store listing (`store::types::StoreEntry`, flattened index entry). */
export interface StoreEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  capabilities: PluginCapability[];
  permissions: PluginPermissions;
  minAppVersion?: string | null;
  changelog?: string | null;
  repoUrl: string;
  verified: boolean;
  installed: boolean;
  installedVersion: string | null;
  autoUpdate: boolean;
  updateAvailable: string | null;
  needsApproval: boolean;
  canRollback: boolean;
}

export interface StoreRepoInfo {
  url: string;
  official: boolean;
  verified: boolean;
  error: string | null;
}

export interface StoreListing {
  entries: StoreEntry[];
  repos: StoreRepoInfo[];
}

export type StoreUpdateStatus = 'applied' | 'needs_approval' | 'available';

export interface StoreUpdateInfo {
  id: string;
  fromVersion: string;
  toVersion: string;
  status: StoreUpdateStatus;
  addedPermissions: string[];
}

export interface StoreInstallResult {
  id: string;
  version: string;
  verified: boolean;
  restartRequired: boolean;
}

export interface OAuthBegin {
  authUrl: string;
  redirectUri: string;
  loopback: boolean;
}

export interface OAuthStatus {
  signedIn: boolean;
  pending: boolean;
  error: string | null;
}

export interface ImportSource {
  id: string;
  name: string;
  trackCount?: number;
}

export interface ImportProgress {
  pluginId: string;
  sourceName: string;
  phase: 'fetching' | 'matching' | 'done';
  done: number;
  total: number;
}

export interface ImportSourceSummary {
  sourceId: string;
  name: string;
  playlistId: string | null;
  total: number;
  matched: number;
  added: number;
  duplicates: number;
  unmatchedCount: number;
  unmatched: { title: string; artists: string[] }[];
  truncated: boolean;
  error: string | null;
}

export interface ImportSummary {
  sources: ImportSourceSummary[];
}
