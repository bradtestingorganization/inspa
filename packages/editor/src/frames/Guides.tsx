/**
 * Alignment guides on the canvas (OV-13; master doc › E06 Overlay): while a frame is dragged by its header, pink
 * one-pixel lines show the edges and centres it snapped to, and an "80" label on the house gap (the kit's `.k-guide`
 * and `.k-measure.k-readout`, @inspa/kit/overlay.css). They live in the world layer, so they follow the camera with
 * the frames; `--k-px` keeps them one device pixel at any zoom, and the label is scaled back to screen size.
 *
 * The drag stays FrameHeader.tsx's: it asks `useFrameSnap()` for a snapper at the press, passes each move through
 * it, and ends it on every way out. The other frames are read once, at the press, and culled to the ones on screen
 * (SY-6). ⌘ (or Ctrl) held during the move turns snapping off for that move. Guides show in Simple too: they help
 * placing.
 */
import "@inspa/kit/canvas.css";
import "@inspa/kit/overlay.css";
import "./guides.css";
import { useCallback, useContext, useSyncExternalStore } from "react";
import type { Frame } from "../doc.js";
import { EditorContext } from "../stores.js";
import { onScreen, snapFrame, viewRect, type Guide } from "./guides-geometry.js";

const NONE: readonly Guide[] = [];
let shown: readonly Guide[] = NONE;
const listeners = new Set<() => void>();

function show(next: readonly Guide[]) {
  if (next === shown || (!next.length && !shown.length)) return;
  if (next.length === shown.length && next.every((g, i) => same(g, shown[i]!))) return;
  shown = next.length ? next : NONE;
  listeners.forEach((l) => l());
}

/** Shows `guides` from a drag that is not a frame's (the drawn layers' move, WF-2); `[]` clears them. */
export const showGuides = (guides: readonly Guide[]) => show(guides.length ? guides : NONE);

const same = (a: Guide, b: Guide) => a.axis === b.axis && a.at === b.at && a.from === b.from && a.to === b.to && a.gap === b.gap;

export interface FrameSnapper {
  /** The place the pointer asks for, snapped (unless ⌘ or Ctrl is held on this move). */
  move(x: number, y: number, ev: { metaKey: boolean; ctrlKey: boolean }): { x: number; y: number };
  /** Clears the guides: call on every way the drag ends. */
  end(): void;
}

/** Starts snapping one frame's drag. `el` is the frame's element, to find the canvas it is on. */
export function useFrameSnap(): (frame: Frame, el: HTMLElement) => FrameSnapper {
  const ctx = useContext(EditorContext);
  return useCallback(
    (frame: Frame, el: HTMLElement) => {
      if (!ctx) return { move: (x, y) => ({ x, y }), end: () => show(NONE) };
      const camera = ctx.view.getState().camera;
      const canvas = el.closest<HTMLElement>(".ed-canvas");
      const view = canvas ? viewRect(camera, canvas.clientWidth, canvas.clientHeight) : null;
      const all = ctx.doc.getState().frames.filter((o) => o.id !== frame.id);
      const others = view ? onScreen(all, view) : all;
      return {
        move(x, y, ev) {
          const s = snapFrame({ x, y, w: frame.w, h: frame.h }, others, { zoom: camera.zoom, off: ev.metaKey || ev.ctrlKey });
          show(s.guides);
          return { x: s.x, y: s.y };
        },
        end: () => show(NONE),
      };
    },
    [ctx],
  );
}

function useGuides(): readonly Guide[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => shown,
    () => NONE,
  );
}

/** The guides of the drag in progress, if any. Mounted once in the canvas's world layer. */
export function Guides() {
  const guides = useGuides();
  if (!guides.length) return null;
  return (
    <div className="ed-guides" aria-hidden="true" data-testid="editor-guides">
      {guides.map((g) => {
        const key = `${g.axis}:${g.at}:${g.from}:${g.gap ?? ""}`;
        const line = g.axis === "x" ? { left: g.at, top: g.from, height: g.to - g.from } : { left: g.from, top: g.at, width: g.to - g.from };
        return (
          <span key={key}>
            <span
              className={`k-guide ${g.axis === "x" ? "k-guide--v" : "k-guide--h"}`}
              data-testid="editor-guide"
              data-axis={g.axis}
              data-at={g.at}
              data-gap={g.gap}
              style={line}
            />
            {g.gap !== undefined && (
              <span
                className="k-measure k-readout ed-guide-label"
                data-testid="editor-guide-gap"
                style={g.axis === "x" ? { left: g.at, top: (g.from + g.to) / 2 } : { left: (g.from + g.to) / 2, top: g.at }}
              >
                {g.gap}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
