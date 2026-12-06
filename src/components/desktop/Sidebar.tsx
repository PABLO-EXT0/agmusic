import {
  Download,
  Heart,
  Home,
  Library,
  ListMusic,
  Search,
  Settings,
} from 'lucide-react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import type { AppTab } from '../../stores/useNavigationStore';
import { usePluginStore } from '../../stores/usePluginStore';

export type { AppTab } from '../../stores/useNavigationStore';

interface SidebarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  queueCount: number;
}

type NavItem = { id: AppTab; label: string; Icon: typeof Home };

const GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: 'Browse',
    items: [
      { id: 'home', label: 'Home', Icon: Home },
      { id: 'search', label: 'Search', Icon: Search },
    ],
  },
  {
    label: 'Your music',
    items: [{ id: 'library', label: 'Library', Icon: Library }],
  },
];

const ROW =
  'relative flex h-9 w-full items-center gap-3 rounded-md px-3 text-sm transition-colors';

/** Desktop sidebar: grouped navigation, playlist shortcuts, and a quiet source footer. */
export function Sidebar({ activeTab, onSelectTab, queueCount }: SidebarProps) {
  const plugins = usePluginStore((s) => s.plugins);
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const setActiveCatalogPlugin = usePluginStore((s) => s.setActiveCatalogPlugin);
  const downloads = useDownloadStore((s) => s.downloads);
  const likedCount = useLibraryStore((s) => s.likedTracks.length);
  const playlists = useLibraryStore((s) => s.userPlaylists);

  const enabledCatalogs = plugins.filter(
    (p) => p.enabled && p.manifest.capabilities.includes('catalog'),
  );
  const activeCatalog = enabledCatalogs.find(
    (p) => p.manifest.id === activeCatalogPluginId,
  );
  const activeDownloads = downloads.filter(
    (d) => d.status === 'queued' || d.status === 'downloading',
  ).length;

  const rowClass = (active: boolean) =>
    `${ROW} ${
      active
        ? 'bg-hover font-medium text-fg'
        : 'text-fg-2 hover:bg-hover hover:text-fg'
    }`;

  const marker = (active: boolean) =>
    active && (
      <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-accent" />
    );

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-line bg-page px-3 pb-4 pt-5">
      <div className="mb-6 px-3">
        <span className="t-title text-lg text-fg">AGMusic</span>
      </div>

      <nav aria-label="Primary" className="flex min-h-0 flex-1 flex-col">
        {GROUPS.map((group) => (
          <div key={group.label} className="mb-6">
            <p className="mb-2 px-3 text-xs text-muted">{group.label}</p>
            <div className="space-y-0.5">
              {group.items.map(({ id, label, Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onSelectTab(id)}
                    className={rowClass(active)}
                  >
                    {marker(active)}
                    <Icon
                      className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : ''}`}
                      strokeWidth={1.5}
                    />
                    <span className="flex-1 text-left">{label}</span>
                    {id === 'library' && activeDownloads > 0 && (
                      <span className="num flex items-center gap-1 text-xs text-accent">
                        <Download className="h-3 w-3" strokeWidth={1.5} />
                        {activeDownloads}
                      </span>
                    )}
                  </button>
                );
              })}
              {group.label === 'Your music' && (
                <button
                  type="button"
                  onClick={() => onSelectTab('library')}
                  className={rowClass(false)}
                >
                  <Heart className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span className="flex-1 text-left">Liked songs</span>
                  <span className="num text-xs text-muted">{likedCount}</span>
                </button>
              )}
            </div>
          </div>
        ))}

        {playlists.length > 0 && (
          <div className="mb-6 min-h-0 flex-1 overflow-y-auto">
            <p className="mb-2 px-3 text-xs text-muted">Playlists</p>
            <div className="space-y-0.5">
              {playlists.slice(0, 12).map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => onSelectTab('library')}
                  className={rowClass(false)}
                >
                  <ListMusic className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {pl.title}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        {playlists.length === 0 && <div className="flex-1" />}

        <button
          type="button"
          aria-current={activeTab === 'settings' ? 'page' : undefined}
          onClick={() => onSelectTab('settings')}
          className={rowClass(activeTab === 'settings')}
        >
          {marker(activeTab === 'settings')}
          <Settings
            className={`h-4 w-4 shrink-0 ${activeTab === 'settings' ? 'text-accent' : ''}`}
            strokeWidth={1.5}
          />
          <span className="flex-1 text-left">Settings</span>
        </button>
      </nav>

      <div className="mt-4 space-y-1 border-t border-line px-3 pt-4 text-xs text-muted">
        {enabledCatalogs.length > 1 ? (
          <select
            aria-label="Catalog source"
            value={activeCatalogPluginId ?? ''}
            onChange={(e) => setActiveCatalogPlugin(e.target.value || null)}
            className="h-8 w-full appearance-none rounded-md border border-line bg-panel px-2 text-xs text-fg outline-none"
          >
            {enabledCatalogs.map((plugin) => (
              <option key={plugin.manifest.id} value={plugin.manifest.id}>
                {plugin.manifest.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="truncate">
            Source{' '}
            <span className="text-fg-2">
              {activeCatalog ? activeCatalog.manifest.name : 'none'}
            </span>
          </p>
        )}
        <p className="num">Queue {queueCount}</p>
      </div>
    </aside>
  );
}
