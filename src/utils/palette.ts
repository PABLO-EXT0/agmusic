/** Ambient primary/secondary RGB color pair extracted from track artwork. */
export interface ExtractedPalette {
  primary: string;
  secondary: string;
}

const SAMPLE_SIZE = 16;
const HUE_BUCKETS = 12;
const MAX_CACHE_ENTRIES = 128;

const paletteCache = new Map<string, ExtractedPalette>();

function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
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

function formatRgb(r: number, g: number, b: number): string {
  return `rgb(${clamp(Math.round(r), 0, 255)}, ${clamp(Math.round(g), 0, 255)}, ${clamp(Math.round(b), 0, 255)})`;
}

function toDarkAmbientRgb(
  r: number,
  g: number,
  b: number,
  minLightness: number,
  maxLightness: number,
): string {
  const [hue, sat, light] = rgbToHsl(r, g, b);
  const ambientSat = sat < 0.08 ? sat : clamp(sat * 0.85, 0.28, 0.72);
  const ambientLight = clamp(light * 0.45, minLightness, maxLightness);
  const [outR, outG, outB] = hslToRgb(hue, ambientSat, ambientLight);
  return formatRgb(outR, outG, outB);
}

function buildFallbackPalette(seed: string): ExtractedPalette {
  const hash = hashString(seed);
  const hue1 = hash % 360;
  const hueShift = 30 + ((hash >>> 8) % 50);
  const hue2 = (hue1 + hueShift) % 360;
  const sat1 = 0.48 + (((hash >>> 16) % 20) / 100);
  const sat2 = 0.42 + (((hash >>> 24) % 18) / 100);

  const [r1, g1, b1] = hslToRgb(hue1, sat1, 0.22);
  const [r2, g2, b2] = hslToRgb(hue2, sat2, 0.12);

  return {
    primary: formatRgb(r1, g1, b1),
    secondary: formatRgb(r2, g2, b2),
  };
}

interface ColorBucket {
  weight: number;
  rSum: number;
  gSum: number;
  bSum: number;
}

function sampleImagePalette(img: HTMLImageElement, seed: string): ExtractedPalette {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return buildFallbackPalette(seed);
  }

  let data: Uint8ClampedArray;
  try {
    ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  } catch {
    return buildFallbackPalette(seed);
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

    // Avoid near-black and near-white extremes that wash out ambient gradients.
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
    const weight = 0.25 + sat * sat * 2.0;
    const bucket = buckets[bucketIndex];
    bucket.weight += weight;
    bucket.rSum += r * weight;
    bucket.gSum += g * weight;
    bucket.bSum += b * weight;
  }

  const ranked = buckets
    .map((bucket, idx) => ({ bucket, idx }))
    .filter((entry) => entry.bucket.weight > 0)
    .sort((a, b) => b.bucket.weight - a.bucket.weight);

  if (ranked.length === 0) {
    if (neutralWeight > 0) {
      const avgR = neutralR / neutralWeight;
      const avgG = neutralG / neutralWeight;
      const avgB = neutralB / neutralWeight;
      return {
        primary: toDarkAmbientRgb(avgR, avgG, avgB, 0.16, 0.24),
        secondary: toDarkAmbientRgb(avgR, avgG, avgB, 0.08, 0.14),
      };
    }
    return buildFallbackPalette(seed);
  }

  const primaryEntry = ranked[0];
  const pBucket = primaryEntry.bucket;
  const pR = pBucket.rSum / pBucket.weight;
  const pG = pBucket.gSum / pBucket.weight;
  const pB = pBucket.bSum / pBucket.weight;

  // Prefer a secondary hue bucket at least 2 steps away for gradient depth.
  const secondaryEntry =
    ranked.find((entry) => {
      const distance = Math.abs(entry.idx - primaryEntry.idx);
      const circularDistance = Math.min(distance, HUE_BUCKETS - distance);
      return circularDistance >= 2;
    }) ?? ranked[1];

  const primary = toDarkAmbientRgb(pR, pG, pB, 0.18, 0.28);

  if (secondaryEntry) {
    const sBucket = secondaryEntry.bucket;
    const sR = sBucket.rSum / sBucket.weight;
    const sG = sBucket.gSum / sBucket.weight;
    const sB = sBucket.bSum / sBucket.weight;
    return {
      primary,
      secondary: toDarkAmbientRgb(sR, sG, sB, 0.09, 0.16),
    };
  }

  const [pHue, pSat] = rgbToHsl(pR, pG, pB);
  const [sR, sG, sB] = hslToRgb((pHue + 35) % 360, clamp(pSat * 0.75, 0.24, 0.6), 0.11);
  return {
    primary,
    secondary: formatRgb(sR, sG, sB),
  };
}

function cachePalette(key: string, palette: ExtractedPalette): void {
  if (paletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = paletteCache.keys().next().value;
    if (oldestKey !== undefined) {
      paletteCache.delete(oldestKey);
    }
  }
  paletteCache.set(key, palette);
}

/**
 * Extracts soft dark-ambient primary and secondary RGB colors from an artwork URL.
 * Falls back deterministically from `fallbackSeed ?? artworkUrl ?? 'agmusic'` on CORS,
 * load failure, missing artwork, or non-DOM environments.
 */
export async function extractDominantColors(
  artworkUrl?: string,
  fallbackSeed?: string,
): Promise<ExtractedPalette> {
  const seed = fallbackSeed || artworkUrl || 'agmusic';
  const cacheKey = artworkUrl ? `${artworkUrl}::${seed}` : `seed::${seed}`;

  const cached = paletteCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  if (!artworkUrl || typeof document === 'undefined' || typeof Image === 'undefined') {
    const fallback = buildFallbackPalette(seed);
    cachePalette(cacheKey, fallback);
    return fallback;
  }

  return new Promise<ExtractedPalette>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const finish = (palette: ExtractedPalette) => {
      cachePalette(cacheKey, palette);
      resolve(palette);
    };

    img.onload = () => {
      finish(sampleImagePalette(img, seed));
    };

    img.onerror = () => {
      finish(buildFallbackPalette(seed));
    };

    img.src = artworkUrl;
  });
}
