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

/** Interactive 5-band Equalizer modal in Obsidian Warm Charcoal & Gold. */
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
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Desktop equalizer"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0A0A09]/80 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-[var(--r-card)] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] p-5"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#D4AF6A]">
              <Sliders className="h-4 w-4" strokeWidth={1.5} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Desktop equalizer
              </h2>
              <p className="text-xs text-[#A09A8E]">
                5-band live equalizer saved automatically
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close equalizer"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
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
                className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                    : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>

        <div className="mt-5 grid grid-cols-5 gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4">
          {EQ_BAND_LABELS.map((label, idx) => {
            const gain = bands[idx] ?? 0;
            return (
              <div key={label} className="flex flex-col items-center gap-2">
                <span className="text-[11px] font-medium tabular-nums text-[#D4AF6A]">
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
                  className="h-32 w-2 cursor-pointer accent-[#D4AF6A] [writing-mode:vertical-lr] [direction:rtl]"
                />
                <span className="text-[11px] tabular-nums text-[#A09A8E]">
                  {label}
                </span>
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => handlePreset('Flat')}
            className="rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E]"
          >
            Reset flat
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
