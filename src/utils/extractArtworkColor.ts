const SAMPLE_SIZE = 16;
const HUE_BUCKETS = 12;
const MAX_CACHE_ENTRIES = 128;
const DEFAULT_AMBIENT_RGB = '44, 38, 28';

const ambientCache = new Map<string, string>();

function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const light = (max + min) / 2;

  if (delta === 0) {
    return [0, 0, light];
  }

  const sat = delta / (1 - Math.abs(2 * light - 1));
  let hue = 0;
  if (max === rn) {
    hue = ((gn - bn) / delta) % 6;
  } else if (max === gn) {
    hue = (bn - rn) / delta + 2;
  } else {
    hue = (rn - gn) / delta + 4;
  }

  return [((hue * 60) + 360) % 360, sat, light];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);

  if (sat === 0) {
    const gray = Math.round(light * 255);
    return [gray, gray, gray];
  }

  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;

  let rPrime = 0;
  let gPrime = 0;
  let bPrime = 0;

  if (hue < 60) {
    rPrime = c;
    gPrime = x;
  } else if (hue < 120) {
    rPrime = x;
    gPrime = c;
  } else if (hue < 180) {
    gPrime = c;
    bPrime = x;
  } else if (hue < 240) {
    gPrime = x;
    bPrime = c;
  } else if (hue < 300) {
    rPrime = x;
    bPrime = c;
  } else {
    rPrime = c;
    bPrime = x;
  }

  return [
    Math.round((rPrime + m) * 255),
    Math.round((gPrime + m) * 255),
    Math.round((bPrime + m) * 255),
  ];
}

function toMutedMatteRgb(r: number, g: number, b: number): string {
  const [hue, sat, light] = rgbToHsl(r, g, b);
  // Keep matte, warm, and subdued so it tints the artwork backdrop without neon glow.
  const mutedSat = sat < 0.08 ? 0.12 : clamp(sat * 0.48, 0.16, 0.42);
  const mutedLight = clamp(light * 0.36, 0.14, 0.24);
  const [outR, outG, outB] = hslToRgb(hue, mutedSat, mutedLight);
  return `${outR}, ${outG}, ${outB}`;
}

function fallbackAmbientRgb(seed: string): string {
  const hash = hashString(seed);
  // Bias fallback hues toward warm amber/umber/ochre when artwork cannot be sampled.
  const hue = 24 + (hash % 36);
  const sat = 0.24 + ((hash >>> 8) % 14) / 100;
  const light = 0.16 + ((hash >>> 16) % 6) / 100;
  const [r, g, b] = hslToRgb(hue, sat, light);
  return `${r}, ${g}, ${b}`;
}

interface ColorBucket {
  weight: number;
  rSum: number;
  gSum: number;
  bSum: number;
}

function sampleDominantRgb(img: HTMLImageElement, seed: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return fallbackAmbientRgb(seed);
  }

  let data: Uint8ClampedArray;
  try {
    ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  } catch {
    return fallbackAmbientRgb(seed);
  }

  const buckets: ColorBucket[] = Array.from({ length: HUE_BUCKETS }, () => ({
    weight: 0,
    rSum: 0,
    gSum: 0,
    bSum: 0,
  }));

  let neutralWeight = 0;
  let neutralR = 0;
  let neutralG = 0;
  let neutralB = 0;

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 128) {
      continue;
    }
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (luminance < 0.08 || luminance > 0.92) {
      continue;
    }

    const [hue, sat] = rgbToHsl(r, g, b);
    if (sat < 0.12) {
      neutralWeight += 1;
      neutralR += r;
      neutralG += g;
      neutralB += b;
      continue;
    }

    const bucketIndex = Math.floor(hue / (360 / HUE_BUCKETS)) % HUE_BUCKETS;
    const weight = 0.25 + sat * sat * 1.8;
    const bucket = buckets[bucketIndex];
    bucket.weight += weight;
    bucket.rSum += r * weight;
    bucket.gSum += g * weight;
    bucket.bSum += b * weight;
  }

  const best = buckets
    .filter((b) => b.weight > 0)
    .sort((a, b) => b.weight - a.weight)[0];

  if (best) {
    return toMutedMatteRgb(
      best.rSum / best.weight,
      best.gSum / best.weight,
      best.bSum / best.weight,
    );
  }

  if (neutralWeight > 0) {
    return toMutedMatteRgb(
      neutralR / neutralWeight,
      neutralG / neutralWeight,
      neutralB / neutralWeight,
    );
  }

  return fallbackAmbientRgb(seed);
}

function storeCachedRgb(key: string, rgb: string): void {
  if (ambientCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = ambientCache.keys().next().value;
    if (oldest !== undefined) {
      ambientCache.delete(oldest);
    }
  }
  ambientCache.set(key, rgb);
}

/**
 * Extracts a warm muted dominant RGB triplet (`"r, g, b"`) from album artwork
 * for the `--art-ambient-rgb` matte backdrop behind the active Now Playing artwork.
 */
export async function extractArtworkColor(
  artworkUrl?: string,
  fallbackSeed?: string,
): Promise<string> {
  const seed = fallbackSeed || artworkUrl || 'vesper';
  if (!artworkUrl) {
    return DEFAULT_AMBIENT_RGB;
  }

  const cacheKey = `${artworkUrl}::${seed}`;
  const cached = ambientCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const fallback = fallbackAmbientRgb(seed);
    storeCachedRgb(cacheKey, fallback);
    return fallback;
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const finish = (rgb: string) => {
      storeCachedRgb(cacheKey, rgb);
      resolve(rgb);
    };

    img.onload = () => finish(sampleDominantRgb(img, seed));
    img.onerror = () => finish(fallbackAmbientRgb(seed));
    img.src = artworkUrl;
  });
}

/** Applies the extracted RGB triplet to `:root`'s `--art-ambient-rgb` custom property. */
export function applyArtworkAmbientCssVar(rgb: string): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.documentElement.style.setProperty('--art-ambient-rgb', rgb);
}

/** Evicts the in-memory artwork ambient color cache. */
export function clearArtworkAmbientCache(): void {
  ambientCache.clear();
}
