/** Shimmer placeholders shown instead of "Loading..." text or spinners. Decorative only. */

export function SkeletonRow({ count = 1 }: { count?: number }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-1">
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="flex min-h-[56px] items-center gap-3 rounded-[var(--r-row)] px-2"
          style={{ opacity: Math.max(0.35, 1 - i * 0.12) }}
        >
          <span className="sk h-11 w-11 shrink-0 rounded-[6px]" />
          <span className="min-w-0 flex-1 space-y-2">
            <span className="sk block h-3 w-2/5 rounded-[4px]" />
            <span className="sk block h-2.5 w-1/4 rounded-[4px]" />
          </span>
        </div>
      ))}
    </div>
  );
}

export function SkeletonCard({ count = 1 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-3"
        >
          <span className="sk block aspect-square w-full rounded-[var(--r-row)]" />
          <span className="sk mt-3 block h-3 w-3/4 rounded-[4px]" />
          <span className="sk mt-2 block h-2.5 w-1/2 rounded-[4px]" />
        </div>
      ))}
    </>
  );
}

export function SkeletonHero() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex items-center gap-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4"
    >
      <span className="sk h-24 w-24 shrink-0 rounded-full md:h-32 md:w-32" />
      <span className="min-w-0 flex-1 space-y-3">
        <span className="sk block h-5 w-1/2 rounded-[4px]" />
        <span className="sk block h-3 w-1/3 rounded-[4px]" />
        <span className="sk block h-3 w-1/4 rounded-[4px]" />
      </span>
    </div>
  );
}
