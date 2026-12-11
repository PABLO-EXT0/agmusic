import { WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { RemoteNowPlaying } from './RemoteNowPlaying';
import { RemotePlaylists } from './RemotePlaylists';
import { RemoteQueue } from './RemoteQueue';

/** Full-screen remote mode: Now Playing, Queue and Playlists of the paired desktop, with disconnected states. */
export function RemoteControlPanel() {
  const status = useRemoteControlStore((s) => s.status);
  const hostName = useRemoteControlStore((s) => s.serverName);
  const error = useRemoteControlStore((s) => s.error);
  const clearError = useRemoteControlStore((s) => s.clearError);
  const nudge = useRemoteControlStore((s) => s.nudge);
  const [tab, setTab] = useState<'now' | 'queue' | 'playlists'>('now');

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

  return (
    <div className="flex min-h-0 flex-col">
      <div role="tablist" className="grid grid-cols-3 border-b border-[rgba(244,241,234,0.08)] bg-[#0E0D0B]">
        {(['now', 'queue', 'playlists'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`py-3 text-sm font-medium ${
              tab === t ? 'border-b-2 border-[#D4AF6A] text-[#D4AF6A]' : 'text-[#6D685E]'
            }`}
          >
            {t === 'now' ? 'Now Playing' : t === 'queue' ? 'Queue' : 'Playlists'}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 bg-[#131210] px-4 py-2 text-xs text-[#D96B6B]">
          <span className="min-w-0 truncate">{error}</span>
          <button type="button" onClick={clearError} className="shrink-0 text-[#A09A8E]">
            Dismiss
          </button>
        </div>
      )}

      {!live && (
        <div className="flex items-center gap-2 bg-[#131210] px-4 py-2 text-xs text-[#A09A8E]">
          <WifiOff className="h-3.5 w-3.5 text-[#D4A359]" strokeWidth={1.5} />
          {status === 'reconnecting' || status === 'connecting'
            ? `Reconnecting to ${hostName ?? 'your computer'}. Controls resume when it is back.`
            : 'Not connected. Check that the computer is on, Vesper is running and both are on the same Wi-Fi.'}
        </div>
      )}

      <div className={live ? '' : 'pointer-events-none opacity-50'}>
        {tab === 'now' ? (
          <RemoteNowPlaying />
        ) : tab === 'queue' ? (
          <RemoteQueue />
        ) : (
          <RemotePlaylists connected={live} />
        )}
      </div>
    </div>
  );
}
