import { CheckCircle2, Power, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { PluginImportDialog } from '../plugins/PluginImportDialog';
import { PluginStoreTab } from '../plugins/PluginStoreTab';
import { usePluginStore } from '../../stores/usePluginStore';
import type { PluginCapability } from '../../types';

const CAPABILITY_LABELS: Record<PluginCapability, string> = {
  catalog: 'Catalog',
  stream_resolver: 'Stream resolver',
  lyrics: 'Lyrics',
  scrobbler: 'Scrobbler',
  playlist_import: 'Playlist import',
};

/** Plugin manager view for inspecting capabilities, toggling plugins, and selecting the default resolver. */
export function PluginsView() {
  const [tab, setTab] = useState<'installed' | 'store'>('installed');
  const [importPluginId, setImportPluginId] = useState<string | null>(null);
  const plugins = usePluginStore((s) => s.plugins);
  const importPlugin = plugins.find((p) => p.manifest.id === importPluginId) ?? null;
  const loading = usePluginStore((s) => s.loading);
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const fetchPlugins = usePluginStore((s) => s.fetchPlugins);
  const togglePluginEnabled = usePluginStore((s) => s.togglePluginEnabled);
  const makeDefaultResolver = usePluginStore((s) => s.makeDefaultResolver);
  const setActiveCatalogPlugin = usePluginStore((s) => s.setActiveCatalogPlugin);

  const tabBar = (
    <div role="tablist" className="flex gap-1">
      {(['installed', 'store'] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={tab === t}
          onClick={() => setTab(t)}
          className={`min-h-9 rounded-full px-3.5 text-xs font-medium transition-colors ${
            tab === t ? 'bg-[#D4AF6A] text-[#14110A]' : 'border border-[rgba(244,241,234,0.1)] bg-[#1C1B18] text-[#F4F1EA] hover:bg-[#24221E]'
          }`}
        >
          {t === 'installed' ? 'Installed' : 'Store'}
        </button>
      ))}
    </div>
  );

  if (tab === 'store') {
    return (
      <div className="space-y-4 p-4 md:p-5">
        {tabBar}
        <PluginStoreTab />
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4 md:p-5">
      {tabBar}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#F4F1EA]">
            Installed plugins
          </h2>
          <p className="text-xs text-[#A09A8E]">
            Configure catalog providers, stream resolvers, lyrics, and scrobblers
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchPlugins()}
          disabled={loading}
          className="inline-flex h-9 items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            strokeWidth={1.5}
          />
          <span>Refresh</span>
        </button>
      </div>

      {plugins.length === 0 ? (
        <div className="rounded-[var(--r-row)] border border-dashed border-[rgba(244,241,234,0.12)] bg-[#0E0D0B] p-8 text-center">
          <p className="text-sm font-medium text-[#F4F1EA]">No plugins loaded</p>
          <p className="mt-1 text-xs text-[#6D685E]">
            Launch Vesper via Tauri to register native Rust plugins
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {plugins.map((plugin) => {
            const { manifest, enabled, isDefaultResolver } = plugin;
            const canResolve = manifest.capabilities.includes('stream_resolver');
            const isCatalog = manifest.capabilities.includes('catalog');
            const isActiveCatalog = activeCatalogPluginId === manifest.id;

            return (
              <div
                key={manifest.id}
                className="flex flex-col justify-between gap-4 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-4 transition-colors hover:border-[rgba(244,241,234,0.14)] sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[#F4F1EA]">
                      {manifest.name}
                    </h3>
                    <span className="rounded-[4px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-2 py-0.5 text-[11px] tabular-nums text-[#A09A8E]">
                      {manifest.id} · v{manifest.version}
                    </span>
                    {isDefaultResolver && (
                      <span className="inline-flex items-center gap-1 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] px-2 py-0.5 text-[11px] font-medium text-[#D4AF6A]">
                        Default resolver
                      </span>
                    )}
                    {isActiveCatalog && enabled && (
                      <span className="inline-flex items-center gap-1 rounded-[4px] border border-[rgba(244,241,234,0.14)] bg-[#1C1B18] px-2 py-0.5 text-[11px] font-medium text-[#F4F1EA]">
                        <CheckCircle2 className="h-3 w-3 text-[#D4AF6A]" strokeWidth={1.5} />
                        Active catalog
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-[#A09A8E]">{manifest.description}</p>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {manifest.capabilities.map((cap) => (
                      <span
                        key={cap}
                        className="rounded-[4px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-2 py-0.5 text-[11px] text-[#A09A8E]"
                      >
                        {CAPABILITY_LABELS[cap]}
                      </span>
                    ))}
                    <span className="text-[11px] text-[#6D685E]">
                      by {manifest.author}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                  {isCatalog && enabled && !isActiveCatalog && (
                    <button
                      type="button"
                      onClick={() => setActiveCatalogPlugin(manifest.id)}
                      className="rounded-full border border-[rgba(244,241,234,0.1)] bg-[#1C1B18] px-3 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E]"
                    >
                      Use catalog
                    </button>
                  )}

                  {manifest.capabilities.includes('playlist_import') && (
                    <button
                      type="button"
                      disabled={!enabled}
                      onClick={() => setImportPluginId(manifest.id)}
                      className="rounded-full border border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.12)] px-3 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[rgba(212,175,106,0.2)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Import
                    </button>
                  )}

                  {canResolve && !isDefaultResolver && (
                    <button
                      type="button"
                      disabled={!enabled || loading}
                      onClick={() => void makeDefaultResolver(manifest.id)}
                      className="rounded-full border border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.12)] px-3 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[rgba(212,175,106,0.2)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Set default resolver
                    </button>
                  )}

                  <button
                    type="button"
                    aria-pressed={enabled}
                    disabled={loading}
                    onClick={() => void togglePluginEnabled(manifest.id, !enabled)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${
                      enabled
                        ? 'border border-[rgba(244,241,234,0.1)] bg-[#1C1B18] text-[#F4F1EA] hover:bg-[#24221E]'
                        : 'bg-[#D4AF6A] text-[#14110A] hover:bg-[#E0BD7C]'
                    }`}
                  >
                    <Power className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>{enabled ? 'Disable' : 'Enable'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {importPlugin && (
        <PluginImportDialog plugin={importPlugin} onClose={() => setImportPluginId(null)} />
      )}
    </div>
  );
}
