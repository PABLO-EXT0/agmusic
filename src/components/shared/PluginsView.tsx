import { CheckCircle2, Power, RefreshCw, Sparkles } from 'lucide-react';
import { usePluginStore } from '../../stores/usePluginStore';
import type { PluginCapability } from '../../types';

const CAPABILITY_LABELS: Record<PluginCapability, { label: string; style: string }> = {
  catalog: {
    label: 'Catalog',
    style: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  stream_resolver: {
    label: 'Stream Resolver',
    style: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  lyrics: {
    label: 'Lyrics',
    style: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  },
  scrobbler: {
    label: 'Scrobbler',
    style: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
};

/** Plugin manager view for inspecting capabilities, toggling plugins, and selecting the default resolver. */
export function PluginsView() {
  const plugins = usePluginStore((s) => s.plugins);
  const loading = usePluginStore((s) => s.loading);
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const fetchPlugins = usePluginStore((s) => s.fetchPlugins);
  const togglePluginEnabled = usePluginStore((s) => s.togglePluginEnabled);
  const makeDefaultResolver = usePluginStore((s) => s.makeDefaultResolver);
  const setActiveCatalogPlugin = usePluginStore((s) => s.setActiveCatalogPlugin);

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-zinc-100">Installed Plugins</h2>
          <p className="text-sm text-zinc-400">
            Configure catalog providers, stream resolvers, lyrics, and scrobblers.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchPlugins()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {plugins.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/40 p-8 text-center">
          <p className="text-sm font-medium text-zinc-300">No plugins loaded</p>
          <p className="mt-1 text-xs text-zinc-500">
            Launch AGMusic via Tauri to register native Rust plugins.
          </p>
        </div>
      ) : (
        <div className="grid gap-4">
          {plugins.map((plugin) => {
            const { manifest, enabled, isDefaultResolver } = plugin;
            const canResolve = manifest.capabilities.includes('stream_resolver');
            const isCatalog = manifest.capabilities.includes('catalog');
            const isActiveCatalog = activeCatalogPluginId === manifest.id;

            return (
              <div
                key={manifest.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-zinc-900/70 p-4 transition hover:border-white/20 sm:flex-row sm:items-center"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-zinc-100">
                      {manifest.name}
                    </h3>
                    <span className="rounded-md bg-zinc-800 px-2 py-0.5 font-mono text-xs text-zinc-400">
                      {manifest.id} · v{manifest.version}
                    </span>
                    {isDefaultResolver && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                        <Sparkles className="h-3 w-3" />
                        Default Resolver
                      </span>
                    )}
                    {isActiveCatalog && enabled && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-2.5 py-0.5 text-xs font-medium text-sky-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Active Catalog
                      </span>
                    )}
                  </div>

                  <p className="text-sm text-zinc-400">{manifest.description}</p>

                  <div className="flex flex-wrap items-center gap-2">
                    {manifest.capabilities.map((cap) => {
                      const badge = CAPABILITY_LABELS[cap];
                      return (
                        <span
                          key={cap}
                          className={`rounded-lg border px-2 py-0.5 text-xs font-medium ${badge.style}`}
                        >
                          {badge.label}
                        </span>
                      );
                    })}
                    <span className="text-xs text-zinc-500">by {manifest.author}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                  {isCatalog && enabled && !isActiveCatalog && (
                    <button
                      type="button"
                      onClick={() => setActiveCatalogPlugin(manifest.id)}
                      className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs font-medium text-sky-300 transition hover:bg-sky-500/20"
                    >
                      Use Catalog
                    </button>
                  )}

                  {canResolve && !isDefaultResolver && (
                    <button
                      type="button"
                      disabled={!enabled || loading}
                      onClick={() => void makeDefaultResolver(manifest.id)}
                      className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Set Default Stream Resolver
                    </button>
                  )}

                  <button
                    type="button"
                    aria-pressed={enabled}
                    disabled={loading}
                    onClick={() => void togglePluginEnabled(manifest.id, !enabled)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                      enabled
                        ? 'border border-white/10 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                        : 'bg-emerald-500 text-zinc-950 hover:bg-emerald-400'
                    }`}
                  >
                    <Power className="h-3.5 w-3.5" />
                    <span>{enabled ? 'Disable' : 'Enable'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
