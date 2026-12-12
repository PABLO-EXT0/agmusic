import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

interface RemoteSheetProps {
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** Bottom sheet with a dimmed backdrop. Closes on backdrop tap or Escape; slides up with the shared sheet motion. */
export function RemoteSheet({ label, onClose, children }: RemoteSheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end">
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="np-sheet pb-safe relative max-h-[85%] overflow-y-auto overscroll-contain rounded-t-[28px] border border-b-0 border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-4 pb-4 pt-2 outline-none"
      >
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-[rgba(244,241,234,0.2)]" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}

export const sheetAction =
  'press flex min-h-[52px] w-full items-center gap-4 rounded-[14px] px-4 text-left text-base text-[#F4F1EA] active:bg-[#24221E]';
