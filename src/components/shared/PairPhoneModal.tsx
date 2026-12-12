import { Copy, Loader2, RefreshCw, Smartphone, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState } from 'react';
import { useRemoteStore } from '../../stores/useRemoteStore';
import { useToastStore } from '../../stores/useToastStore';

interface PairPhoneModalProps {
  open: boolean;
  onClose: () => void;
}

function formatCountdown(totalSecs: number): string {
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Formats `ABCD2345` as `ABCD-2345` for readability (the server ignores dashes and case). */
function formatCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** Modal showing a single-use pairing QR code, text fallback code and expiry countdown. */
export function PairPhoneModal({ open, onClose }: PairPhoneModalProps) {
  const pairing = useRemoteStore((s) => s.pairing);
  const expiresAt = useRemoteStore((s) => s.pairingExpiresAt);
  const error = useRemoteStore((s) => s.error);
  const createPairing = useRemoteStore((s) => s.createPairing);
  const clearPairing = useRemoteStore((s) => s.clearPairing);
  const showToast = useToastStore((s) => s.showToast);

  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const generate = useCallback(async () => {
    setCreating(true);
    setQrUrl(null);
    try {
      await createPairing();
    } finally {
      setCreating(false);
    }
  }, [createPairing]);

  useEffect(() => {
    if (open) {
      void generate();
    } else {
      clearPairing();
      setQrUrl(null);
    }
  }, [open, generate, clearPairing]);

  // Render the QR from the backend payload in the frontend.
  useEffect(() => {
    if (!pairing) {
      setQrUrl(null);
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(pairing.payload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 240,
      color: { dark: '#0A0A09', light: '#F4F1EA' },
    })
      .then((url) => {
        if (!cancelled) {
          setQrUrl(url);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrUrl(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pairing]);

  useEffect(() => {
    if (!open || !pairing) {
      return;
    }
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open, pairing]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const remainingSecs = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0;
  const expired = pairing !== null && remainingSecs === 0;

  const handleCopy = async () => {
    if (!pairing) {
      return;
    }
    try {
      await navigator.clipboard.writeText(pairing.code);
      showToast('Pairing code copied');
    } catch {
      showToast('Clipboard copy failed');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pair new phone"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[#0A0A09]/80 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full flex-col overflow-hidden rounded-t-[16px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] sm:max-w-sm sm:rounded-[var(--r-card)]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[rgba(244,241,234,0.08)] px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#D4AF6A]">
              <Smartphone className="h-4 w-4" strokeWidth={1.5} />
            </div>
            <h2 className="text-base font-semibold text-[#F4F1EA]">Pair new phone</h2>
          </div>
          <button
            type="button"
            aria-label="Close pairing dialog"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex flex-col items-center gap-4 px-5 py-5">
          {creating && (
            <div className="flex h-60 w-60 items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-[#A09A8E]" />
            </div>
          )}

          {!creating && error && !pairing && (
            <p className="text-center text-sm text-[#D96B6B]">{error}</p>
          )}

          {!creating && pairing && (
            <>
              <div className={`rounded-full bg-[#D4AF6A] p-1 ${expired ? 'opacity-30' : ''}`}>
                {qrUrl ? (
                  <img src={qrUrl} alt="Pairing QR code" className="h-60 w-60" />
                ) : (
                  <div className="h-60 w-60" />
                )}
              </div>
              <p className="text-center text-xs text-[#A09A8E]">
                Scan with the Vesper app on your phone, or enter the code manually
                {pairing.addresses.length > 0 && (
                  <>
                    {' '}
                    with <span className="font-mono">{pairing.addresses[0]}:{pairing.port}</span>
                  </>
                )}
                .
              </p>
              <div className="flex items-center gap-2">
                <span className="font-mono text-2xl tracking-[0.2em] text-[#F4F1EA]">
                  {formatCode(pairing.code)}
                </span>
                <button
                  type="button"
                  aria-label="Copy pairing code"
                  onClick={() => void handleCopy()}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                >
                  <Copy className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
              <p
                className={`text-xs tabular-nums ${expired ? 'text-[#D96B6B]' : 'text-[#A09A8E]'}`}
              >
                {expired ? 'Code expired' : `Expires in ${formatCountdown(remainingSecs)}`}
              </p>
            </>
          )}

          <button
            type="button"
            disabled={creating}
            onClick={() => void generate()}
            className="inline-flex h-9 items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-4 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-40"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
            Generate new code
          </button>
        </div>
      </div>
    </div>
  );
}
