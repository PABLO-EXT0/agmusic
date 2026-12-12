import { Disc3, Library, ListMusic } from 'lucide-react';
import { TabBar } from '../shared/TabBar';

export type RemoteTab = 'now' | 'queue' | 'library';

const ITEMS = [
  { id: 'now' as const, label: 'Now Playing', Icon: Disc3 },
  { id: 'queue' as const, label: 'Queue', Icon: ListMusic },
  { id: 'library' as const, label: 'Library', Icon: Library },
];

/** Bottom navigation of the remote: Now Playing, Queue, Library. */
export function RemoteBottomNav({ tab, onSelect }: { tab: RemoteTab; onSelect: (t: RemoteTab) => void }) {
  return <TabBar label="Remote navigation" items={ITEMS} active={tab} onSelect={onSelect} />;
}
