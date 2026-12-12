import { Loader2, Smartphone, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isTauriRuntime } from '../../services/tauri';
import { useRemoteStore } from '../../stores/useRemoteStore';
import { useToastStore } from '../../stores/useToastStore';
import { PairPhoneModal } from './PairPhoneModal';

function formatSeen(unixSecs: number | null): string {
  if (!unixSecs) {
    return 'Never connected';
  }
  return `Last seen ${new Date(unixSecs * 1000).toLocaleString()}`;
}

/** Settings > Remote Control (desktop only): enable toggle, status, pairing and paired devices. */
export function RemoteControlSection() {
  const status = useRemoteStore((s) => s.status);
  const devices = useRemoteStore((s) => s.devices);
  const loading = useRemoteStore((s) => s.loading);
  const error = useRemoteStore((s) => s.error);
  const refresh = useRemoteStore((s) => s.refresh);
  const setEnabled = useRemoteStore((s) => s.setEnabled);
  const revokeDevice = useRemoteStore((s) => s.revokeDevice);
  const showToast = useToastStore((s) => s.showToast);
  const [pairOpen, setPairOpen] = useState(false);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!isTauriRuntime()) {
    return null;
  }

  const enabled = status?.enabled ?? false;
  const running = status?.running ?? false;

  return (
    <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
      <div className="flex items-center gap-2">
        <Smartphone className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
        <h2 className="text-base font-semibold text-[#F4F1EA]">Remote Control</h2>
      </div>

      <div className="divide-y divide-[rgba(244,241,234,0.08)]">
        <div className="flex items-center justify-between gap-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-[#F4F1EA]">Control from a phone on this network</p>
            <p className="text-xs text-[#A09A8E]">
              Lets paired phones on your Wi-Fi play, skip, seek and edit the queue. Traffic is not
              encrypted; only enable on networks you trust.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Enable remote control"
            disabled={loading}
            onClick={() => void setEnabled(!enabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition-colors disabled:opacity-60 ${
              enabled
                ? 'border-[rgba(212,175,106,0.5)] bg-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.12)] bg-[#1C1B18]'
            }`}
          >
            <span
              className={`h-4 w-4 rounded-full transition-transform ${
                enabled ? 'translate-x-5 bg-[#0A0A09]' : 'translate-x-0 bg-[#A09A8E]'
              }`}
            />
          </button>
        </div>

        {enabled && (
          <div className="space-y-3 py-3">
            <div className="flex items-center gap-2 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${running ? 'bg-[#6FBF8B]' : 'bg-[#D4A359]'}`}
              />
              <span className="text-[#F4F1EA]">
                {loading ? 'Starting...' : running ? 'Running' : 'Not running'}
              </span>
              {running && status?.port != null && (
                <span className="font-mono text-[#A09A8E]">port {status.port}</span>
              )}
            </div>

            {running && status && status.addresses.length > 0 && (
              <ul className="space-y-1">
                {status.addresses.map((ip) => (
                  <li key={ip} className="font-mono text-xs text-[#A09A8E]">
                    {ip}:{status.port}
                  </li>
                ))}
              </ul>
            )}
            {running && status && status.addresses.length === 0 && (
              <p className="text-xs text-[#D4A359]">
                No LAN address found. Connect to a network to pair a phone.
              </p>
            )}

            <button
              type="button"
              disabled={!running}
              onClick={() => setPairOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(212,175,106,0.5)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E] disabled:opacity-40"
            >
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Pair new phone
            </button>
          </div>
        )}

        {enabled && (
          <div className="space-y-2 pt-3">
            <p className="text-xs font-medium text-[#F4F1EA]">Paired devices</p>
            {devices.length === 0 ? (
              <p className="text-xs text-[#6D685E]">No phones paired yet.</p>
            ) : (
              <ul className="space-y-2">
                {devices.map((d) => (
                  <li
                    key={d.id}
                    className="flex items-center justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-[#F4F1EA]">{d.name}</p>
                      <p className="text-xs text-[#A09A8E]">{formatSeen(d.lastSeen)}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Revoke ${d.name}`}
                      onClick={() =>
                        void revokeDevice(d.id).then(() => showToast(`Revoked ${d.name}`))
                      }
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#D96B6B]"
                    >
                      <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {error && <p className="text-xs text-[#D96B6B]">{error}</p>}

      <PairPhoneModal open={pairOpen} onClose={() => setPairOpen(false)} />
    </section>
  );
}
