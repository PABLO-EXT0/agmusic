import { Home, Library, ListMusic, Search, Settings } from 'lucide-react';
import type { AppTab } from '../../stores/useNavigationStore';
import { TabBar } from '../shared/TabBar';

interface BottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  queueCount?: number;
  downloadCount?: number;
}

/** Phone bottom navigation (same TabBar as the remote): Home, Search, Library, Queue, Settings. */
export function BottomNav({ activeTab, onSelectTab, queueCount = 0, downloadCount = 0 }: BottomNavProps) {
  const items = [
    { id: 'home' as const, label: 'Home', Icon: Home },
    { id: 'search' as const, label: 'Search', Icon: Search },
    { id: 'library' as const, label: 'Library', Icon: Library, badge: downloadCount },
    { id: 'queue' as const, label: 'Queue', Icon: ListMusic, badge: queueCount },
    { id: 'settings' as const, label: 'Settings', Icon: Settings },
  ];
  return <TabBar label="Mobile navigation" items={items} active={activeTab} onSelect={onSelectTab} />;
}
