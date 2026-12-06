import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { usePlayerStore } from '../stores/usePlayerStore';
import type { Track } from '../types';
import { isTauriRuntime, reportDesktopAudioState } from './tauri';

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

interface DesktopAudioCommand {
  action:
    | 'load'
    | 'pause'
    | 'resume'
    | 'seek'
    | 'setVolume'
    | 'setSpeed'
    | 'setNormalization'
    | 'stop';
  url?: string;
  mimeType?: string;
  positionMs?: number;
  volume?: number;
  speed?: number;
  normalization?: boolean;
  track?: Track;
}

class DesktopAudioBridge {
  private audio: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private filters: BiquadFilterNode[] = [];
  private compressor: DynamicsCompressorNode | null = null;
  private gainNode: GainNode | null = null;
  private normalizationEnabled = false;
  private bands: number[] = loadSavedEqBands();
  private lastReportAt = 0;
  private unlisten: UnlistenFn | null = null;
  private initialized = false;
  private mediaSessionWired = false;

  getEqBands(): number[] {
    return [...this.bands];
  }

  setEqBand(index: number, gainDb: number): number[] {
    if (index < 0 || index >= EQ_BAND_FREQUENCIES.length) {
      return this.getEqBands();
    }
    const clamped = Math.max(-12, Math.min(12, Math.round(gainDb * 2) / 2));
    this.bands[index] = clamped;
    if (this.filters[index]) {
      this.filters[index].gain.value = clamped;
    }
    persistEqBands(this.bands);
    return this.getEqBands();
  }

  applyEqPreset(name: EqPresetName): number[] {
    const preset = EQ_PRESETS[name] ?? EQ_PRESETS.Flat;
    this.bands = [...preset];
    this.bands.forEach((gain, idx) => {
      if (this.filters[idx]) {
        this.filters[idx].gain.value = gain;
      }
    });
    persistEqBands(this.bands);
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
    this.ensureAudioElement();
    this.wireMediaSession();

    this.unlisten = await listen<DesktopAudioCommand>('desktop-audio://command', (event) => {
      void this.handleCommand(event.payload);
    });
  }

  destroy(): void {
    this.unlisten?.();
    this.unlisten = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.initialized = false;
  }

  private ensureAudioElement(): HTMLAudioElement {
    if (this.audio) {
      return this.audio;
    }

    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';

    audio.addEventListener('timeupdate', () => {
      const now = Date.now();
      if (now - this.lastReportAt >= 400) {
        this.lastReportAt = now;
        this.pushSnapshot(false);
      }
    });

    for (const evt of ['loadedmetadata', 'play', 'pause', 'seeked'] as const) {
      audio.addEventListener(evt, () => {
        this.pushSnapshot(false);
      });
    }

    audio.addEventListener('ended', () => {
      this.pushSnapshot(true);
    });

    this.audio = audio;
    return audio;
  }

  private ensureAudioGraph(): void {
    const audio = this.ensureAudioElement();
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      return;
    }

    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(audio);

      const filters = EQ_BAND_FREQUENCIES.map((freq, idx) => {
        const filter = ctx.createBiquadFilter();
        filter.type =
          idx === 0
            ? 'lowshelf'
            : idx === EQ_BAND_FREQUENCIES.length - 1
              ? 'highshelf'
              : 'peaking';
        filter.frequency.value = freq;
        filter.Q.value = 1.0;
        filter.gain.value = this.bands[idx] ?? 0;
        return filter;
      });

      const compressor = ctx.createDynamicsCompressor();
      this.applyCompressorState(compressor, this.normalizationEnabled);

      const gain = ctx.createGain();
      gain.gain.value = audio.volume;

      let prev: AudioNode = source;
      for (const filter of filters) {
        prev.connect(filter);
        prev = filter;
      }
      prev.connect(compressor);
      compressor.connect(gain);
      gain.connect(ctx.destination);

