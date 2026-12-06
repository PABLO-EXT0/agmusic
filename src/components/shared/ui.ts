/** Shared class recipes so buttons and surfaces look the same everywhere. Radii: controls 8, cards 12. */
const BTN = 'inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors disabled:opacity-40';

export const btnPrimary = `${BTN} bg-accent text-page hover:brightness-110`;
export const btnSecondary = `${BTN} border border-line-strong text-fg hover:bg-hover`;
export const btnGhost = `${BTN} text-fg-2 hover:bg-hover hover:text-fg`;
export const iconBtn =
  'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg';
/** Bordered card surface, no shadow. */
export const card = 'rounded-xl border border-line bg-panel';
/** Standard page container: one max width and one gutter scale for every view. */
export const page = 'mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8';
/** Section heading used above shelves and lists. */
export const sectionTitle = 't-title text-xl text-fg';

/** Percentage fill for the custom range track (see index.css). */
export function rangeFill(value: number, max: number): React.CSSProperties {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return { ['--pct' as string]: `${pct}%` };
}
