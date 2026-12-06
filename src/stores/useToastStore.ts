import { create } from 'zustand';

export interface ToastItem {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ShowToastOptions {
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

interface ToastStoreState {
  toast: ToastItem | null;
  showToast: (message: string, options?: ShowToastOptions) => void;
  dismissToast: () => void;
}

let nextToastId = 1;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;

function clearDismissTimer(): void {
  if (dismissTimer !== null) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
}

/** Global transient toast notification store supporting one-click Undo actions. */
export const useToastStore = create<ToastStoreState>((set) => ({
  toast: null,

  showToast: (message, options) => {
    clearDismissTimer();
    const id = nextToastId++;
    const duration = options?.durationMs ?? 4000;
    set({
      toast: {
        id,
        message,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
      },
    });
    dismissTimer = setTimeout(() => {
      dismissTimer = null;
      set((state) => (state.toast?.id === id ? { toast: null } : state));
    }, duration);
  },

  dismissToast: () => {
    clearDismissTimer();
    set({ toast: null });
  },
}));
