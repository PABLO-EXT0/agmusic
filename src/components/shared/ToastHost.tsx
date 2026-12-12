import { X } from 'lucide-react';
import { usePlatform } from '../../hooks/usePlatform';
import { useToastStore } from '../../stores/useToastStore';
import { triggerHaptic } from '../../utils/haptics';

/** Floating non-blocking toast pill in Obsidian Warm Charcoal & Gold supporting Undo actions. */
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
      <div className="pointer-events-auto flex max-w-md items-center gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.12)] bg-[#131210] px-4 py-2.5 text-sm text-[#F4F1EA]">
        <span className="truncate">{toast.message}</span>
        {toast.actionLabel && toast.onAction && (
          <button
            type="button"
            onClick={handleAction}
            className="shrink-0 rounded-[6px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-2.5 py-1 text-xs font-semibold text-[#D4AF6A] transition-colors hover:bg-[#24221E]"
          >
            {toast.actionLabel}
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={dismissToast}
          className="shrink-0 rounded-[6px] p-1 text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
