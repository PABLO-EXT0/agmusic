import {
  Disc3,
  Download,
  Home,
  Library,
  ListMusic,
  Search,
  Settings,
} from 'lucide-react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import type { AppTab } from '../../stores/useNavigationStore';
import { usePluginStore } from '../../stores/usePluginStore';

export type { AppTab } from '../../stores/useNavigationStore';

interface SidebarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  queueCount: number;
}

const NAV_ITEMS: Array<{
  id: AppTab;
  label: string;
  Icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'search', label: 'Search', Icon: Search },
  { id: 'library', label: 'Library', Icon: Library },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

/** Desktop navigation sidebar displaying route tabs, download badges, and active plugin status. */
export function Sidebar({ activeTab, onSelectTab, queueCount }: SidebarProps) {
  const plugins = usePluginStore((s) => s.plugins);
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const setActiveCatalogPlugin = usePluginStore((s) => s.setActiveCatalogPlugin);

  const downloads = useDownloadStore((s) => s.downloads);

  const enabledCatalogs = plugins.filter(
    (p) => p.enabled && p.manifest.capabilities.includes('catalog'),
  );
  const activeCatalog = enabledCatalogs.find(
    (p) => p.manifest.id === activeCatalogPluginId,
  );
  const defaultResolver = plugins.find((p) => p.enabled && p.isDefaultResolver);
  const enabledCount = plugins.filter((p) => p.enabled).length;

  const activeDownloadsCount = downloads.filter(
    (d) => d.status === 'queued' || d.status === 'downloading',
  ).length;
  const completedDownloadsCount = downloads.filter(
    (d) => d.status === 'completed',
  ).length;

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-page p-4">
      <div className="mb-6 flex items-center gap-2.5 px-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <Disc3 className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-base font-semibold tracking-tight text-fg">
            AGMusic
          </h1>
          <p className="text-xs text-muted">Modular Player</p>
        </div>
      </div>

      <nav aria-label="Primary" className="space-y-1">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                isActive
                  ? 'bg-accent/15 text-accent'
                  : 'text-muted hover:bg-panel hover:text-fg'
              }`}
            >
              <span className="flex items-center gap-3">
                <Icon className="h-4 w-4" />
                <span>{label}</span>
              </span>

              {id === 'library' &&
                (activeDownloadsCount > 0 || completedDownloadsCount > 0) && (
                  <span
                    className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
                      activeDownloadsCount > 0
                        ? 'bg-accent/15 text-accent'
                        : 'bg-raised text-muted'
                    }`}
                  >
                    <Download className="h-3 w-3" />
                    {activeDownloadsCount > 0
                      ? activeDownloadsCount
                      : completedDownloadsCount}
                  </span>
                )}

              {id === 'settings' && plugins.length > 0 && (
                <span className="rounded-full bg-raised px-2 py-0.5 text-xs text-muted">
                  {enabledCount}/{plugins.length}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {enabledCatalogs.length > 1 && (
        <div className="mt-6">
          <label
            htmlFor="catalog-select"
            className="mb-1.5 block px-2 text-xs font-medium text-muted"
          >
            Catalog Source
          </label>
          <select
            id="catalog-select"
            value={activeCatalogPluginId ?? ''}
            onChange={(e) => setActiveCatalogPlugin(e.target.value || null)}
            className="w-full appearance-none rounded-lg border border-line bg-panel px-3 py-2 text-sm text-fg outline-none focus:border-accent/60"
          >
            {enabledCatalogs.map((plugin) => (
              <option key={plugin.manifest.id} value={plugin.manifest.id}>
                {plugin.manifest.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="mt-auto space-y-3 rounded-lg border border-line bg-panel p-3.5 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted">Catalog</span>
          <span className="font-medium text-fg">
            {activeCatalog ? activeCatalog.manifest.name : 'None'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted">Resolver</span>
          <span className="font-medium text-accent">
            {defaultResolver ? defaultResolver.manifest.name : 'None'}
          </span>
        </div>
        <div className="flex items-center justify-between border-t border-line pt-2.5 text-muted">
          <span className="flex items-center gap-1.5">
            <ListMusic className="h-3.5 w-3.5" />
            Queue
          </span>
          <span className="font-medium text-fg">{queueCount} tracks</span>
        </div>
      </div>
    </aside>
  );
}
