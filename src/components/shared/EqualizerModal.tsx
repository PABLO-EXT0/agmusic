import { Sliders, X } from 'lucide-react';
import { useState } from 'react';
import {
  EQ_BAND_LABELS,
  EQ_PRESETS,
  desktopAudioBridge,
  type EqPresetName,
} from '../../services/desktopAudio';

interface EqualizerModalProps {
  open: boolean;
  onClose: () => void;
}

const PRESET_NAMES = Object.keys(EQ_PRESETS) as EqPresetName[];

/** Interactive 5-band WebAudio Equalizer modal for Linux & Windows desktop playback. */
export function EqualizerModal({ open, onClose }: EqualizerModalProps) {
  const [bands, setBands] = useState<number[]>(() =>
    desktopAudioBridge.getEqBands(),
  );

  if (!open) {
    return null;
  }

  const activePreset = PRESET_NAMES.find((name) =>
    EQ_PRESETS[name].every((v, idx) => Math.abs(v - (bands[idx] ?? 0)) < 0.01),
  );

  const handleSliderChange = (index: number, value: number) => {
    setBands(desktopAudioBridge.setEqBand(index, value));
  };

  const handlePreset = (name: EqPresetName) => {
    setBands(desktopAudioBridge.applyEqPreset(name));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Sliders className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">
                Desktop Equalizer
              </h2>
              <p className="text-xs text-zinc-400">
                5-band live WebAudio EQ saved automatically
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close equalizer"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {PRESET_NAMES.map((preset) => {
            const active = activePreset === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => handlePreset(preset)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'border border-white/10 bg-zinc-950/60 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>

        <div className="mt-5 grid grid-cols-5 gap-3 rounded-xl border border-white/10 bg-zinc-950/60 p-4">
          {EQ_BAND_LABELS.map((label, idx) => {
            const gain = bands[idx] ?? 0;
            return (
              <div key={label} className="flex flex-col items-center gap-2">
                <span className="font-mono text-[11px] font-medium text-emerald-300">
                  {gain > 0 ? `+${gain}` : `${gain}`} dB
                </span>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={gain}
                  aria-label={`${label} gain`}
                  onChange={(e) => handleSliderChange(idx, Number(e.target.value))}
                  className="h-32 w-2 cursor-pointer accent-emerald-500 [writing-mode:vertical-lr] [direction:rtl]"
                />
                <span className="text-[11px] text-zinc-400">{label}</span>
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => handlePreset('Flat')}
            className="rounded-xl border border-white/10 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
          >
            Reset Flat
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
