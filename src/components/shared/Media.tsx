import { ArrowLeft, MoreHorizontal, Play } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { btnSecondary, sectionTitle } from './ui';

/** Single card used by every shelf and grid: square art, no frame, text underneath. */
export function MediaCard({
  title,
  subtitle,
  artworkUrl,
  Fallback,
  active = false,
  round = false,
  onOpen,
  onMore,
  moreLabel,
  className = '',
}: {
  title: string;
  subtitle?: string;
  artworkUrl?: string;
  Fallback: ComponentType<{ className?: string; strokeWidth?: number }>;
  active?: boolean;
  round?: boolean;
  onOpen: () => void;
  onMore?: () => void;
  moreLabel?: string;
  className?: string;
}) {
  return (
    <div className={`group relative min-w-0 ${className}`}>
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <div
          className={`relative aspect-square w-full overflow-hidden bg-raised ${
            round ? 'rounded-full' : 'rounded-lg'
          } ${active ? 'ring-1 ring-accent' : 'ring-1 ring-line'}`}
        >
          {artworkUrl ? (
            <img src={artworkUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-muted">
              <Fallback className="h-8 w-8" strokeWidth={1.5} />
            </span>
          )}
          <span className="absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-page opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 max-md:hidden">
            <Play className="h-4 w-4 translate-x-px fill-current" />
          </span>
        </div>
        <p className={`mt-3 truncate text-sm font-medium ${active ? 'text-accent' : 'text-fg'}`}>
          {title}
        </p>
        {subtitle && <p className="mt-0.5 truncate text-xs text-muted">{subtitle}</p>}
      </button>
      {onMore && (
        <button
          type="button"
          aria-label={moreLabel ?? `More options for ${title}`}
          onClick={onMore}
          className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-md bg-page/80 text-fg opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
        >
          <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}

/** Titled horizontal shelf of fixed-width cards that bleeds to the page edge on mobile. */
export function Shelf({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <h2 className={sectionTitle}>{title}</h2>
        {action}
      </div>
      <div className="-mx-4 flex snap-x gap-4 overflow-x-auto px-4 pb-2 md:-mx-8 md:px-8 [&>*]:w-36 [&>*]:shrink-0 [&>*]:snap-start sm:[&>*]:w-40 lg:[&>*]:w-44">
        {children}
      </div>
    </section>
  );
}

/** Back control used on every detail screen. */
export function BackButton({ onClick, label = 'Back' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" onClick={onClick} className={`${btnSecondary} h-9 px-3`}>
      <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
      <span>{label}</span>
    </button>
  );
}

/** Editorial header for album, artist, and playlist screens: large art, display title, actions. */
export function DetailHeader({
  eyebrow,
  title,
  meta,
  art,
  actions,
}: {
  eyebrow: string;
  title: string;
  meta?: ReactNode;
  art: ReactNode;
  actions: ReactNode;
}) {
  return (
    <header className="flex flex-col items-center gap-6 text-center sm:flex-row sm:items-end sm:text-left">
      <div className="h-48 w-48 shrink-0 overflow-hidden rounded-xl bg-raised ring-1 ring-line sm:h-56 sm:w-56 [&>*]:h-full [&>*]:w-full">
        {art}
      </div>
      <div className="min-w-0 flex-1 space-y-4">
        <div className="space-y-2">
          <p className="text-xs text-muted">{eyebrow}</p>
          <h1 className="t-display text-3xl text-fg md:text-5xl">{title}</h1>
          {meta && <p className="num text-sm text-fg-2">{meta}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
          {actions}
        </div>
      </div>
    </header>
  );
}