      this.ctx = ctx;
      this.filters = filters;
      this.compressor = compressor;
      this.gainNode = gain;
    } catch {
      // Fall back to direct <audio> output if WebAudio initialization is unsupported.
    }
  }

  private applyCompressorState(comp: DynamicsCompressorNode, enabled: boolean): void {
    if (enabled) {
      comp.threshold.value = -20;
      comp.knee.value = 24;
      comp.ratio.value = 6;
      comp.attack.value = 0.005;
      comp.release.value = 0.25;
    } else {
      comp.threshold.value = 0;
      comp.knee.value = 0;
      comp.ratio.value = 1;
      comp.attack.value = 0.003;
      comp.release.value = 0.25;
    }
  }

  private pushSnapshot(ended: boolean): void {
    const audio = this.audio;
    if (!audio) {
      return;
    }
    const positionMs = Number.isFinite(audio.currentTime)
      ? Math.max(0, Math.round(audio.currentTime * 1000))
      : 0;
    const durationMs =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.round(audio.duration * 1000)
        : 0;
    const isPlaying = !audio.paused && !audio.ended && !ended;

    this.updateMediaSessionPosition(positionMs, durationMs, audio.playbackRate);
    void reportDesktopAudioState(positionMs, durationMs, isPlaying, ended).catch(() => undefined);
  }

  private async handleCommand(cmd: DesktopAudioCommand): Promise<void> {
    const audio = this.ensureAudioElement();

    switch (cmd.action) {
      case 'load': {
        this.ensureAudioGraph();
        if (typeof cmd.volume === 'number') {
          const v = Math.max(0, Math.min(1, cmd.volume));
          audio.volume = v;
          if (this.gainNode) {
            this.gainNode.gain.value = 1;
          }
        }
        if (typeof cmd.speed === 'number') {
          audio.playbackRate = Math.max(0.5, Math.min(2, cmd.speed));
        }
        if (typeof cmd.normalization === 'boolean') {
          this.normalizationEnabled = cmd.normalization;
          if (this.compressor) {
            this.applyCompressorState(this.compressor, cmd.normalization);
          }
        }
        if (cmd.track) {
          this.updateMediaSessionMetadata(cmd.track);
        }
        if (cmd.url) {
          audio.src = cmd.url;
          audio.currentTime = (cmd.positionMs ?? 0) / 1000;
          try {
            await audio.play();
          } catch {
            // Autoplay might defer until next user gesture; play action resumes cleanly.
          }
        }
        break;
      }
      case 'pause':
        audio.pause();
        this.pushSnapshot(false);
        break;
      case 'resume':
        this.ensureAudioGraph();
        try {
          await audio.play();
        } catch {
          // Ignore rejected play promise when element is not yet buffered.
        }
        this.pushSnapshot(false);
        break;
      case 'seek':
        if (typeof cmd.positionMs === 'number' && Number.isFinite(cmd.positionMs)) {
          audio.currentTime = Math.max(0, cmd.positionMs / 1000);
          this.pushSnapshot(false);
        }
        break;
      case 'setVolume':
        if (typeof cmd.volume === 'number') {
          audio.volume = Math.max(0, Math.min(1, cmd.volume));
        }
        break;
      case 'setSpeed':
        if (typeof cmd.speed === 'number') {
          audio.playbackRate = Math.max(0.5, Math.min(2, cmd.speed));
        }
        break;
      case 'setNormalization':
        if (typeof cmd.normalization === 'boolean') {
          this.normalizationEnabled = cmd.normalization;
          if (this.compressor) {
            this.applyCompressorState(this.compressor, cmd.normalization);
          }
        }
        break;
      case 'stop':
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        void reportDesktopAudioState(0, 0, false, false).catch(() => undefined);
        break;
    }
  }

  private wireMediaSession(): void {
    if (this.mediaSessionWired || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    this.mediaSessionWired = true;
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler('play', () => {
        void usePlayerStore.getState().togglePlayPause();
      });
      ms.setActionHandler('pause', () => {
        void usePlayerStore.getState().togglePlayPause();
      });
      ms.setActionHandler('nexttrack', () => {
        void usePlayerStore.getState().next();
      });
      ms.setActionHandler('previoustrack', () => {
        void usePlayerStore.getState().prev();
      });
      ms.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') {
          void usePlayerStore.getState().seek(Math.max(0, Math.round(details.seekTime * 1000)));
        }
      });
    } catch {
      // Some WebKit builds restrict specific MediaSession actions.
    }
  }

  private updateMediaSessionMetadata(track: Track): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artists.join(', '),
      album: track.album ?? '',
      artwork: track.artworkUrl ? [{ src: track.artworkUrl }] : [],
    });
  }

  private updateMediaSessionPosition(positionMs: number, durationMs: number, rate: number): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    if (typeof ms.setPositionState === 'function' && durationMs > 0) {
      try {
        ms.setPositionState({
          duration: durationMs / 1000,
          playbackRate: rate > 0 ? rate : 1,
          position: Math.min(positionMs / 1000, durationMs / 1000),
        });
      } catch {
        // Ignore invalid position state reports.
      }
    }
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
