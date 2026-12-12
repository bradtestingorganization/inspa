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
import { ON_EVERY_SCREEN } from "./shell.js";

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
  /** SR-4: part of the app's shell, drawn on every screen (reached by ⌘-click): the chip says "on every screen". */
  shared?: boolean;
  /** #1413 (C07): a shared section of an HTML/CSS project (`site-header`): the chip reads `<site-header>`. */
  section?: string;
}

/** Active "All like this" bloom (V3-03 Stage 3, ⌘⇧A / "Like this · n"): rings all matches while keeping one primary selection. */
export interface LikeAll {
  frameId: string;
  src: string;
  usage?: string;
  count: number;
}

export interface OverlayData {
  hover: ElementRef | null;
  /** The selected elements, the first one primary. */
  selection: readonly ElementRef[];
  /** OV-14: the frames take clicks, typing and scrolling. */
  interact: boolean;
  /** Each live frame's last `inspa:page-srcs` (every `data-inspa-src` on its page), by frame id: Used on reads it (IN-11). */
  srcs: Readonly<Record<string, readonly string[]>>;
  /**
   * SR-3 (#1140): where each live frame landed, by frame id: the path its app last reported (`inspa:route` after a
   * client-side navigation, `inspa:ready` after a load). Differs from the screen's route after Interact or a redirect.
   */
  landed: Readonly<Record<string, string>>;
  /** OV-2: the selected element whose size can't be set (inline, contents, none), as `elementKey`: no handles on it. */
  unsized: string | null;
  /** V3-03 All like this: rings bloom across every match while the primary ring holds one element. */
  likeAll: LikeAll | null;
  /**
   * The one like-this count for the primary selection (#1191, layers/matchingCount.ts likeThisCount, as the selection
   * bar shows it); 0 when unknown or with several selected. The composer's selection chip reads it (V3-08 CM-3, #1310).
   */
  likeCount: number;
}

export interface OverlayState extends OverlayData {
  setHover: (e: ElementRef | null) => void;
  /** Selects `e` alone, or adds or removes it with `add` (⇧-click); null clears. Selects `e`'s frame in the view. */
  select: (e: ElementRef | null, add?: boolean) => void;
  /** Replaces the selection (⌘⇧A, a hot reload finding it again). */
  setSelection: (els: readonly ElementRef[]) => void;
  setInteract: (on: boolean) => void;
  setLikeAll: (like: LikeAll | null) => void;
  setLikeCount: (n: number) => void;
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
    landed: {},
    unsized: null,
    likeAll: null,
    likeCount: 0,
    setHover: (e) => set((s) => (s.hover === e || (s.hover && e && sameElement(s.hover, e) && s.hover.box === e.box) ? s : { hover: e })),
    select: (e, add = false) => {
      if (!e) {
        if (get().selection.length || get().likeAll) set({ selection: [], likeAll: null });
        return;
      }
      const cur = get().selection;
      let next: readonly ElementRef[];
      // A multi-selection stays on one frame: ⇧-click on another frame starts again there.
      if (add && cur.length && cur[0]!.frameId === e.frameId) {
        next = cur.some((c) => sameElement(c, e)) ? cur.filter((c) => !sameElement(c, e)) : [...cur, e];
      } else next = [e];
      set({ selection: next, likeAll: null });
      if (next.length) view.getState().select(e.frameId);
    },
    setSelection: (els) => {
      set({ selection: els, likeAll: null });
      if (els.length) view.getState().select(els[0]!.frameId);
    },
    setInteract: (on) => set((s) => (s.interact === on ? s : { interact: on, hover: on ? null : s.hover, likeAll: on ? null : s.likeAll })),
    setLikeAll: (likeAll) => set({ likeAll }),
    setLikeCount: (likeCount) => set((s) => (s.likeCount === likeCount ? s : { likeCount })),
  }));
  view.subscribe((v, prev) => {
    if (v.selected === prev.selected) return;
    const sel = store.getState().selection;
    if (sel.length && sel[0]!.frameId !== v.selected) store.setState({ selection: [], likeAll: null });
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

/** SR-4: a shell element's chip, "Sidebar · on every screen", so a global edit is a choice. */
export function sharedName(name: string): string {
  return `${name} · ${ON_EVERY_SCREEN}`;
}

/** The chip's words (OV-3, OV-4, V3-03): "◇ StatusPill" for a component, "td" for an element, "StatusPill · 2" for like-this, "2 layers" for multi, "Sidebar · on every screen" for the shell (SR-4). */
export function chipText(sel: readonly ElementRef[], simple = false, likeCount = 0): string {
  const first = sel[0];
  if (!first) return "";
  const name = first.isComponent && !simple ? `◇ ${first.name}` : first.name;
  // V3-03 (#1191 AC2): a multi-selection's tab counts its layers, "2 layers".
  if (sel.length > 1) return `${sel.length} layers`;
  if (likeCount > 1) return `${name} · ${likeCount > 40 ? "40+" : likeCount}`;
  if (first.section) return `<${first.section}>`;
  // SR-4 (master doc › PM-Specs-SR): a shell element's tab reads "Sidebar · on every screen", no ◇, as the bar's tag did
  // before #1191 made this the one tab.
  return first.shared ? sharedName(first.name) : name;
}

export type RingPhase = "entering" | "open" | "closing";

export interface RingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MemberRing {
  id: string;
  rect: RingRect;
}

export interface RingModel {
  state: RingPhase;
  from: RingRect | null;
  to: RingRect;
  count: number;
  members: readonly MemberRing[];
}

export function unionRect(rects: readonly RingRect[]): RingRect {
  const x1 = Math.min(...rects.map((r) => r.x));
  const y1 = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.width));
  const y2 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/**
 * V3-03 T-SEL-03: one ring state transition.
 * First selection enters from null; moving A -> B glides from A to B; clearing transitions to "closing";
 * multi-selection yields one union ring plus one member ring per selected element id.
 */
export function nextRing(prev: RingModel | null, sel: readonly ElementRef[]): RingModel | null {
  if (!sel.length) {
    if (!prev || prev.state === "closing") return prev;
    return { ...prev, state: "closing", from: prev.to, to: prev.to };
  }
  const to = sel.length === 1 ? sel[0]!.box : unionRect(sel.map((e) => e.box));
  const members: MemberRing[] = sel.length > 1 ? sel.map((e) => ({ id: elementKey(e), rect: e.box })) : [];
  if (!prev || prev.state === "closing") {
    return { state: "entering", from: null, to, count: sel.length, members };
  }
  return { state: "open", from: prev.to, to, count: sel.length, members };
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

/** SR-3: the app path a frame's `inspa:route` / `inspa:ready` url names (its pathname and query), or null. */
export function landedPath(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url, "http://frame.invalid");
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

/**
 * SR-3: `landed` without frame `id`'s entry (the same object when it has none). A landed path belongs to the page that
 * reported it: when a frame's page changes (its bridge is rebuilt for a new src, or closed) the old one is forgotten, or
 * a fresh canvas's first "Home /" frame, which lands on /invoices, would read "→ /invoices" once it becomes /customers.
 */
export function forgetLanded(landed: Readonly<Record<string, string>>, id: string): Readonly<Record<string, string>> {
  if (!(id in landed)) return landed;
  const { [id]: _gone, ...rest } = landed;
  return rest;
}

/** SR-3: the frame's landed path when it differs from the screen's route (a trailing slash is the same page). */
export function driftOf(route: string | undefined, landed: string | undefined): string | null {
  if (!route || !landed) return null;
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  const path = landed.split("?")[0]!;
  return norm(path) === norm(route.split("?")[0]!) ? null : path;
}
