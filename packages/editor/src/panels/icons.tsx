/** The rail's glyphs (master doc › E01 Editor, E08 Panels): 16 px, 1.5 px strokes in currentColor, as icons.tsx. */
import type { ReactNode } from "react";
import type { PanelId } from "./store.js";

function Svg({ children, round = false }: { children: ReactNode; round?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap={round ? "round" : undefined}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const GLYPHS: Record<PanelId, ReactNode> = {
  screens: (
    <Svg>
      <rect x="2" y="3" width="8" height="6" rx="1" />
      <rect x="6" y="7" width="8" height="6" rx="1" />
    </Svg>
  ),
  flows: (
    <Svg round>
      <circle cx="3.5" cy="4" r="1.5" />
      <circle cx="12.5" cy="12" r="1.5" />
      <path d="M5 4h4.5a2 2 0 012 2v4.5" />
    </Svg>
  ),
  layers: (
    <Svg>
      <path d="M8 2l6 3-6 3-6-3z" />
      <path d="M2 8l6 3 6-3" />
      <path d="M2 11l6 3 6-3" />
    </Svg>
  ),
  library: (
    <Svg>
      <path d="M5 1.8l3.2 3.2L5 8.2 1.8 5z" />
      <path d="M11 1.8l3.2 3.2L11 8.2 7.8 5z" />
      <path d="M5 7.8l3.2 3.2L5 14.2 1.8 11z" />
      <path d="M11 7.8l3.2 3.2L11 14.2 7.8 11z" />
    </Svg>
  ),
  checks: (
    <Svg round>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.5 8.2l1.8 1.8 3.4-3.6" />
    </Svg>
  ),
  comments: (
    <Svg>
      <path d="M2.5 3h11v7.5H7L4 13v-2.5H2.5z" />
    </Svg>
  ),
  decisions: (
    <Svg round>
      <path d="M8 2v12M3 5h10M3 5l-1.5 4h3zM13 5l-1.5 4h3z" />
    </Svg>
  ),
};

export function PanelGlyph({ id }: { id: PanelId }) {
  return <>{GLYPHS[id]}</>;
}

export function SearchGlyph() {
  return (
    <Svg round>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </Svg>
  );
}

export function CloseGlyph() {
  return (
    <Svg round>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Svg>
  );
}
