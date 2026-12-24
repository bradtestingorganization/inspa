/** The draw tools' glyphs (E16): 16-unit grid, 1.4 strokes in currentColor, round caps and joins, one family. */
import type { ReactElement } from "react";
import type { DrawTool } from "../view.js";

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const GLYPH: Record<DrawTool | "component", ReactElement> = {
  // A frame: the corner marks of an artboard.
  frame: <path d="M5.5 2v12M10.5 2v12M2 5.5h12M2 10.5h12" {...stroke} />,
  rect: <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" {...stroke} />,
  ellipse: <circle cx="8" cy="8" r="5.5" {...stroke} />,
  arrow: <path d="M3 13L13 3M7.5 3H13v5.5" {...stroke} />,
  line: <path d="M3 13L13 3" {...stroke} />,
  // A broad nib over the line it left.
  highlighter: <path d="M6 9.500l5-6.500 2.500 2-5 6.500zM6 9.500l-1 2.500 3.500-.5M2.500 14h11" {...stroke} />,
  eraser: <path d="M9.500 3l4 4-6 6h-3l-2-2zM6 6.500l4 4M7.500 13h6" {...stroke} />,
  // A freehand squiggle.
  pencil: <path d="M2.5 11.5c1.5-4 3-6 4.2-6 1.6 0 .3 5 2 5s1.8-3.2 4.8-3.2" {...stroke} />,
  text: <path d="M3.5 4.5v-1h9v1M8 3.5v9M6.2 12.5h3.6" {...stroke} />,
  note: <path d="M3 3.5a1 1 0 011-1h8a1 1 0 011 1v6.2L9.7 13.5H4a1 1 0 01-1-1zM13 9.7H10.2a.5.5 0 00-.5.5v3.3" {...stroke} />,
  // Four diamonds, as the Library's own mark.
  component: <path d="M8 1.8l2 2-2 2-2-2zM8 10.200l2 2-2 2-2-2zM3.800 6l2 2-2 2-2-2zM12.200 6l2 2-2 2-2-2z" {...stroke} />,
};

export function DrawIcon({ tool }: { tool: DrawTool | "component" }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      {GLYPH[tool]}
    </svg>
  );
}
