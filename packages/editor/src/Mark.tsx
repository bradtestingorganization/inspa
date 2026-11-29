/**
 * The inspa mark at island size (brand/inspa-mark-small.svg, the cut for 16 to 32 px), drawn in the tokens so it
 * follows the theme: the ink frame behind, the blue selection with its four handles, and the spiral. While an agent
 * works, and only then, the spiral takes the spark colours and turns once every 2.4 s around 47.5% 47.5%
 * (docs/polish.md, "Agent working"); reduced motion keeps it still. The colours and the turn live in editor.css.
 */
export function Mark({ working }: { working: boolean }) {
  return (
    <svg className="ed-mark" viewBox="14.5 14.5 75 75" aria-hidden="true" data-working={working ? "" : undefined}>
      <defs>
        <linearGradient id="ed-mark-spark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="ed-mark-stop1" />
          <stop offset="0.5" className="ed-mark-stop2" />
          <stop offset="1" className="ed-mark-stop3" />
        </linearGradient>
      </defs>
      <path className="ed-mark-back" d="M78 30H86V86H30V78" fill="none" strokeWidth="5" strokeLinecap="square" />
      <rect className="ed-mark-sel" x="22" y="22" width="56" height="56" fill="none" strokeWidth="5" />
      {[17.3, 73.3].flatMap((x) =>
        [17.3, 73.3].map((y) => <rect key={`${x}-${y}`} className="ed-mark-handle" x={x} y={y} width="9.4" height="9.4" rx="1.2" strokeWidth="3.6" />),
      )}
      <path className="ed-mark-spiral" d="M34.5 53.3A15.5 15.5 0 0 1 65.5 53.3A8.9 8.9 0 0 1 47.7 53.3" fill="none" strokeWidth="6.2" strokeLinecap="round" />
    </svg>
  );
}
