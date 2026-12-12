import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ActionSheetProps {
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Modal action sheet: a bottom sheet on phones, a centered card on wide (desktop) viewports.
 * Closes on backdrop click or Escape and slides up with the shared sheet motion.
 */
export function ActionSheet({ label, onClose, children }: ActionSheetProps) {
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
  // Portal to <body> so a parent stacking context (isolate, overflow) can never put the sheet under the tab bar.
  const sheet = (
    <div className="fixed inset-0 z-[60] flex flex-col justify-end md:items-center md:justify-center md:p-6">
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="scrim absolute inset-0 bg-black/60" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="np-sheet sheet-surface relative max-h-[85%] w-full overflow-y-auto overscroll-contain rounded-t-[var(--r-sheet)] border border-b-0 px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-2 outline-none md:max-w-md md:rounded-[var(--r-card)] md:border md:pt-4"
      >
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-[rgba(244,241,234,0.2)] md:hidden" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}

export const sheetAction =
  'press flex min-h-[52px] w-full items-center gap-4 rounded-[var(--r-row)] px-4 text-left text-base text-[#F4F1EA] transition-colors hover:bg-[#24221E] active:bg-[#24221E] md:min-h-[44px] md:text-sm';

type Tone = 'default' | 'primary' | 'danger';

const TONE: Record<Tone, string> = {
  default: '',
  primary: 'bg-[rgba(212,175,106,0.14)] text-[#D4AF6A] hover:bg-[rgba(212,175,106,0.2)]',
  danger: 'text-[#D96B6B]',
};

interface ActionSheetItemProps {
  icon?: ReactNode;
  label: string;
  tone?: Tone;
  onClick: () => void;
  trailing?: ReactNode;
}

/** One row of an action sheet. */
export function ActionSheetItem({ icon, label, tone = 'default', onClick, trailing }: ActionSheetItemProps) {
  return (
    <button type="button" className={`${sheetAction} ${TONE[tone]}`} onClick={onClick}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </button>
  );
}

interface ActionSheetHeaderProps {
  art?: ReactNode;
  title: string;
  subtitle?: string;
}

/** Sheet header: artwork, title and a secondary line, with a hairline below. */
export function ActionSheetHeader({ art, title, subtitle }: ActionSheetHeaderProps) {
  return (
    <div className="flex items-center gap-4 border-b border-[rgba(244,241,234,0.08)] px-2 pb-3">
      {art}
      <div className="min-w-0">
        <p className="truncate text-base font-semibold text-[#F4F1EA]">{title}</p>
        {subtitle && <p className="truncate text-sm text-[#A09A8E]">{subtitle}</p>}
      </div>
    </div>
  );
}
