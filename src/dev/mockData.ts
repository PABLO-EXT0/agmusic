import type { Track } from '../types';

/** Shared dev-only fixture data for the remote and local previews. */
const HUES: Array<[string, string, string]> = [
  ['#e8a05a', '#8e3b5c', '#2a1a3a'],
  ['#4f8fa8', '#1d3b5c', '#0f1a2e'],
  ['#c9b06a', '#6b5a2a', '#1e1a0e'],
  ['#7fb685', '#2c5a4a', '#0e2420'],
  ['#d96b6b', '#7a2a3c', '#24111a'],
  ['#9a82d0', '#4a3a8a', '#1a1438'],
  ['#e0d6c0', '#8a7f66', '#2e2a22'],
  ['#f08a5d', '#b83b5e', '#3a1530'],
];

export function artFor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [a, b, c] = HUES[h % HUES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset=".6" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const t = (id: string, title: string, artist: string, album: string, secs: number): Track => ({
  id,
  pluginId: 'mock',
  title,
  artists: [artist],
  album,
  durationMs: secs * 1000,
});

export const QUEUE: Track[] = [
  t('t0', 'Last Light Over Water', 'Halden Row', 'Glass Meridian', 201),
  t('t1', 'Neon Cathedral', 'Halden Row', 'Glass Meridian', 223),
  t('t2', 'Salt Flats at Dusk', 'Marrow & Pine', 'Low Season', 238),
  t('t3', 'Paper Lanterns', 'Odessa Vale', 'Embers, Vol. 2', 197),
  t('t4', 'Low Tide Radio', 'The Quiet Hours', 'Static Bloom', 262),
  t('t5', 'Velvet Static', 'Kiln', 'Static Bloom', 214),
  t('t6', 'Northbound', 'Anya Lorne', 'Meridian', 245),
  t('t7', 'Cartographer', 'Glass Meridian', 'Atlas', 231),
  t('t8', 'Harbour Lights', 'Halden Row', 'Low Season', 207),
  t('t9', 'Ashes in Stereo', 'Halden Row', 'Embers, Vol. 2', 219),
];

export const ALBUMS = [
  ['a1', 'Glass Meridian', 'Halden Row'],
  ['a2', 'Low Season', 'Halden Row'],
  ['a3', 'Embers, Vol. 2', 'Halden Row'],
  ['a4', 'Static Bloom', 'The Quiet Hours'],
  ['a5', 'Atlas', 'Glass Meridian'],
  ['a6', 'Meridian', 'Anya Lorne'],
].map(([id, title, artist]) => ({ id, pluginId: 'mock', title, artists: [artist] }));

