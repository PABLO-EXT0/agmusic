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
      <div className="pointer-events-auto flex max-w-md items-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5 text-sm text-fg">
        <span className="truncate">{toast.message}</span>
        {toast.actionLabel && toast.onAction && (
          <button
            type="button"
            onClick={handleAction}
            className="shrink-0 rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent transition/15"
          >
            {toast.actionLabel}
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={dismissToast}
          className="shrink-0 rounded-md p-1 text-muted transition hover:bg-raised hover:text-fg"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
