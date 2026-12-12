import type { ComponentType } from 'react';

export interface TabBarItem<T extends string> {
  id: T;
  label: string;
  Icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  badge?: number;
}

interface TabBarProps<T extends string> {
  label: string;
  items: ReadonlyArray<TabBarItem<T>>;
  active: T;
  onSelect: (id: T) => void;
}

/** Bottom navigation: icon over label with a gold pill behind the active icon. Used by the remote and the local app. */
export function TabBar<T extends string>({ label, items, active, onSelect }: TabBarProps<T>) {
  return (
    <nav aria-label={label} className="pb-safe shrink-0 border-t border-[rgba(244,241,234,0.08)] bg-[#0E0D0B]">
      <div className="grid px-1 pb-1 pt-1.5" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
        {items.map(({ id, label: text, Icon, badge }) => {
          const on = active === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={on ? 'page' : undefined}
              onClick={() => onSelect(id)}
              className="press flex min-h-[52px] flex-col items-center justify-center gap-0.5"
            >
              <span
                className={`relative flex h-7 w-14 items-center justify-center rounded-full transition-colors ${
                  on ? 'bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]' : 'text-[#6D685E]'
                }`}
                style={{ transitionDuration: 'var(--dur-base)' }}
              >
                <Icon className="h-[22px] w-[22px]" strokeWidth={1.6} />
                {badge !== undefined && badge > 0 && (
                  <span className="absolute -right-0.5 -top-1 min-w-[16px] rounded-full bg-[#D4AF6A] px-1 text-center text-[10px] font-bold leading-4 tabular-nums text-[#14110A]">
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </span>
              <span className={`text-[11px] font-medium ${on ? 'text-[#D4AF6A]' : 'text-[#6D685E]'}`}>{text}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
