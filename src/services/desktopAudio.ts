import { isTauriRuntime, setDesktopEq } from './tauri';

const EQ_STORAGE_KEY = 'agmusic_desktop_eq_bands_v1';

export const EQ_BAND_FREQUENCIES = [60, 230, 910, 3600, 14000] as const;
export const EQ_BAND_LABELS = ['60 Hz', '230 Hz', '910 Hz', '3.6 kHz', '14 kHz'] as const;

export type EqPresetName =
  | 'Flat'
  | 'Bass Boost'
  | 'Vocal'
  | 'Treble'
  | 'Rock'
  | 'Electronic';

export const EQ_PRESETS: Record<EqPresetName, number[]> = {
  Flat: [0, 0, 0, 0, 0],
  'Bass Boost': [6, 4, 0, 0, 1],
  Vocal: [-2, 1, 4, 3, 1],
  Treble: [0, 0, 1, 4, 6],
  Rock: [4, 2, -1, 3, 4],
  Electronic: [5, 2, 0, 2, 5],
};

class DesktopAudioBridge {
  private bands: number[] = loadSavedEqBands();
  private initialized = false;

  getEqBands(): number[] {
    return [...this.bands];
  }

  setEqBand(index: number, gainDb: number): number[] {
    if (index < 0 || index >= EQ_BAND_FREQUENCIES.length) {
      return this.getEqBands();
    }
    const clamped = Math.max(-12, Math.min(12, Math.round(gainDb * 2) / 2));
    this.bands[index] = clamped;
    persistEqBands(this.bands);
    this.syncEqToBackend();
    return this.getEqBands();
  }

  applyEqPreset(name: EqPresetName): number[] {
    const preset = EQ_PRESETS[name] ?? EQ_PRESETS.Flat;
    this.bands = [...preset];
    persistEqBands(this.bands);
    this.syncEqToBackend();
    return this.getEqBands();
  }

  async init(): Promise<void> {
    if (this.initialized || typeof window === 'undefined' || !isTauriRuntime()) {
      return;
    }
    if (/android/i.test(navigator.userAgent)) {
      return;
    }
    this.initialized = true;
    this.syncEqToBackend();
  }

  destroy(): void {
    this.initialized = false;
  }

  private syncEqToBackend(): void {
    if (typeof window === 'undefined' || !isTauriRuntime()) {
      return;
    }
    if (/android/i.test(navigator.userAgent)) {
      return;
    }
    void setDesktopEq([...this.bands]).catch(() => undefined);
  }
}

export function loadSavedEqBands(): number[] {
  if (typeof localStorage === 'undefined') {
    return [...EQ_PRESETS.Flat];
  }
  try {
    const raw = localStorage.getItem(EQ_STORAGE_KEY);
    if (!raw) {
      return [...EQ_PRESETS.Flat];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === EQ_BAND_FREQUENCIES.length) {
      return parsed.map((v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(-12, Math.min(12, n)) : 0;
      });
    }
  } catch {
    // Ignore corrupt EQ state in localStorage.
  }
  return [...EQ_PRESETS.Flat];
}

function persistEqBands(bands: number[]): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(bands));
  } catch {
    // Ignore storage quota errors.
  }
}

export const desktopAudioBridge = new DesktopAudioBridge();

export function initDesktopAudioBridge(): Promise<void> {
  return desktopAudioBridge.init();
}
