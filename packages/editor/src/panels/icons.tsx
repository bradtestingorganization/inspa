/** The rail's glyphs (master doc › E01 Editor, E08 Panels): 16 px, 1.5 px strokes in currentColor, as icons.tsx. */
import type { ReactNode } from "react";
import { Clock } from "../icons.js";
import type { CanvasId } from "../view.js";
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

const GLYPHS: Record<Exclude<PanelId, "insert"> | CanvasId, ReactNode> = {
  chat: (
    <Svg>
      <path d="M2.5 3h11v7.5H7L4 13v-2.5H2.5z" />
    </Svg>
  ),
  history: <Clock />,
  // A page of notes with a corner to hold it by.
  context: (
    <Svg round>
      <path d="M9.5 2.5H4a.8.8 0 0 0-.8.8v9.400a.8.8 0 0 0 .8.800h8a.8.8 0 0 0 .8-.800V5.800zM9.500 2.500v3.300h3.300M5.800 8.600h4.400M5.800 11h2.800" />
    </Svg>
  ),
  frames: (
    <Svg>
      <rect x="2" y="3" width="8" height="6" rx="1" />
      <rect x="6" y="7" width="8" height="6" rx="1" />
    </Svg>
  ),
  library: (
    <Svg>
      <path d="M8 1.8l2.4 2.4L8 6.6 5.6 4.2zM8 9.4l2.4 2.4L8 14.2l-2.4-2.4zM4.2 5.6l2.4 2.4-2.4 2.4L1.8 8zM11.8 5.6L14.2 8l-2.4 2.4L9.4 8z" />
    </Svg>
  ),
};

export function PanelGlyph({ id }: { id: keyof typeof GLYPHS }) {
  return <>{GLYPHS[id]}</>;
}

export function SettingsGlyph() {
  return (
    <Svg round>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6L5 5M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" />
    </Svg>
  );
}

export function SearchGlyph() {
  return (
    <Svg round>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </Svg>
  );
}
