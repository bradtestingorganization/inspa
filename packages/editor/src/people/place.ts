/** Where things sit on screen: shared by the pins, their thread and the teammates' selections (pure but for the link). */
import { useEffect, useRef } from "react";
import type { Frame } from "../doc.js";
import { overlayLink } from "../layers/overlayLink.js";
import type { ViewStore } from "../view.js";
import type { PinNote } from "../panels/commands.js";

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
