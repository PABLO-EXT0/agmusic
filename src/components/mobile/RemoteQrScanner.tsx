import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

interface RemoteQrScannerProps {
  /** Called with the raw text of the first scanned QR code. */
  onScan: (text: string) => void;
  onCancel: () => void;
}

/**
 * Isolated QR scanning component. It uses the Tauri barcode-scanner plugin
 * (`@tauri-apps/plugin-barcode-scanner`) when the app was built with it; the package and the
 * native Android wiring (Rust plugin init, `barcode-scanner:default` capability, CAMERA
 * permission) are NOT part of this build, so today this resolves to the "unavailable" state
 * and the manual entry form is the working path. Enabling it later only requires adding the
 * plugin natively; no other file changes.
 */
export function RemoteQrScanner({ onScan, onCancel }: RemoteQrScannerProps) {
  const [state, setState] = useState<'starting' | 'scanning' | 'unavailable'>('starting');

  useEffect(() => {
    let cancelled = false;
    let cancel: (() => Promise<void>) | null = null;
    (async () => {
      try {
        // Variable specifier keeps the bundler from requiring the optional package.
        const specifier = '@tauri-apps/plugin-barcode-scanner';
        const mod = (await import(/* @vite-ignore */ specifier)) as {
          scan: (o: { windowed?: boolean; formats?: unknown[] }) => Promise<{ content: string }>;
          cancel: () => Promise<void>;
          requestPermissions: () => Promise<string>;
          Format?: { QRCode: unknown };
        };
        const perm = await mod.requestPermissions();
        if (perm !== 'granted') {
          throw new Error('camera permission denied');
        }
        cancel = mod.cancel;
        if (cancelled) {
          return;
        }
        setState('scanning');
        const result = await mod.scan({
          windowed: true,
          formats: mod.Format ? [mod.Format.QRCode] : undefined,
        });
        if (!cancelled) {
          onScan(result.content);
        }
      } catch {
        if (!cancelled) {
          setState('unavailable');
        }
      }
    })();
    return () => {
      cancelled = true;
      void cancel?.().catch(() => {});
    };
  }, [onScan]);

  return (
    <div className="space-y-3 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-4 text-center text-sm text-[#A09A8E]">
      {state === 'starting' && (
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
      )}
      {state === 'scanning' && <p>Point the camera at the QR code on your computer.</p>}
      {state === 'unavailable' && (
        <p>QR scanning is not available in this build. Enter the details manually instead.</p>
      )}
      <button
        type="button"
        onClick={onCancel}
        className="rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 py-2 text-xs font-medium text-[#F4F1EA] active:bg-[#24221E]"
      >
        {state === 'unavailable' ? 'Enter manually' : 'Cancel'}
      </button>
    </div>
  );
}
