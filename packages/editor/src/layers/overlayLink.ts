/**
 * How the Layers panel (in the rail) reaches the overlay store (under the canvas) of the same editor window: the
 * overlay layer links its store, and a way to find an element's box, to the window's view store; the panel looks it
 * up by the view store it already has. A WeakMap, so a window's link goes with its stores.
 */
import type { SharedSection } from "../doc.js";
import type { ElementRef, OverlayStore } from "../overlay/selection.js";
import type { ViewStore } from "../view.js";

export interface OverlayLink {
  store: OverlayStore;
  /** The element written at `src` (the `nth` of them) on `frameId`, with its box, or null until the frame's boxes came. */
  resolve: (frameId: string, src: string, nth: number) => ElementRef | null;
  /** Every stamped element on `frameId` matching any `file` / `src` (for run skeletons and landing ripples). */
  boxesFor?: (frameId: string, sources: readonly string[]) => ElementRef[];
  /** #1413 (C07): the root of `section`'s first use on `frameId`, selected as the section, or null until it drew. */
  sectionRef?: (frameId: string, section: SharedSection) => ElementRef | null;
  /** Called whenever a frame paints / reloads (`inspa:ready`, `inspa:hot-update`, `load`). */
  onFramePaint?: (fn: (frameId: string) => void) => () => void;
}

const links = new WeakMap<ViewStore, OverlayLink>();
const waiting = new WeakMap<ViewStore, Set<() => void>>();

/** Links `link` to `view`; returns the unlink. */
export function linkOverlay(view: ViewStore, link: OverlayLink): () => void {
  links.set(view, link);
  for (const fn of waiting.get(view) ?? []) fn();
  return () => {
    if (links.get(view) === link) links.delete(view);
    for (const fn of waiting.get(view) ?? []) fn();
  };
}

export function overlayLink(view: ViewStore): OverlayLink | null {
  return links.get(view) ?? null;
}

/** Calls `fn` whenever the link for `view` changes. */
export function onOverlayLink(view: ViewStore, fn: () => void): () => void {
  let set = waiting.get(view);
  if (!set) waiting.set(view, (set = new Set()));
  set.add(fn);
  return () => set!.delete(fn);
}
