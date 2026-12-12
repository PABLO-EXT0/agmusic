interface FilterChipsProps<T extends string> {
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  /** Single scrolling row instead of wrapping (default: wrap, so no page scrolls sideways). */
  scroll?: boolean;
  className?: string;
}

/** Pill filter row (tablist). Gold when selected; shared by Library, Search and the remote. */
export function FilterChips<T extends string>({ label, options, value, onChange, scroll = false, className = '' }: FilterChipsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={`flex gap-2 ${scroll ? '-mx-3 overflow-x-auto px-3 pb-1 pt-[3px] -mt-[3px] no-scrollbar md:mx-0 md:flex-wrap md:overflow-visible md:px-0' : 'flex-wrap'} ${className}`}
    >
      {options.map((o) => {
        const on = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.id)}
            className={`press relative h-[38px] shrink-0 before:absolute before:inset-x-0 before:-inset-y-[3px] before:content-[''] md:before:hidden rounded-full border px-4 text-sm transition-colors md:h-9 md:text-[13px] ${
              on
                ? 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] font-semibold text-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:border-[rgba(244,241,234,0.16)] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
