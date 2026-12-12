/** Art-tinted radial glow behind the top of a screen. The host needs `relative isolate`; color comes from `--art-ambient-rgb`. */
export function AmbientGlow() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-[-30%] top-[-10%] -z-10 h-[62%] opacity-80"
      style={{
        background: 'radial-gradient(55% 60% at 50% 30%, rgba(var(--art-ambient-rgb), 1), transparent 72%)',
        transition: 'opacity var(--dur-slow) var(--ease-vesper)',
      }}
    />
  );
}
