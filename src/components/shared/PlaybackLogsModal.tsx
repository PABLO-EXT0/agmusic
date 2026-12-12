import {
  Check,
  Copy,
  RefreshCw,
  ScrollText,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  clearPlaybackLogs,
  getPlaybackLogs,
  isTauriRuntime,
} from '../../services/tauri';
import { useToastStore } from '../../stores/useToastStore';
import { toErrorMessage } from '../../stores/utils';
import type { PlaybackLogEntry } from '../../types';

interface PlaybackLogsModalProps {
  open: boolean;
  onClose: () => void;
}

function formatLogTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '--:--:--';
  }
  const ms = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}:${ss}`;
}

function levelBadgeClass(level: string): string {
  const normalized = level.trim().toLowerCase();
  if (normalized === 'error') {
    return 'border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] text-[#D96B6B]';
  }
  if (normalized === 'warn' || normalized === 'warning') {
    return 'border-[rgba(212,163,89,0.35)] bg-[rgba(212,163,89,0.1)] text-[#D4A359]';
  }
  if (normalized === 'info') {
    return 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]';
  }
  return 'border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#A09A8E]';
}

/** Diagnostic modal displaying structured audio & resolver playback logs with Copy, Refresh, and Clear controls. */
export function PlaybackLogsModal({ open, onClose }: PlaybackLogsModalProps) {
  const inTauri = isTauriRuntime();
  const showToast = useToastStore((s) => s.showToast);

  const [logs, setLogs] = useState<PlaybackLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    if (!inTauri) {
      setLogs([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const entries = await getPlaybackLogs(200);
      setLogs(entries);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [inTauri]);

  useEffect(() => {
    if (!open) {
      return;
    }
    void loadLogs();
  }, [open, loadLogs]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    const handleBack = (event: Event) => {
      if (event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('agmusic:back', handleBack);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('agmusic:back', handleBack);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const handleCopy = async () => {
    const text = logs
      .map(
        (entry) =>
          `[${formatLogTimestamp(entry.timestamp)}] [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}`,
      )
      .join('\n');
    if (!text) {
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        showToast('Playback logs copied');
        setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      showToast('Clipboard copy failed');
    }
  };

  const handleClear = async () => {
    if (!inTauri || clearing) {
      return;
    }
    setClearing(true);
    setError(null);
    try {
      await clearPlaybackLogs();
      setLogs([]);
      showToast('Playback logs cleared');
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setClearing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Playback logs"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[#0A0A09]/80 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pb-safe flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-[16px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] sm:max-w-2xl sm:rounded-[var(--r-card)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[rgba(244,241,234,0.08)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#D4AF6A]">
              <ScrollText className="h-4 w-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-[#F4F1EA]">
                Playback logs
              </h2>
              <p className="text-xs tabular-nums text-[#A09A8E]">
                {logs.length} {logs.length === 1 ? 'entry' : 'entries'}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close playback logs"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Action bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(244,241,234,0.08)] bg-[#131210] px-4 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!inTauri || loading}
              onClick={() => void loadLogs()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              disabled={logs.length === 0}
              onClick={() => void handleCopy()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#7FB685]" strokeWidth={1.5} />
              ) : (
                <Copy className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          <button
            type="button"
            disabled={!inTauri || clearing || logs.length === 0}
            onClick={() => void handleClear()}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-3 text-xs font-medium text-[#D96B6B] transition-colors hover:bg-[rgba(217,107,107,0.18)] disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>Clear</span>
          </button>
        </div>

        {/* Log entries */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="mb-3 rounded-full border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-3.5 py-2.5 text-xs text-[#D96B6B]">
              {error}
            </div>
          )}

          {!inTauri ? (
            <div className="rounded-[var(--r-row)] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-10 text-center text-xs text-[#A09A8E]">
              Playback logs are available in the native Tauri desktop and Android builds
            </div>
          ) : loading && logs.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#A09A8E]">
              Loading playback logs
            </p>
          ) : logs.length === 0 ? (
            <div className="rounded-[var(--r-row)] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-10 text-center">
              <ScrollText className="mx-auto mb-2 h-5 w-5 text-[#6D685E]" strokeWidth={1.5} />
              <p className="text-sm font-medium text-[#F4F1EA]">
                No playback logs recorded
              </p>
              <p className="mt-1 text-xs text-[#6D685E]">
                Stream resolution, audio backend, and fallback events appear here
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {logs.map((entry, idx) => (
                <li
                  key={entry.id ?? `${entry.timestamp}-${idx}`}
                  className="rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] tabular-nums text-[#6D685E]">
                      {formatLogTimestamp(entry.timestamp)}
                    </span>
                    <span
                      className={`rounded-[4px] border px-1.5 py-0.5 text-[10px] font-medium ${levelBadgeClass(entry.level)}`}
                    >
                      {entry.level}
                    </span>
                    <span className="rounded-[4px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[10px] text-[#A09A8E]">
                      {entry.category}
                    </span>
                  </div>
                  <p className="mt-1.5 break-words font-mono text-xs leading-relaxed text-[#F4F1EA]">
                    {entry.message}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
