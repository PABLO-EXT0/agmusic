import { Disc3, Library, ListMusic } from 'lucide-react';

export type RemoteTab = 'now' | 'queue' | 'library';

const ITEMS: Array<{ id: RemoteTab; label: string; Icon: typeof Disc3 }> = [
  { id: 'now', label: 'Now Playing', Icon: Disc3 },
  { id: 'queue', label: 'Queue', Icon: ListMusic },
  { id: 'library', label: 'Library', Icon: Library },
];

/** Bottom navigation of the remote: Now Playing, Queue, Library. */
export function RemoteBottomNav({ tab, onSelect }: { tab: RemoteTab; onSelect: (t: RemoteTab) => void }) {
  return (
    <nav
      aria-label="Remote navigation"
      className="pb-safe shrink-0 border-t border-[rgba(244,241,234,0.08)] bg-[#0E0D0B]"
    >
      <div className="grid grid-cols-3 px-2 pb-1 pt-1.5">
        {ITEMS.map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelect(id)}
              className="press flex min-h-[52px] flex-col items-center justify-center gap-0.5"
            >
              <span
                className={`flex h-7 w-14 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]' : 'text-[#6D685E]'
                }`}
                style={{ transitionDuration: 'var(--dur-base)' }}
              >
                <Icon className="h-[22px] w-[22px]" strokeWidth={1.6} />
              </span>
              <span className={`text-[11px] font-medium ${active ? 'text-[#D4AF6A]' : 'text-[#6D685E]'}`}>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
