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

/** The screen a pin belongs to: the live frame on its route, else the first live one. */
export function frameOfNote(frames: readonly Frame[], n: Pick<PinNote, "route">): Frame | undefined {
  const live = frames.filter((f) => !f.draft && f.src);
  return (n.route ? live.find((f) => f.route === n.route) : undefined) ?? (n.route ? undefined : live[0]);
}

/** The page's own source for a note's `src`: the same place, else the first element on its line (an agent often has only the line). */
export function srcOnPage(src: string, srcs: readonly string[] | undefined): string | undefined {
  if (!srcs || srcs.includes(src)) return srcs && src;
  const line = `${/^(.+?:\d+)(?::\d+)?$/.exec(src)?.[1] ?? src}:`;
  return srcs.find((s) => s.startsWith(line));
}

/**
 * The screen point of a pin: the top-right corner of its element's box, or, when the page no longer has the element
 * (`srcs` is the page's list of sources and lacks it), its frame's header: `slot` places several side by side. A page
 * that hasn't said what it has (it rests as a picture until it is worked on) keeps the pin there too, not detached.
 */
export function noteSpot(view: ViewStore, f: Frame, src: string, srcs: readonly string[] | undefined, slot: number, nth = 0): Spot | null {
  const { x, y, zoom } = view.getState().camera;
  const el = overlayLink(view)?.resolve(f.id, srcOnPage(src, srcs) ?? src, nth);
  if (el) return { x: x + (f.x + el.box.x + el.box.width) * zoom, y: y + (f.y + el.box.y) * zoom, detached: false };
  return srcOnPage(src, srcs) ? null : { x: x + f.x * zoom + slot * 28, y: y + f.y * zoom - 4, detached: !!srcs };
}

/** A note about a whole frame or a drawn layer has no source location: its `src` is `frame:<id>` or `layer:<id>`. */
export const frameAnchor = (id: string): string => `frame:${id}`;
/** Whether a note is about a whole page or a drawing, with no line of code behind it. */
export const onCanvas = (n: Pick<PinNote, "src">): boolean => /^(frame|layer):/.test(n.src);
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
    // Another design numbers its frames its own way: the page is the one on the note's route.
    const own = frames.find((x) => x.id === n.src.slice(6));
    const f = own && (!n.route || own.route === n.route) ? own : n.route ? frameOfNote(frames, n) : undefined;
    return f ? { x: x + f.x * zoom, y: y + f.y * zoom, detached: false } : null;
  }
  if (n.src.startsWith("layer:")) {
    const scene = readScene(canvasScene().doc);
    const id = n.src.slice(6);
    if (!scene.layers[id]) return null;
    const o = absOrigin(scene, id);
    return { x: x + o.x * zoom, y: y + o.y * zoom, detached: false };
  }
  // An agent's comment names no page: it goes on the one that has its element.
  const having = n.route ? undefined : frames.find((x) => !x.draft && x.src && srcOnPage(n.src, srcs?.[x.id]));
  const f = having ?? frameOfNote(frames, n);
  return f ? noteSpot(view, f, n.src, srcs?.[f.id], slot, n.nth ?? 0) : null;
}

/** Where a box about a pin goes in `host`: right of the pin, or under it when the right panel is in the way. */
export function besidePin(host: HTMLElement, spot: Pick<Spot, "x" | "y">, w: number, h: number): { x: number; y: number } {
  const right = host.clientWidth - (parseFloat(getComputedStyle(host).getPropertyValue("--ed-insp-cur")) || 0) - w - 20;
  const fits = spot.x + 30 <= right;
  return { x: Math.max(8, Math.min(spot.x + 30, right)), y: Math.max(8, Math.min(spot.y + (fits ? -24 : 8), host.clientHeight - h - 8)) };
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
