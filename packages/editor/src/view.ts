/**
 * The view store (docs/architecture.md, "The editor's three stores"): what this window shows, local and never
 * synced, holding nothing about the project: which island popover is open, the camera, and the selected frame. Panels
 * and hover join it with the slices that need them (#312). The camera changes on every wheel event, so nothing in
 * React reads it whole: the canvas writes it to the DOM from a subscription (docs/polish.md, "camera ... write
 * transforms outside React"), and the zoom readout reads it rounded.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Camera } from "./doc.js";

/** A popover hung off an island: the main menu (the mark) or History (the step counter). One at a time. */
export type Popover = "menu" | "history";

export interface ViewData {
  popover: Popover | null;
  /** The canvas camera. */
  camera: Camera;
  /** True once the camera was set by a person or by fitting the frames: the canvas fits itself only before that. */
  placed: boolean;
  /**
   * Every selected frame (a marquee selects several, SH-1), in canvas order; `selected` is the first of them, the one
   * F flies to. Empty when nothing is selected.
   */
  selection: readonly string[];
  /** The selected frame's id, or null. */
  selected: string | null;
  /** `prefers-reduced-motion`, read once when the editor opens (docs/polish.md). */
  reducedMotion: boolean;
}

export interface ViewState extends ViewData {
  /** Opens `p` (closing any other), or closes everything with null. */
  open: (p: Popover | null) => void;
  /** Opens `p`, or closes it when it is the one open. */
  toggle: (p: Popover) => void;
  /** Moves the camera (and marks it placed). */
  setCamera: (c: Camera) => void;
  /** Selects these frames (a marquee), or nothing with an empty list. */
  selectMany: (ids: readonly string[]) => void;
  /** Selects a frame, or nothing with null. */
  select: (id: string | null) => void;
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
    selection: [],
    selected: null,
    reducedMotion: readReducedMotion(),
    ...init,
    open: (p) => set((s) => (s.popover === p ? s : { popover: p })),
    toggle: (p) => set((s) => ({ popover: s.popover === p ? null : p })),
    setCamera: (c) => set((s) => (s.placed && s.camera.x === c.x && s.camera.y === c.y && s.camera.zoom === c.zoom ? s : { camera: c, placed: true })),
    selectMany: (ids) =>
      set((s) => (s.selection.length === ids.length && s.selection.every((id, i) => id === ids[i]) ? s : { selection: [...ids], selected: ids[0] ?? null })),
    select: (id) => set((s) => (s.selected === id && s.selection.length === (id ? 1 : 0) ? s : { selected: id, selection: id ? [id] : [] })),
  }));
}
