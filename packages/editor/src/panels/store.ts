/**
 * The panel store (master doc › E08 Panels, PN-1 and PN-2): which rail panel is open and how wide the panel frame is.
 * Per person and per window, never synced. It is its own store, not the view store (as the overlay store is,
 * overlay/selection.ts), joined to the view store: when the depth turns Simple, a panel Simple doesn't show closes.
 *
 * The width is remembered per person in this browser's storage, best effort: a private window or blocked storage
 * just starts at 248 px next time (V3-06 › Anatomy: 248 by default, 220 to 360, a soft detent at 248).
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Depth } from "../session.js";
import type { ViewStore } from "../view.js";
import type { ScreenFilter } from "./screens.js";

/**
 * The rail's six panels, in rail order (V3-06; Flows is FR-14, drawn on E05; Decisions is PN-10). Comments is a Cloud
 * extension (Decisions, 30 Nov): it lives in the extension's rail slot, never here.
 */
export type PanelId = "screens" | "flows" | "layers" | "library" | "checks" | "decisions";

export interface PanelDef {
  id: PanelId;
  /** Its name in Pro. */
  label: string;
  /** Its name in Simple, when it differs (SY-3: Screens are Pages). */
  simpleLabel?: string;
  /** ⌘1 to ⌘6 (SY-1). */
  key: 1 | 2 | 3 | 4 | 5 | 6;
}

export const PANELS: readonly PanelDef[] = Object.freeze([
  { id: "screens", label: "Screens", simpleLabel: "Pages", key: 1 },
  { id: "flows", label: "Flows", key: 2 },
  { id: "layers", label: "Layers", key: 3 },
  { id: "library", label: "Library", key: 4 },
  { id: "checks", label: "Checks", key: 5 },
  { id: "decisions", label: "Decisions", key: 6 },
]);

/**
 * The panels a draft shows (E08, "Simple: Rail shows Screens (as Pages), Library and Comments"). E14 SY-3 also lists
 * Decisions for Simple; the two boards disagree, and this follows E08 and the ticket (#546) until the master doc
 * settles it. Flows (#881) is in Simple too: before it had its own tab it was a section of Pages, which Simple shows,
 * and E08's Simple line predates the tab. Layers too (#722): Decisions › "Files, not modes" (29 Nov) says a draft
 * shows "frames, layers, the Library and the wireframe kit", and MODE-Drafts says "Layers: shown: designers expect
 * layers in every file", later than E08's line. One place to change.
 */
export const SIMPLE_PANELS: ReadonlySet<PanelId> = new Set<PanelId>(["screens", "flows", "layers", "library", "decisions"]);

/** The rail's buttons at `depth`, in rail order. */
export function panelsFor(depth: Depth): readonly PanelDef[] {
  return depth === "draft" ? PANELS.filter((p) => SIMPLE_PANELS.has(p.id)) : PANELS;
}

export function shownAt(id: PanelId, depth: Depth): boolean {
  return depth !== "draft" || SIMPLE_PANELS.has(id);
}

export function panelLabel(p: PanelDef, depth: Depth): string {
  return depth === "draft" && p.simpleLabel ? p.simpleLabel : p.label;
}

export function panelDef(id: PanelId): PanelDef {
  return PANELS.find((p) => p.id === id)!;
}

/** V3-06 › Anatomy: 248 px, 220 to 360 by dragging the edge. */
export const PANEL_WIDTH = 248;
export const PANEL_MIN = 220;
export const PANEL_MAX = 360;
/** Let go within this many px of 248 and the panel glides to 248 (MO-LS-14). */
export const PANEL_DETENT = 8;

export function clampWidth(w: number): number {
  if (!Number.isFinite(w)) return PANEL_WIDTH;
  return Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, w)));
}

