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
