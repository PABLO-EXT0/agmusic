import { Home, Library, Search, Settings } from 'lucide-react';
import type { AppTab } from '../../stores/useNavigationStore';

interface BottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  enabledPluginCount?: number;
  downloadCount?: number;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; Icon: typeof Home }> = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'search', label: 'Search', Icon: Search },
  { id: 'library', label: 'Library', Icon: Library },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

/** Mobile bottom navigation: icon + label, a 2px accent rule marks the active tab. */
export function BottomNav({ activeTab, onSelectTab, downloadCount = 0 }: BottomNavProps) {
  return (
    <nav aria-label="Mobile navigation" className="pb-safe border-t border-line bg-page">
      <div className="grid grid-cols-4">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelectTab(id)}
              className={`relative flex h-14 flex-col items-center justify-center gap-1 text-[11px] ${
                active ? 'text-fg' : 'text-muted'
              }`}
            >
              {active && (
                <span className="absolute inset-x-6 top-0 h-0.5 rounded-b-full bg-accent" />
              )}
              <span className="relative">
                <Icon className={`h-5 w-5 ${active ? 'text-accent' : ''}`} strokeWidth={1.5} />
                {id === 'library' && downloadCount > 0 && (
                  <span className="num absolute -right-3 -top-1 text-[10px] text-muted">
                    {downloadCount}
                  </span>
                )}
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
