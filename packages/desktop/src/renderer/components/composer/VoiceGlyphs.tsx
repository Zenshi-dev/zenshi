/** Zenshi dictation glyph: a rounded capsule mic whose sound arcs open at the base. */
export function VoiceMicGlyph({ className = "h-4 w-4" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={`shrink-0 ${className}`} aria-hidden="true">
      <rect x="5.75" y="1.5" width="4.5" height="8" rx="2.25" fill="currentColor" />
      <path
        d="M3.25 7.75a4.75 4.75 0 0 0 9.5 0M8 12.5v2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Zenshi hands-free glyph: five rounded sound bars that shift on hover. */
export function VoiceBarsGlyph({ className = "h-4 w-4" }: { readonly className?: string }) {
  const bars: readonly (readonly [number, number])[] = [
    [1.6, 4],
    [4.5, 8],
    [7.4, 12],
    [10.3, 7],
    [13.2, 4],
  ];
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      className={`zenshi-voice-glyph shrink-0 ${className}`}
      aria-hidden="true"
    >
      {bars.map(([x, h]) => (
        <rect key={x} x={x} y={8 - h / 2} width="1.5" height={h} rx="0.75" />
      ))}
    </svg>
  );
}
