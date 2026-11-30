/**
 * The overlay store (master doc › E06 Overlay, OV-1 to OV-4, OV-14): per person and per window, never synced. It holds
 * the hovered element, the selected elements (each by frame and source location, so a selection can be found again
 * after a hot reload), and whether Interact mode is on. It is its own store, not the view store: the frame selection
 * stays in `view.selected`, and selecting an element selects its frame there too.
 */
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ViewStore } from "../view.js";

/** An element on a frame, in the frame's viewport CSS px. */
export interface ElementRef {
  frameId: string;
  /** Its `data-inspa-src`: where it is written. */
  src: string;
  /** Which of the elements written at `src` it is (list items share a source), in document order. */
  nth: number;
  box: { x: number; y: number; width: number; height: number };
  /** As the code names it: the component for an instance, else the tag. */
  name: string;
  isComponent: boolean;
  /** Its `data-inspa-usage`, when the page stamps one: where the instance is used (IN-5 Props reads it). */
  usage?: string;
}

export interface OverlayData {
  hover: ElementRef | null;
  /** The selected elements, the first one primary. */
  selection: readonly ElementRef[];
  /** OV-14: the frames take clicks, typing and scrolling. */
  interact: boolean;
  /** Each live frame's last `inspa:page-srcs` (every `data-inspa-src` on its page), by frame id: Used on reads it (IN-11). */
  srcs: Readonly<Record<string, readonly string[]>>;
  /** OV-2: the selected element whose size can't be set (inline, contents, none), as `elementKey`: no handles on it. */
  unsized: string | null;
}

export interface OverlayState extends OverlayData {
  setHover: (e: ElementRef | null) => void;
  /** Selects `e` alone, or adds or removes it with `add` (⇧-click); null clears. Selects `e`'s frame in the view. */
  select: (e: ElementRef | null, add?: boolean) => void;
  /** Replaces the selection (⌘⇧A, a hot reload finding it again). */
  setSelection: (els: readonly ElementRef[]) => void;
  setInteract: (on: boolean) => void;
}

export type OverlayStore = StoreApi<OverlayState>;

/** One element's key: its frame, its source and which of the elements written there it is. */
export const elementKey = (e: Pick<ElementRef, "frameId" | "src" | "nth">): string => `${e.frameId}|${e.src}|${e.nth}`;

export function sameElement(a: ElementRef, b: ElementRef): boolean {
  return a.frameId === b.frameId && a.src === b.src && a.nth === b.nth;
}

/**
 * The overlay store of one editor window, joined to its view store: an element's frame is selected with it, and
 * when the view's frame selection moves elsewhere (a press on another frame, the empty canvas, Escape) the element
 * selection goes with it.
 */
export function createOverlayStore(view: ViewStore): OverlayStore {
  const store = createStore<OverlayState>((set, get) => ({
    hover: null,
    selection: [],
    interact: false,
    srcs: {},
    unsized: null,
    setHover: (e) => set((s) => (s.hover === e || (s.hover && e && sameElement(s.hover, e) && s.hover.box === e.box) ? s : { hover: e })),
    select: (e, add = false) => {
      if (!e) {
        if (get().selection.length) set({ selection: [] });
        return;
      }
      const cur = get().selection;
      let next: readonly ElementRef[];
      // A multi-selection stays on one frame: ⇧-click on another frame starts again there.
      if (add && cur.length && cur[0]!.frameId === e.frameId) {
        next = cur.some((c) => sameElement(c, e)) ? cur.filter((c) => !sameElement(c, e)) : [...cur, e];
      } else next = [e];
      set({ selection: next });
      if (next.length) view.getState().select(e.frameId);
    },
    setSelection: (els) => {
      set({ selection: els });
      if (els.length) view.getState().select(els[0]!.frameId);
    },
    setInteract: (on) => set((s) => (s.interact === on ? s : { interact: on, hover: on ? null : s.hover })),
  }));
  view.subscribe((v, prev) => {
    if (v.selected === prev.selected) return;
    const sel = store.getState().selection;
    if (sel.length && sel[0]!.frameId !== v.selected) store.setState({ selection: [] });
  });
  return store;
}

export const OverlayContext = createContext<OverlayStore | null>(null);

/** A slice of the overlay store, for chrome under `<OverlayLayer>` (the chip, the banner). */
export function useOverlay<U>(selector: (s: OverlayState) => U): U {
  const store = useContext(OverlayContext);
  if (!store) throw new Error("@inspa/editor: no <OverlayLayer> above this component");
  return useStore(store, selector);
}

/** The chip's words (OV-3, OV-4): "◇ StatusPill" for a component, "td" for an element, "2 · StatusPill" for several. */
export function chipText(sel: readonly ElementRef[], simple = false): string {
  const first = sel[0];
  if (!first) return "";
  const name = first.isComponent && !simple ? `◇ ${first.name}` : first.name;
  return sel.length > 1 ? `${sel.length} · ${first.name}` : name;
}

/**
 * SY-2: what a screen reader hears when the selection changes ("StatusPill, component, on Invoices, md, light. 3 like
 * this."). `likeThis` is how many elements on the frame are written where the primary is (what ⌘⇧A selects, itself
 * included); it is said only when there are others. `frame` is the frame's size and theme (announce.ts `frameWords`),
 * said after its name.
 */
export function announceText(sel: readonly ElementRef[], frameName: string | undefined, likeThis = 0, frame: readonly string[] = []): string {
  const first = sel[0];
  if (!first) return "Selection cleared";
  const what = first.isComponent ? `${first.name}, component` : first.name;
  const on = frameName ? `, on ${[frameName, ...frame].join(", ")}` : "";
  const base = sel.length > 1 ? `${sel.length} selected: ${what}${on}` : `${what}${on}`;
  return likeThis > 1 ? `${base}. ${likeThis} like this.` : base;
}

const handled = new WeakSet<Event>();

/** The overlay took this press (it selected an element): the canvas leaves it alone. */
export function markHandled(e: Event): void {
  handled.add(e);
}

export function overlayHandled(e: Event): boolean {
  return handled.has(e);
}
