import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Download,
  Home,
  Library,
  ListMusic,
  Search,
  Settings,
} from 'lucide-react';
import { getUserPlaylistTracks } from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import type { AppTab } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { usePluginStore } from '../../stores/usePluginStore';
import { useToastStore } from '../../stores/useToastStore';
import { toErrorMessage } from '../../stores/utils';
import { VesperMark } from '../shared/VesperMark';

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
  { id: 'queue', label: 'Queue', Icon: ListMusic },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

/** Slim 220px warm-charcoal desktop navigation rail with brushed-gold active bar and compact playlists. */
export function Sidebar({ activeTab, onSelectTab, queueCount }: SidebarProps) {
  const plugins = usePluginStore((s) => s.plugins);
  const activeCatalogPluginId = usePluginStore((s) => s.activeCatalogPluginId);
  const setActiveCatalogPlugin = usePluginStore((s) => s.setActiveCatalogPlugin);

  const downloads = useDownloadStore((s) => s.downloads);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const enqueueMany = usePlayerStore((s) => s.enqueueMany);
  const playNextMany = usePlayerStore((s) => s.playNextMany);
  const showToast = useToastStore((s) => s.showToast);
  const [menu, setMenu] = useState<{
    id: string;
    title: string;
    x: number;
    y: number;
  } | null>(null);

  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!menu) {
      setMenuPos(null);
      return;
    }
    const rect = menuRef.current?.getBoundingClientRect();
    const width = rect?.width || 176;
    const height = rect?.height || 76;
    setMenuPos({
      left: Math.max(0, Math.min(menu.x, window.innerWidth - width)),
      top: Math.max(0, Math.min(menu.y, window.innerHeight - height)),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) {
      return;
    }
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
      }
    };
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const queuePlaylist = async (
    playlistId: string,
    title: string,
    mode: 'enqueue' | 'next',
  ) => {
    setMenu(null);
    try {
      const tracks = await getUserPlaylistTracks(playlistId);
      if (tracks.length === 0) {
        showToast(`"${title}" is empty`);
        return;
      }
      if (mode === 'enqueue') {
        await enqueueMany(tracks);
      } else {
        await playNextMany(tracks);
      }
      showToast(
        `${mode === 'enqueue' ? 'Added to queue' : 'Playing next'}: ${title}`,
      );
    } catch (error) {
      showToast(toErrorMessage(error));
    }
  };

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
    <aside className="flex w-[220px] shrink-0 flex-col border-r border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-4">
      <div className="mb-6 px-2">
        <VesperMark />
      </div>

      <nav aria-label="Primary" className="space-y-1">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex h-9 w-full items-center justify-between rounded-[8px] px-3 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-[#1C1B18] text-[#F4F1EA]'
                  : 'text-[#A09A8E] hover:bg-[#131210] hover:text-[#F4F1EA]'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-[#D4AF6A]"
                />
              )}

              <span className="flex items-center gap-2.5">
                <Icon
                  className={`h-4 w-4 ${isActive ? 'text-[#D4AF6A]' : 'text-[#6D685E]'}`}
                  strokeWidth={1.5}
                />
                <span>{label}</span>
              </span>

              {id === 'library' &&
                (activeDownloadsCount > 0 || completedDownloadsCount > 0) && (
                  <span className="inline-flex items-center gap-1 text-xs tabular-nums text-[#A09A8E]">
                    <Download className="h-3 w-3" strokeWidth={1.5} />
                    {activeDownloadsCount > 0
                      ? activeDownloadsCount
                      : completedDownloadsCount}
                  </span>
                )}

              {id === 'queue' && queueCount > 0 && (
                <span className="text-xs tabular-nums text-[#A09A8E]">
                  {queueCount}
                </span>
              )}

              {id === 'settings' && plugins.length > 0 && (
                <span className="text-xs tabular-nums text-[#6D685E]">
                  {enabledCount}/{plugins.length}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Compact Playlists list */}
      {userPlaylists.length > 0 && (
        <div className="mt-6 min-h-0 flex-1 overflow-y-auto">
          <p className="mb-2 px-3 text-xs font-medium text-[#6D685E]">
            Playlists
          </p>
          <div className="space-y-0.5">
            {userPlaylists.slice(0, 8).map((playlist) => (
              <button
                key={playlist.id}
                type="button"
                onClick={() => onSelectTab('library')}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({
                    id: playlist.id,
                    title: playlist.title,
                    x: event.clientX,
                    y: event.clientY,
                  });
                }}
                className="flex h-8 w-full items-center justify-between gap-2 rounded-[6px] px-3 text-left text-xs text-[#A09A8E] transition-colors hover:bg-[#131210] hover:text-[#F4F1EA]"
              >
                <span className="truncate">{playlist.title}</span>
                <span className="shrink-0 tabular-nums text-[#6D685E]">
                  {playlist.trackCount}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {menu && (
        <div
          ref={menuRef}
          role="menu"
          style={{
            left: menuPos?.left ?? menu.x,
            top: menuPos?.top ?? menu.y,
          }}
          className="fixed z-50 w-44 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-1 shadow-lg"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void queuePlaylist(menu.id, menu.title, 'enqueue')}
            className="flex h-8 w-full items-center rounded-[6px] px-3 text-left text-xs text-[#F4F1EA] hover:bg-[#1C1B18]"
          >
            Add to queue
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void queuePlaylist(menu.id, menu.title, 'next')}
            className="flex h-8 w-full items-center rounded-[6px] px-3 text-left text-xs text-[#F4F1EA] hover:bg-[#1C1B18]"
          >
            Play next
          </button>
        </div>
      )}

      {enabledCatalogs.length > 1 && (
        <div className="mt-4">
          <label
            htmlFor="catalog-select"
            className="mb-1.5 block px-1 text-xs font-medium text-[#6D685E]"
          >
            Catalog source
          </label>
          <select
            id="catalog-select"
            value={activeCatalogPluginId ?? ''}
            onChange={(e) => setActiveCatalogPlugin(e.target.value || null)}
            className="w-full appearance-none rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-2 text-xs text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
          >
            {enabledCatalogs.map((plugin) => (
              <option key={plugin.manifest.id} value={plugin.manifest.id}>
                {plugin.manifest.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="mt-auto pt-4">
        <div className="space-y-2 rounded-[10px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#6D685E]">Catalog</span>
            <span className="truncate font-medium text-[#F4F1EA]">
              {activeCatalog ? activeCatalog.manifest.name : 'None'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#6D685E]">Resolver</span>
            <span className="truncate font-medium text-[#D4AF6A]">
              {defaultResolver ? defaultResolver.manifest.name : 'None'}
            </span>
          </div>
          <div className="flex items-center justify-between border-t border-[rgba(244,241,234,0.08)] pt-2 text-[#6D685E]">
            <span>Queue</span>
            <span className="font-medium tabular-nums text-[#F4F1EA]">
              {queueCount} {queueCount === 1 ? 'track' : 'tracks'}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