/** The width a drag ends at: clamped, and 248 when it is within the detent. */
export function snapWidth(w: number): number {
  const c = clampWidth(w);
  return Math.abs(c - PANEL_WIDTH) <= PANEL_DETENT ? PANEL_WIDTH : c;
}

export const WIDTH_KEY = "inspa.editor.panelWidth";

type Storage2 = Pick<Storage, "getItem" | "setItem">;

function storageOr(storage?: Storage2 | null): Storage2 | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The width this person left the panel at, or 248 (never resized here, storage blocked, or a bad value). */
export function loadWidth(storage?: Storage2 | null): number {
  try {
    const raw = storageOr(storage)?.getItem(WIDTH_KEY);
    if (!raw) return PANEL_WIDTH;
    const n = Number(raw);
    return Number.isFinite(n) ? clampWidth(n) : PANEL_WIDTH;
  } catch {
    return PANEL_WIDTH;
  }
}

export function saveWidth(w: number, storage?: Storage2 | null): void {
  try {
    storageOr(storage)?.setItem(WIDTH_KEY, String(clampWidth(w)));
  } catch {
    // Private window or storage full: the width just isn't remembered.
  }
}

export interface PanelData {
  /** The open panel, or null: one at a time. */
  open: PanelId | null;
  /** The panel frame's width in px, 220 to 360. */
  width: number;
  /** The Screens panel's filter (PN-3), kept while the panel is closed: Drafts also decides what the canvas shows. */
  screensFilter: ScreenFilter;
  /**
   * The panel the fold order put away (V3-12, 1024 to 1279: the inspector opened), brought back when the inspector
   * closes. Null when nothing is folded; `open` is null while it is.
   */
  folded: PanelId | null;
}

export interface PanelState extends PanelData {
  /** Opens `id`, or closes it when it is the one open. A panel the depth hides never opens. */
  toggle: (id: PanelId) => void;
  /** Opens `id` (closing any other), or closes everything with null. */
  setOpen: (id: PanelId | null) => void;
  /** `\`: closes whichever is open. */
  close: () => void;
  /** Sets the width (clamped) and remembers it. */
  setWidth: (w: number) => void;
  setScreensFilter: (f: ScreenFilter) => void;
  /** The fold order (layout/foldOrder.ts) sets what shows and what it folded; the person's own toggles clear the fold. */
  setFold: (open: PanelId | null, folded: PanelId | null) => void;
}

export type PanelStore = StoreApi<PanelState>;

export interface PanelStoreOptions {
  /** Where the width is remembered; by default this browser's localStorage. */
  storage?: Storage2 | null;
}

/** The panel store of one editor window, joined to its view store. */
export function createPanelStore(view: ViewStore, opts: PanelStoreOptions = {}): PanelStore {
  const depth = () => view.getState().depth;
  const store = createStore<PanelState>((set) => ({
    open: null,
    width: loadWidth(opts.storage),
    screensFilter: "all",
    folded: null,
    toggle: (id) => set((s) => (s.open === id ? { open: null, folded: null } : shownAt(id, depth()) ? { open: id, folded: null } : s)),
    setOpen: (id) => set((s) => (s.open === id || (id && !shownAt(id, depth())) ? s : { open: id, folded: null })),
    close: () => set((s) => (s.open === null && s.folded === null ? s : { open: null, folded: null })),
    setFold: (open, folded) => set((s) => (s.open === open && s.folded === folded ? s : { open: open && shownAt(open, depth()) ? open : null, folded })),
    setWidth: (w) => {
      const width = clampWidth(w);
      set((s) => (s.width === width ? s : { width }));
      saveWidth(width, opts.storage);
    },
    setScreensFilter: (f) => set((s) => (s.screensFilter === f ? s : { screensFilter: f })),
  }));
  view.subscribe((v, prev) => {
    if (v.depth === prev.depth) return;
    const open = store.getState().open;
    if (open && !shownAt(open, v.depth)) store.setState({ open: null });
  });
  return store;
}
