import { useEffect } from 'react';

interface SnackbarProps {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss: () => void;
  durationMs?: number;
}

/** Transient message above the mini-player, with an optional action (Undo). */
export function Snackbar({ message, actionLabel, onAction, onDismiss, durationMs = 5000 }: SnackbarProps) {
  useEffect(() => {
    const t = setTimeout(onDismiss, durationMs);
    return () => clearTimeout(t);
  }, [message, onDismiss, durationMs]);
  return (
    <div
      role="status"
      className="rise pointer-events-auto mx-3 flex min-h-12 items-center justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.14)] bg-[#24221E] px-4 text-sm text-[#F4F1EA] shadow-[var(--shadow-pop)]"
    >
      <span className="min-w-0 truncate">{message}</span>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="shrink-0 py-3 text-sm font-semibold uppercase tracking-wide text-[#D4AF6A] active:opacity-60"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
