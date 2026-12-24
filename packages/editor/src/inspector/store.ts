/**
 * The inspector store (master doc › E09 Inspector, IN-1, IN-3, IN-12): per person and per window, never synced. It
 * holds whether the person hid it, the open tab (Design, Comments or Code), the inspector's
 * width (296 px, 280 to 420 by dragging its edge) and the scope chip's choice for the frame it was made on. What is
 * selected is not here: that is the overlay store's elements and the view's frame (overlay/selection.ts), and the
 * inspector reads both.
 *
 * It is its own store, joined to the view store the way the overlay store is: switching to Simple, which has no Code
 * tab (IN-12), goes back to Design.
 */
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ViewStore } from "../view.js";
import type { FieldValue } from "./fieldModel.js";
import type { Scope } from "./scope.js";

export type InspectorTab = "design" | "link" | "comments" | "code";

/** IN-1: 296 px, 280 to 420 by dragging. */
export const INSPECTOR_WIDTH = 296;
export const INSPECTOR_MIN = 280;
export const INSPECTOR_MAX = 420;

export const clampWidth = (w: number) => Math.round(Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, w)));

export interface InspectorData {
  /** Hide panel: away until another tool or selection. */
  hidden: boolean;
  tab: InspectorTab;
  width: number;
  /**
   * IN-3: the scope chosen, and the frame and size it was chosen at. On another frame the default applies, and at another
   * size too: "Phone only" must not turn into "Desktop only" when the frame does.
   */
  scope: { frameId: string; scope: Scope; size?: string } | null;
  /** Copy style: the field values of the element copied, by field id, and its name; Paste style writes them. */
  clip: { source: string; values: Record<string, FieldValue> } | null;
  /** The Design tab's More is open; it stays so from one selection to the next. */
  more: boolean;
}

export interface InspectorState extends InspectorData {
  setHidden: (on: boolean) => void;
  setTab: (tab: InspectorTab) => void;
  setWidth: (w: number) => void;
  /** Records the scope chip's choice for `frameId`, made at the breakpoint `size`. */
  setScope: (frameId: string, scope: Scope, size?: string) => void;
  setClip: (clip: InspectorData["clip"]) => void;
  setMore: (on: boolean) => void;
}

export type InspectorStore = StoreApi<InspectorState>;

export function createInspectorStore(view: ViewStore, init: Partial<InspectorData> = {}): InspectorStore {
  const store = createStore<InspectorState>((set) => ({
    hidden: false,
    tab: "design",
    width: INSPECTOR_WIDTH,
    scope: null,
    clip: null,
    more: false,
    ...init,
    setHidden: (on) => set((s) => (s.hidden === on ? s : { hidden: on })),
    setTab: (tab) => set((s) => (s.tab === tab ? s : { tab })),
    setWidth: (w) => set((s) => (s.width === clampWidth(w) ? s : { width: clampWidth(w) })),
    setScope: (frameId, scope, size) => set({ scope: { frameId, scope, ...(size ? { size } : {}) } }),
    setClip: (clip) => set({ clip }),
    setMore: (on) => set((s) => (s.more === on ? s : { more: on })),
  }));
  view.subscribe((v, prev) => {
    if (v.depth !== prev.depth && v.depth === "draft") store.getState().setTab("design");
  });
  return store;
}

/** The scope chip's choice on `frameId` at the breakpoint `size`, or null when none was made there (the default applies). */
export function chosenScope(s: InspectorData, frameId: string | null, size?: string): Scope | null {
  if (!frameId || s.scope?.frameId !== frameId) return null;
  return size && s.scope.size && s.scope.size !== size ? null : s.scope.scope;
}

export const InspectorContext = createContext<InspectorStore | null>(null);

function useInspectorStore(): InspectorStore {
  const store = useContext(InspectorContext);
  if (!store) throw new Error("@inspa/editor: no <Editor> above the inspector");
  return store;
}

/** A slice of the inspector store. */
export function useInspector<U>(selector: (s: InspectorState) => U): U {
  return useStore(useInspectorStore(), selector);
}

/** The inspector store itself, to set it from handlers without subscribing. */
export function useInspectorApi(): InspectorStore {
  return useInspectorStore();
}
