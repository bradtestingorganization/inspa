/**
 * The panel store: which of the left panel's four parts is open and how wide it is. Per person and per window, never
 * synced; the width and the open part are remembered in this browser's storage, best effort. History is also the view
 * store's `historyOpen` (runs, toasts and ⇧H open it on a step), so the two are kept the same here.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ViewStore } from "../view.js";
import type { ScreenFilter } from "./screens.js";

export type PanelId = "chat" | "screens" | "history" | "library";

export interface PanelDef {
  id: PanelId;
  label: string;
  /** ⌘1 to ⌘4. */
  key: 1 | 2 | 3 | 4;
}

/** In rail order. */
export const PANELS: readonly PanelDef[] = Object.freeze([
  { id: "chat", label: "Chat", key: 1 },
  { id: "screens", label: "Pages", key: 2 },
  { id: "history", label: "History", key: 3 },
  { id: "library", label: "Your library", key: 4 },
]);

export function panelDef(id: PanelId): PanelDef {
  return PANELS.find((p) => p.id === id)!;
}

/** 340 px, 280 to 440 by dragging the edge. */
export const PANEL_WIDTH = 340;
export const PANEL_MIN = 280;
export const PANEL_MAX = 440;
/** Let go within this many px of the default and the panel lands on it. */
export const PANEL_DETENT = 8;

export function clampWidth(w: number): number {
  if (!Number.isFinite(w)) return PANEL_WIDTH;
  return Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, w)));
}

/** The width a drag ends at: clamped, and the default when it is within the detent. */
export function snapWidth(w: number): number {
  const c = clampWidth(w);
  return Math.abs(c - PANEL_WIDTH) <= PANEL_DETENT ? PANEL_WIDTH : c;
}

export const WIDTH_KEY = "inspa.editor.leftWidth";

type Storage2 = Pick<Storage, "getItem" | "setItem">;

function storageOr(storage?: Storage2 | null): Storage2 | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The width this person left the panel at, or the default (never resized here, storage blocked, or a bad value). */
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

const OPEN_KEY = "inspa:open-panel";

/** The part this person left open; Chat the first time, and after History (which moves the camera when it opens). */
function loadOpen(storage?: Storage2 | null): PanelId | null {
  try {
    const raw = storageOr(storage)?.getItem(OPEN_KEY);
    return raw === "none" ? null : raw === "screens" || raw === "library" ? raw : "chat";
  } catch {
    return "chat";
  }
}

function saveOpen(id: PanelId | null, storage?: Storage2 | null): void {
  try {
    storageOr(storage)?.setItem(OPEN_KEY, id ?? "none");
  } catch {
    // Private window or storage full: the open part just isn't remembered.
  }
}

export interface PanelData {
  /** The open panel, or null: one at a time. */
  open: PanelId | null;
  /** The panel frame's width in px. */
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
  /** Opens `id`, or closes it when it is the one open. */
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
  /** Where the width and the open part are remembered; by default this browser's localStorage. */
  storage?: Storage2 | null;
}

/** The panel store of one editor window, joined to its view store. */
export function createPanelStore(view: ViewStore, opts: PanelStoreOptions = {}): PanelStore {
  const store = createStore<PanelState>((set) => ({
    open: loadOpen(opts.storage),
    width: loadWidth(opts.storage),
    screensFilter: "all",
    folded: null,
    toggle: (id) => set((s) => ({ open: s.open === id ? null : id, folded: null })),
    setOpen: (id) => set((s) => (s.open === id ? s : { open: id, folded: null })),
    close: () => set((s) => (s.open === null && s.folded === null ? s : { open: null, folded: null })),
    setFold: (open, folded) => set((s) => (s.open === open && s.folded === folded ? s : { open, folded })),
    setWidth: (w) => {
      const width = clampWidth(w);
      set((s) => (s.width === width ? s : { width }));
      saveWidth(width, opts.storage);
    },
    setScreensFilter: (f) => set((s) => (s.screensFilter === f ? s : { screensFilter: f })),
  }));
  // Closing History (Esc) goes back to the part it covered.
  let before: PanelId | null = "chat";
  view.subscribe((v, prev) => {
    if (v.historyOpen === prev.historyOpen) return;
    const { open, setOpen } = store.getState();
    if (v.historyOpen) setOpen("history");
    else if (open === "history") setOpen(before);
  });
  store.subscribe((s, prev) => {
    if (s.open === prev.open) return;
    if (prev.open !== "history" && s.open === "history") before = prev.open;
    // A part the fold order put away is still the person's open one.
    if (!s.folded) saveOpen(s.open, opts.storage);
    const v = view.getState();
    if (s.open === "history" && !v.historyOpen) v.openHistory();
    else if (s.open !== "history") v.closeHistory();
  });
  return store;
}
