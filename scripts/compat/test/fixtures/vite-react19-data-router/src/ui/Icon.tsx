const PATHS = {
  folder: "M3 6h6l2 2h10v10H3z",
  gear: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0-5v3m0 12v3M3 12h3m12 0h3",
  spark: "M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z",
} as const;

/** A 16px line icon: the svg and its path are both written here. */
export function Icon({ name, label }: { name: keyof typeof PATHS; label?: string }) {
  return (
    <svg className={`icon icon-${name} inline-block size-4`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" role="img" aria-label={label ?? name}>
      <path d={PATHS[name]} />
    </svg>
  );
}
