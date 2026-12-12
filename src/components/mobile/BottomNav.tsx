import { Home, Library, ListMusic, Search, Settings } from 'lucide-react';
import type { AppTab } from '../../stores/useNavigationStore';

interface BottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  queueCount?: number;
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
  { id: 'queue', label: 'Queue', Icon: ListMusic },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

/** Obsidian warm-charcoal bottom navigation bar with brushed-gold active state and Android safe-area padding. */
export function BottomNav({
  activeTab,
  onSelectTab,
  queueCount = 0,
  downloadCount = 0,
}: BottomNavProps) {
  return (
    <nav
      aria-label="Mobile navigation"
      className="pb-safe border-t border-[rgba(244,241,234,0.08)] bg-[#0E0D0B]"
    >
      <div className="grid grid-cols-5 gap-1 px-1.5 py-1.5">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          const badgeCount =
            id === 'library'
              ? downloadCount
              : id === 'queue'
                ? queueCount
                : 0;

          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-[8px] text-[11px] font-medium transition active:scale-95 ${
                isActive
                  ? 'bg-[#1C1B18] text-[#D4AF6A]'
                  : 'text-[#6D685E] hover:text-[#A09A8E] active:bg-[#131210]'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-3 right-3 top-0 h-[2px] rounded-full bg-[#D4AF6A]"
                />
              )}
              <div className="relative">
                <Icon className="h-[18px] w-[18px]" strokeWidth={1.5} />
                {badgeCount > 0 && (
                  <span className="absolute -right-3 -top-1 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-1 text-[10px] font-medium tabular-nums text-[#D4AF6A]">
                    {badgeCount}
                  </span>
                )}
              </div>
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
