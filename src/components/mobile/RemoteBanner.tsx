import { Loader2, Monitor, Smartphone, WifiOff } from 'lucide-react';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';

/** Shows the paired desktop connection state and switches between phone playback and remote control. */
export function RemoteBanner() {
  const activeHostId = useRemoteControlStore((s) => s.activeHostId);
  const hosts = useRemoteControlStore((s) => s.hosts);
  const mode = useRemoteControlStore((s) => s.mode);
  const status = useRemoteControlStore((s) => s.status);
  const serverName = useRemoteControlStore((s) => s.serverName);
  const setMode = useRemoteControlStore((s) => s.setMode);
  const retry = useRemoteControlStore((s) => s.retry);
  const desktopOffline = useRemoteControlStore((s) => s.desktopOffline);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const host = hosts.find((h) => h.id === activeHostId);
  if (!host) {
    return null;
  }
  const pc = serverName ?? host.name;
  const connected = status === 'connected';
  const trying = status === 'connecting' || status === 'reconnecting';
  if (status === 'unauthorized') {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(217,107,107,0.4)] bg-[#131210] px-4 py-1 text-xs text-[#F4F1EA]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#D96B6B]" strokeWidth={1.5} />
          <span>Re-pair needed: {pc} no longer accepts this phone.</span>
        </span>
        <button
          type="button"
          onClick={() => {
            setMode('phone');
            setActiveTab('settings');
          }}
          className="rounded-[6px] bg-[#F4F1EA] px-2 py-1 text-[11px] font-semibold text-[#0A0A09] active:bg-[#EAE5DA]"
        >
          Re-pair
        </button>
      </div>
    );
  }
  if (mode === 'phone' && !connected) {
    return null;
  }

  return (
    <div
      role="status"
      className="flex flex-nowrap items-center justify-between gap-2 border-b border-[rgba(212,175,106,0.3)] bg-[#131210] px-4 py-1 text-xs text-[#F4F1EA]"
    >
      <span className="flex min-w-0 items-center gap-2">
        {connected ? (
          <Monitor className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
        ) : trying ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D4A359]" strokeWidth={1.5} />
        ) : (
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#D96B6B]" strokeWidth={1.5} />
        )}
        <span className={connected ? 'sr-only truncate min-[400px]:not-sr-only' : 'truncate'}>
          {connected
            ? `Connected to ${pc}`
            : trying
              ? `Reconnecting to ${pc}...`
              : desktopOffline
                ? `${pc} is offline`
                : `Disconnected from ${pc}`}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {!connected && !trying && (
          <button
            type="button"
            onClick={() => void retry()}
            className="rounded-[6px] border border-[rgba(244,241,234,0.08)] px-2 py-0.5 text-[11px] text-[#A09A8E] active:bg-[#1C1B18]"
          >
            Retry
          </button>
        )}
        <span
          role="group"
          aria-label="Playback target"
          className="flex min-w-0 overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)]"
        >
          <button
            type="button"
            aria-pressed={mode === 'phone'}
            onClick={() => setMode('phone')}
            className={`flex min-w-0 items-center gap-1 px-2 py-0.5 text-[11px] ${
              mode === 'phone' ? 'bg-[#1C1B18] text-[#D4AF6A]' : 'text-[#A09A8E]'
            }`}
          >
            <Smartphone className="h-3 w-3" strokeWidth={1.5} />
            <span className="truncate">This phone</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === 'remote'}
            onClick={() => setMode('remote')}
            className={`flex min-w-0 items-center gap-1 px-2 py-0.5 text-[11px] ${
              mode === 'remote' ? 'bg-[#1C1B18] text-[#D4AF6A]' : 'text-[#A09A8E]'
            }`}
          >
            <Monitor className="h-3 w-3" strokeWidth={1.5} />
            <span className="max-w-[8.5rem] truncate">Control {pc}</span>
          </button>
        </span>
      </span>
    </div>
  );
}
