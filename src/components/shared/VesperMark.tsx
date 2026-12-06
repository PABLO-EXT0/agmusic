interface VesperMarkProps {
  showWordmark?: boolean;
  size?: number;
  className?: string;
}

/** Crisp geometric SVG Vesper brushed-gold mark and optional wordmark. */
export function VesperMark({
  showWordmark = true,
  size = 24,
  className = '',
}: VesperMarkProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="1.5"
          y="1.5"
          width="21"
          height="21"
          rx="5"
          fill="#131210"
          stroke="rgba(212, 175, 106, 0.42)"
          strokeWidth="1.25"
        />
        <path
          d="M7 7.5L12 16.5L17 7.5"
          stroke="#D4AF6A"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="7.5" r="1.25" fill="#F4F1EA" />
      </svg>
      {showWordmark && (
        <span className="text-[17px] font-semibold leading-none tracking-[-0.01em] text-[#F4F1EA]">
          Vesper
        </span>
      )}
    </span>
  );
}
