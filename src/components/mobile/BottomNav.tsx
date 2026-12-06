import { Home, Library, Search, Settings } from 'lucide-react';
import type { AppTab } from '../../stores/useNavigationStore';

interface BottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  enabledPluginCount?: number;
  downloadCount?: number;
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

/** Touch-friendly mobile bottom navigation bar with Android safe-area padding. */
export function BottomNav({
  activeTab,
  onSelectTab,
  enabledPluginCount = 0,
  downloadCount = 0,
}: BottomNavProps) {
  return (
    <nav
      aria-label="Mobile navigation"
      className="pb-safe border-t border-white/10 bg-zinc-950/95 backdrop-blur-md"
    >
      <div className="grid grid-cols-4 gap-1 px-2 py-1.5">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          const badgeCount =
            id === 'library'
              ? downloadCount
              : id === 'settings'
                ? enabledPluginCount
                : 0;

          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium transition ${
                isActive
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-zinc-400 active:bg-zinc-900'
              }`}
            >
              <div className="relative">
                <Icon className="h-5 w-5" />
                {badgeCount > 0 && (
                  <span className="absolute -right-2.5 -top-1 rounded-full bg-emerald-500 px-1.5 text-[10px] font-bold text-zinc-950">
                    {badgeCount}
                  </span>
                )}
              </div>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
