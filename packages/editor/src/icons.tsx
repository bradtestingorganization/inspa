/**
 * The islands' icons, as drawn on the E07 board: 16-unit grid, 1.5 stroke, round caps, in `currentColor`.
 */
const base = {
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export function Chevron() {
  return (
    <svg {...base} className="ed-ic">
      <path d="M4.5 6.5L8 10l3.5-3.5" />
    </svg>
  );
}

export function Branch() {
  return (
    <svg {...base} className="ed-ic">
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5v6M11.5 7c0 3-7 2-7 4" />
    </svg>
  );
}

export function HomeGrid() {
  return (
    <svg {...base} className="ed-ic">
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </svg>
  );
}

export function Clock() {
  return (
    <svg {...base} className="ed-ic">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.8V8l2.2 1.4" />
    </svg>
  );
}

export function External() {
  return (
    <svg {...base} className="ed-ic ed-ic--sm" strokeWidth={1.6}>
      <path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v4H2.5V4h4" />
    </svg>
  );
}
