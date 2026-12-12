import { MonitorOff, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { useRemoteVolumeKeys } from '../../hooks/useRemoteVolumeKeys';
import { RemoteLibrary } from './RemoteLibrary';
import { RemoteNowPlaying } from './RemoteNowPlaying';
import { RemoteQueue } from './RemoteQueue';

/** Full-screen remote mode: Now Playing and Queue of the paired desktop, with disconnected states. */
export function RemoteControlPanel() {
  const status = useRemoteControlStore((s) => s.status);
  const hostName = useRemoteControlStore((s) => s.serverName);
  const error = useRemoteControlStore((s) => s.error);
  const clearError = useRemoteControlStore((s) => s.clearError);
  const nudge = useRemoteControlStore((s) => s.nudge);
  const retry = useRemoteControlStore((s) => s.retry);
  const desktopOffline = useRemoteControlStore((s) => s.desktopOffline);
  const [tab, setTab] = useState<'now' | 'queue' | 'library'>('now');

  // Remote is a foreground feature: retry immediately when the app comes back.
  useEffect(() => {
    const onVisible = () => {
      if (typeof document === 'undefined' || !document.hidden) {
        nudge();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [nudge]);

  const live = status === 'connected';
  useRemoteVolumeKeys(true);
  const offline = !live && (desktopOffline || status === 'closed' || status === 'idle');
  const name = hostName ?? 'your computer';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" className="grid grid-cols-3 border-b border-[rgba(244,241,234,0.08)] bg-[#0E0D0B]">
        {(['now', 'queue', 'library'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`min-h-9 py-2 text-[13px] font-medium transition-colors active:opacity-60 ${
              tab === t ? 'border-b-2 border-[#D4AF6A] text-[#D4AF6A]' : 'text-[#6D685E]'
            }`}
          >
            {t === 'now' ? 'Now Playing' : t === 'queue' ? 'Queue' : 'Library'}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 bg-[#131210] px-4 py-1 text-xs text-[#D96B6B]">
          <span className="min-w-0 truncate">{error}</span>
          <button type="button" onClick={clearError} className="shrink-0 text-[#A09A8E]">
            Dismiss
          </button>
        </div>
      )}

      {!live && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 bg-[#131210] px-4 py-1 text-xs text-[#A09A8E]"
        >
          <span className="flex min-w-0 items-center gap-2">
            {offline ? (
              <MonitorOff className="h-3.5 w-3.5 shrink-0 text-[#D96B6B]" strokeWidth={1.5} />
            ) : (
              <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#D4A359]" strokeWidth={1.5} />
            )}
            <span>
              {offline
                ? `Desktop offline. Open Vesper on ${name} and make sure Remote Control is on.`
                : status === 'reconnecting' || status === 'connecting'
                  ? `Reconnecting to ${name}. Controls resume when it is back.`
                  : 'Not connected. Check that the computer is on, Vesper is running and both are on the same Wi-Fi.'}
            </span>
          </span>
          <button
            type="button"
            onClick={() => void retry()}
            className="shrink-0 rounded-[6px] border border-[rgba(244,241,234,0.08)] px-2 py-1 text-[11px] text-[#F4F1EA] active:bg-[#1C1B18]"
          >
            Retry
          </button>
        </div>
      )}

      <div
        className={`min-h-0 flex-1 transition-opacity ${
          tab === 'now' ? 'overflow-hidden' : 'overflow-y-auto overscroll-contain'
        } ${
          live ? '' : 'pointer-events-none opacity-50'
        }`}
      >
        {tab === 'now' ? <RemoteNowPlaying /> : tab === 'queue' ? <RemoteQueue /> : <RemoteLibrary />}
      </div>
    </div>
  );
}
