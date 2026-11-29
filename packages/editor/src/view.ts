/**
 * The view store (docs/architecture.md, "The editor's three stores"): what this window shows, local and never
 * synced, holding nothing about the project: which island popover is open, the camera, and the selected frame. Panels
 * and hover join it with the slices that need them (#312). The camera changes on every wheel event, so nothing in
 * React reads it whole: the canvas writes it to the DOM from a subscription (docs/polish.md, "camera ... write
 * transforms outside React"), and the zoom readout reads it rounded.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Camera } from "./doc.js";

/** A popover hung off an island: the main menu (the mark), History (the step counter), the navigator's zoom menu. One at a time. */
export type Popover = "menu" | "history" | "zoom";

export interface ViewData {
  popover: Popover | null;
  /** The canvas camera. */
  camera: Camera;
  /** True once the camera was set by a person or by fitting the frames: the canvas fits itself only before that. */
  placed: boolean;
  /** The selected frame's id, or null. */
  selected: string | null;
  /** `prefers-reduced-motion`, read once when the editor opens (docs/polish.md). */
  reducedMotion: boolean;
  /** The minimap above the navigator (SH-5): M or the map button opens it, and it stays open until closed. */
  minimap: boolean;
  /** ⌘\ hid all chrome (SY-1): the islands, the navigator and the minimap. */
  chromeHidden: boolean;
}

export interface ViewState extends ViewData {
  /** Opens `p` (closing any other), or closes everything with null. */
  open: (p: Popover | null) => void;
  /** Opens `p`, or closes it when it is the one open. */
  toggle: (p: Popover) => void;
  /** Moves the camera (and marks it placed). */
  setCamera: (c: Camera) => void;
  /** Selects a frame, or nothing with null. */
  select: (id: string | null) => void;
  /** Opens or closes the minimap. */
  toggleMinimap: () => void;
  /** Hides all chrome, or brings it back. */
  toggleChrome: () => void;
}

export type ViewStore = StoreApi<ViewState>;

export function readReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function createViewStore(init: Partial<ViewData> = {}): ViewStore {
  return createStore<ViewState>((set) => ({
    popover: null,
    camera: { x: 0, y: 0, zoom: 1 },
    placed: false,
    selected: null,
    reducedMotion: readReducedMotion(),
    minimap: false,
    chromeHidden: false,
    ...init,
    open: (p) => set((s) => (s.popover === p ? s : { popover: p })),
    toggle: (p) => set((s) => ({ popover: s.popover === p ? null : p })),
    setCamera: (c) => set((s) => (s.placed && s.camera.x === c.x && s.camera.y === c.y && s.camera.zoom === c.zoom ? s : { camera: c, placed: true })),
    select: (id) => set((s) => (s.selected === id ? s : { selected: id })),
    toggleMinimap: () => set((s) => ({ minimap: !s.minimap })),
    // Hiding the chrome closes its popover too: nothing is left floating without the island it hangs off.
    toggleChrome: () => set((s) => (s.chromeHidden ? { chromeHidden: false } : { chromeHidden: true, popover: null })),
  }));
}
