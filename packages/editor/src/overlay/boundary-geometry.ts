/**
 * The component boundary (master doc › E06 Overlay, OV-10): ↵ or double-click on a selected component instance enters
 * it, and the edits made inside change the component's file, so every use. Per person and per window, never synced:
 * a small store of its own, next to the overlay store it reads. `inside` is exposed for slice 3's inspector (Applies to,
 * IN-4; Used on, IN-11) and for the overlay's edit commands (OV-6 to OV-9), which read it as their scope.
 *
 * Pure apart from the store, so it is unit tested directly.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ElementRef, OverlayStore } from "./selection.js";

/** The entered instance: where it sits on its frame, and the component whose file the edits inside change. */
export interface Inside {
  frameId: string;
  src: string;
  nth: number;
  box: ElementRef["box"];
  /** The component's name ("InvoiceTable"). */
  name: string;
  /** The component's file: where the instance's own elements are written (its `data-inspa-src` without line and column). */
  file: string;
}

export interface BoundaryState {
  inside: Inside | null;
  /** Enters `e` when it is a component instance; says whether it did. */
  enter: (e: ElementRef) => boolean;
  leave: () => void;
}

export type BoundaryStore = StoreApi<BoundaryState>;

/** `src/InvoiceTable.tsx:12:4` → `src/InvoiceTable.tsx`. */
export function fileOf(src: string): string {
  return src.replace(/:\d+(?::\d+)?$/, "");
}

/** Whether `e` can be entered: a component instance (OV-10). Not in Simple, where ↵ walks to the child. */
export function canEnter(e: ElementRef | undefined, simple = false): e is ElementRef {
  return !!e && e.isComponent && !simple;
}

function contains(outer: ElementRef["box"], inner: ElementRef["box"]): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/**
 * While inside, the keys' walks (↵ ⇧↵ Tab) stay within the instance: an element of another frame, or outside the instance's
 * box, is nothing. The instance itself counts as within.
 */
export function confine(inside: Inside | null, e: ElementRef | null): ElementRef | null {
  if (!inside || !e) return e;
  if (e.frameId !== inside.frameId) return null;
  return contains(inside.box, e.box) ? e : null;
}

/** The chip's words inside (OV-10): "InvoiceTable · inside". */
export function insideChip(inside: Inside): string {
  return `${inside.name} · inside`;
}

/** SY-2: what a screen reader hears on entering and leaving. */
export function boundaryAnnounce(inside: Inside | null, left?: Inside | null): string {
  if (inside) return `Inside ${inside.name}: edits change the component, every use`;
  return left ? `Left ${left.name}` : "";
}

/**
 * The boundary store of one overlay store. It leaves by itself when the selection moves to another frame or is
 * cleared there (a press on the empty canvas): the boundary belongs to what you are working on.
 */
export function createBoundaryStore(overlay: OverlayStore): BoundaryStore {
  const store = createStore<BoundaryState>((set) => ({
    inside: null,
    enter: (e) => {
      if (!e.isComponent) return false;
      set({ inside: { frameId: e.frameId, src: e.src, nth: e.nth, box: e.box, name: e.name, file: fileOf(e.src) } });
      return true;
    },
    leave: () => set((s) => (s.inside ? { inside: null } : s)),
  }));
  overlay.subscribe((o, prev) => {
    if (o.selection === prev.selection) return;
    const inside = store.getState().inside;
    if (!inside) return;
    const first = o.selection[0];
    if (!first || first.frameId !== inside.frameId) store.getState().leave();
  });
  return store;
}

const stores = new WeakMap<OverlayStore, BoundaryStore>();

/** The one boundary store of an overlay store (made on first use), so the layer, its keys and the inspector share it. */
export function boundaryOf(overlay: OverlayStore): BoundaryStore {
  let b = stores.get(overlay);
  if (!b) {
    b = createBoundaryStore(overlay);
    stores.set(overlay, b);
  }
  return b;
}
