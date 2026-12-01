/** The draw tools' glyphs (E16): 16-unit grid, 1.4 strokes in currentColor, round caps and joins, one family. */
import type { ReactElement } from "react";
import type { DrawTool } from "../view.js";

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const GLYPH: Record<DrawTool | "draw", ReactElement> = {
  // A pointer arrow, filled: pick and move.
  move: <path d="M4 2.5l8 5.2-3.6.8 2 3.9-1.6.8-2-3.9L4 11.6z" fill="currentColor" stroke="currentColor" strokeWidth={0.8} strokeLinejoin="round" />,
  // A frame: the corner marks of an artboard.
  frame: <path d="M5.5 2v12M10.5 2v12M2 5.5h12M2 10.5h12" {...stroke} />,
  rect: <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" {...stroke} />,
  ellipse: <circle cx="8" cy="8" r="5.5" {...stroke} />,
  // A line with its two ends.
  line: (
    <g {...stroke}>
      <path d="M4.2 11.8L11.8 4.2" />
      <circle cx="3.5" cy="12.5" r="1.1" />
      <circle cx="12.5" cy="3.5" r="1.1" />
    </g>
  ),
  arrow: <path d="M3 13L13 3M7.5 3H13v5.5" {...stroke} />,
  // A freehand squiggle.
  pencil: <path d="M2.5 11.5c1.5-4 3-6 4.2-6 1.6 0 .3 5 2 5s1.8-3.2 4.8-3.2" {...stroke} />,
  text: <path d="M3.5 4.5v-1h9v1M8 3.5v9M6.2 12.5h3.6" {...stroke} />,
  note: <path d="M3 3.5a1 1 0 011-1h8a1 1 0 011 1v6.2L9.7 13.5H4a1 1 0 01-1-1zM13 9.7H10.2a.5.5 0 00-.5.5v3.3" {...stroke} />,
  // A pen nib: the Draw tool itself.
  draw: <path d="M3 13l.8-3.2L10.4 3.2a1.6 1.6 0 012.3 2.3L6.1 12.1zM9.3 4.3l2.4 2.4" {...stroke} />,
};

export function DrawIcon({ tool }: { tool: DrawTool | "draw" }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      {GLYPH[tool]}
    </svg>
  );
}
