import { X } from 'lucide-react';
import { usePlatform } from '../../hooks/usePlatform';
import { useToastStore } from '../../stores/useToastStore';
import { triggerHaptic } from '../../utils/haptics';

/** Floating non-blocking toast pill supporting quick status confirmations and Undo actions. */
export function ToastHost() {
  const { isMobileLayout } = usePlatform();
  const toast = useToastStore((s) => s.toast);
  const dismissToast = useToastStore((s) => s.dismissToast);

  if (!toast) {
    return null;
  }

  function handleAction() {
    if (!toast?.onAction) {
      return;
    }
    triggerHaptic('light');
    toast.onAction();
    dismissToast();
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed z-50 flex justify-center px-4 ${
        isMobileLayout ? 'inset-x-0 bottom-36' : 'right-6 bottom-24'
      }`}
    >
      <div className="pointer-events-auto flex max-w-md items-center gap-3 rounded-xl border border-zinc-700 bg-zinc-900/95 px-4 py-2.5 text-sm text-zinc-100 shadow-2xl backdrop-blur">
        <span className="truncate">{toast.message}</span>
        {toast.actionLabel && toast.onAction && (
          <button
            type="button"
            onClick={handleAction}
            className="shrink-0 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/30"
          >
            {toast.actionLabel}
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={dismissToast}
          className="shrink-0 rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
