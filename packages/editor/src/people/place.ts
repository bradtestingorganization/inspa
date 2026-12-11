/** Where things sit on screen: shared by the pins, their thread and the teammates' selections (pure but for the link). */
import { useEffect, useRef } from "react";
import type { Frame } from "../doc.js";
import { overlayLink } from "../layers/overlayLink.js";
import type { ViewStore } from "../view.js";
import type { PinNote } from "../panels/commands.js";
import { absOrigin } from "../scene/draw.js";
import { canvasScene } from "../scene/canvasScene.js";
import { readScene } from "../scene/yscene.js";

export interface Spot {
  x: number;
  y: number;
  /** Its element is gone: the pin sits on its frame's header. */
  detached: boolean;
}

/**
 * The route a note made on frame `f` carries, so it comes back onto that frame. A screen's is its route. A draft frame
 * (a take of a screen draft, an explore draft, a one-take draft: DX-3, #1197) has no route in the app, and the takes of
 * one draft share their file, so its note carries the frame's own harness page (`/__inspa/proto/<slug>?take=B`), the
 * page the snapshot shoots for it too.
 */
export function noteRouteOf(f: Pick<Frame, "route" | "src" | "draft">): string {
  if (f.route.startsWith("/") && !f.draft) return f.route;
  if (!f.src) return f.route;
  try {
    const u = new URL(f.src);
    return /^\/__inspa\//.test(u.pathname) ? `${u.pathname}${u.search}` : f.route;
  } catch {
    return f.route;
  }
}

/**
 * The frame a pin belongs to: the frame showing its route (a draft frame by its harness page, `noteRouteOf`; a note
 * made before that carried the draft's file, so the file still matches), else, for a note with no route, the first
 * live screen.
 */
export function frameOfNote(frames: readonly Frame[], n: Pick<PinNote, "route">): Frame | undefined {
  const shown = frames.filter((f) => f.src);
  if (n.route) return shown.find((f) => noteRouteOf(f) === n.route) ?? shown.find((f) => !f.draft && f.route === n.route);
  return shown.find((f) => !f.draft && f.route.startsWith("/"));
}

/**
 * The screen point of a pin: the top-left corner of its element's box, or, when the page no longer has the element
 * (`srcs` is the page's list of sources and lacks it), its frame's header: `slot` places several side by side.
 */
export function noteSpot(view: ViewStore, f: Frame, src: string, srcs: readonly string[] | undefined, slot: number, nth = 0): Spot | null {
  const { x, y, zoom } = view.getState().camera;
  const el = overlayLink(view)?.resolve(f.id, src, nth);
  if (el) return { x: x + (f.x + el.box.x) * zoom, y: y + (f.y + el.box.y) * zoom, detached: false };
  if (srcs && !srcs.includes(src)) return { x: x + f.x * zoom + slot * 28, y: y + f.y * zoom - 4, detached: true };
  return null;
}

/** A note about a whole frame or a drawn layer has no source location: its `src` is `frame:<id>` or `layer:<id>`. */
export const frameAnchor = (id: string): string => `frame:${id}`;
export const layerAnchor = (id: string): string => `layer:${id}`;

/**
 * Where a note's pin goes: `noteSpot` for an element note, the top-left of the frame or the drawn layer for the others
 * (null while that frame or layer is gone). `at` is the note's own `frameOfNote` frame, for element notes.
 */
export function spotOfNote(
  view: ViewStore,
  frames: readonly Frame[],
  n: Pick<PinNote, "src" | "route" | "nth">,
  srcs: Readonly<Record<string, readonly string[]>> | undefined,
  slot: number,
): Spot | null {
  const { x, y, zoom } = view.getState().camera;
  if (n.src.startsWith("frame:")) {
    const f = frames.find((x) => x.id === n.src.slice(6));
    return f ? { x: x + f.x * zoom, y: y + f.y * zoom, detached: false } : null;
  }
  if (n.src.startsWith("layer:")) {
    const scene = readScene(canvasScene().doc);
    const id = n.src.slice(6);
    if (!scene.layers[id]) return null;
    const o = absOrigin(scene, id);
    return { x: x + o.x * zoom, y: y + o.y * zoom, detached: false };
  }
  const f = frameOfNote(frames, n);
  if (!f) return null;
  const spot = noteSpot(view, f, n.src, srcs?.[f.id], slot, n.nth ?? 0);
  // A draft frame whose page the overlay doesn't track yet (an explore draft's harness page) has no element boxes:
  // its notes wait at its top-left corner, on that frame, rather than nowhere.
  if (!spot && !srcs?.[f.id] && noteRouteOf(f) !== f.route) return { x: x + f.x * zoom + slot * 28, y: y + f.y * zoom, detached: false };
  return spot;
}

/** Runs `fn` every animation frame while mounted (the camera and the elements move without React knowing). */
export function useFrameLoop(fn: () => void, on = true): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!on) return;
    let raf = 0;
    const tick = () => {
      ref.current();
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [on]);
}
