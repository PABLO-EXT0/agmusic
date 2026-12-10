import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

interface RemoteQrScannerProps {
  /** Called with the raw text of the first scanned QR code. */
  onScan: (text: string) => void;
  onCancel: () => void;
}

/**
 * QR scanning via the Tauri barcode-scanner plugin (Android/iOS only). The plugin is imported
 * dynamically so desktop/web builds and tests never load it; any failure (denied permission,
 * unsupported platform, cancel) falls back to the manual entry form.
 */
export function RemoteQrScanner({ onScan, onCancel }: RemoteQrScannerProps) {
  const [state, setState] = useState<"starting" | "scanning" | "unavailable">(
    "starting",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (state !== "scanning") {
      return;
    }
    // Windowed scanning draws the camera behind the webview, so the page must be see-through.
    const els = [
      document.documentElement,
      document.body,
      document.getElementById("root"),
    ].filter((el): el is HTMLElement => el !== null);
    const prev = els.map((el) => el.style.background);
    els.forEach((el) => {
      el.style.background = "transparent";
    });
    return () => {
      els.forEach((el, i) => {
        el.style.background = prev[i];
      });
    };
  }, [state]);

  useEffect(() => {
    let cancelled = false;
    let cancel: (() => Promise<void>) | null = null;
    (async () => {
      try {
        const mod = await import("@tauri-apps/plugin-barcode-scanner");
        const perm = await mod.requestPermissions();
        if (perm !== "granted") {
          throw new Error("camera permission denied");
        }
        cancel = mod.cancel;
        if (cancelled) {
          return;
        }
        setState("scanning");
        const result = await mod.scan({
          formats: [mod.Format.QRCode],
          windowed: true,
        });
        if (!cancelled) {
          onScan(result.content);
        }
      } catch (err) {
        console.error("QR scan failed", err);
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
          setState("unavailable");
        }
      }
    })();
    return () => {
      cancelled = true;
      void cancel?.().catch((err) =>
        console.error("QR scan cancel failed", err),
      );
    };
  }, [onScan]);

  return (
    <div className="space-y-3 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-4 text-center text-sm text-[#A09A8E]">
      {state === "starting" && (
        <Loader2
          className="mx-auto h-5 w-5 animate-spin text-[#D4AF6A]"
          strokeWidth={1.5}
        />
      )}
      {state === "scanning" && (
        <p>Point the camera at the QR code on your computer.</p>
      )}
      {state === "unavailable" && (
        <p>
          Camera scanning is unavailable
          {errorMessage ? `: ${errorMessage}` : " or was cancelled"}. Enter the
          details manually instead.
        </p>
      )}
      <button
        type="button"
        onClick={onCancel}
        className="rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 py-2 text-xs font-medium text-[#F4F1EA] active:bg-[#24221E]"
      >
        {state === "unavailable" ? "Enter manually" : "Cancel"}
      </button>
    </div>
  );
}
