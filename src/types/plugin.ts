/** Capability declared by an AGMusic plugin (`agmusic_plugin_api::PluginCapability`). */
export type PluginCapability = 'catalog' | 'stream_resolver' | 'lyrics' | 'scrobbler';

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
