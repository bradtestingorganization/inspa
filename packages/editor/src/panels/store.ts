/**
 * The panel store (master doc › E08 Panels, PN-1 and PN-2): which rail panel is open and how wide the panel frame is.
 * Per person and per window, never synced. It is its own store, not the view store (as the overlay store is,
 * overlay/selection.ts), joined to the view store: when the depth turns Simple, a panel Simple doesn't show closes.
 *
 * The width is remembered per person in this browser's storage, best effort: a private window or blocked storage
 * just starts at 264 px next time.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Depth } from "../session.js";
import type { ViewStore } from "../view.js";
import type { ScreenFilter } from "./screens.js";

/** The rail's seven panels, in rail order (PN-1; Flows is FR-14, drawn on E05; Decisions is PN-10, drawn on E15). */
export type PanelId = "screens" | "flows" | "layers" | "library" | "checks" | "comments" | "decisions";

export interface PanelDef {
  id: PanelId;
  /** Its name in Pro. */
  label: string;
  /** Its name in Simple, when it differs (SY-3: Screens are Pages). */
  simpleLabel?: string;
  /** ⌘1 to ⌘7 (SY-1). */
  key: 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

export const PANELS: readonly PanelDef[] = Object.freeze([
  { id: "screens", label: "Screens", simpleLabel: "Pages", key: 1 },
  { id: "flows", label: "Flows", key: 2 },
  { id: "layers", label: "Layers", key: 3 },
  { id: "library", label: "Library", key: 4 },
  { id: "checks", label: "Checks", key: 5 },
  { id: "comments", label: "Comments", key: 6 },
  { id: "decisions", label: "Decisions", key: 7 },
]);

/**
 * The panels a draft shows (E08, "Simple: Rail shows Screens (as Pages), Library and Comments"). E14 SY-3 also lists
 * Decisions for Simple; the two boards disagree, and this follows E08 and the ticket (#546) until the master doc
 * settles it. Flows (#881) is in Simple too: before it had its own tab it was a section of Pages, which Simple shows,
 * and E08's Simple line predates the tab. Layers too (#722): Decisions › "Files, not modes" (29 Nov) says a draft
 * shows "frames, layers, the Library and the wireframe kit", and MODE-Drafts says "Layers: shown: designers expect
 * layers in every file", later than E08's line. One place to change.
 */
export const SIMPLE_PANELS: ReadonlySet<PanelId> = new Set<PanelId>(["screens", "flows", "layers", "library", "comments"]);

/** The rail's buttons at `depth`, in rail order. */
export function panelsFor(depth: Depth): readonly PanelDef[] {
  return depth === "simple" ? PANELS.filter((p) => SIMPLE_PANELS.has(p.id)) : PANELS;
}

export function shownAt(id: PanelId, depth: Depth): boolean {
  return depth !== "simple" || SIMPLE_PANELS.has(id);
}

export function panelLabel(p: PanelDef, depth: Depth): string {
  return depth === "simple" && p.simpleLabel ? p.simpleLabel : p.label;
}

export function panelDef(id: PanelId): PanelDef {
  return PANELS.find((p) => p.id === id)!;
}

/** PN-2: 264 px, 220 to 400 by dragging the edge (E02 Geometry). */
export const PANEL_WIDTH = 264;
export const PANEL_MIN = 220;
export const PANEL_MAX = 400;

export function clampWidth(w: number): number {
  if (!Number.isFinite(w)) return PANEL_WIDTH;
  return Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, w)));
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

/** The width this person left the panel at, or 264 (never resized here, storage blocked, or a bad value). */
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
  /** The panel frame's width in px, 220 to 400. */
  width: number;
  /** The Screens panel's filter (PN-3), kept while the panel is closed: Drafts also decides what the canvas shows. */
  screensFilter: ScreenFilter;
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
    toggle: (id) => set((s) => (s.open === id ? { open: null } : shownAt(id, depth()) ? { open: id } : s)),
    setOpen: (id) => set((s) => (s.open === id || (id && !shownAt(id, depth())) ? s : { open: id })),
    close: () => set((s) => (s.open === null ? s : { open: null })),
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
