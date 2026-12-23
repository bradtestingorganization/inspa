/**
 * What the Library screens show, one store per editor window: the open screen, and the project's parts, styles and
 * repeats, read once and again after every change to the code. The panel (panels/LibraryPanel.tsx) and the screens
 * over the canvas (LibraryStage.tsx) both read it.
 */
import { useContext, useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { unionBox } from "../camera.js";
import { overlayLink } from "../layers/overlayLink.js";
import { LIVE_FROM } from "../lod.js";
import type { LibToken } from "../panels/commands.js";
import { panelLink } from "../panels/panelLink.js";
import { EditorContext, useViewApi } from "../stores.js";
import type { ViewStore } from "../view.js";
import type { LibraryData, LibraryPart, Repeat } from "./commands.js";
import { libraryStyles, type LibraryStyles } from "./model.js";

export type LibrarySection = "components" | "colors" | "text" | "spacing";

export type LibraryAt =
  | { at: "everything"; section?: LibrarySection }
  | { at: "component"; id: string }
  /** A color, a text size, a space or a corner, with the pages in view. */
  | { at: "style"; name: string }
  | { at: "repeats"; id?: string }
  /** Put a component on a page. */
  | { at: "insert"; id?: string }
  /** A new component: the parts and steps there were when it was asked for. */
  | { at: "new"; ask: string; before: readonly string[]; since: number };

export interface LibraryView {
  /** The Library panel is open. */
  open: boolean;
  at: LibraryAt;
  /** Picking part of a page to make a component from. */
  making: boolean;
  /** The Add a library window. */
  adding: boolean;
  data: LibraryData | null;
  tokens: LibToken[];
  /** Null until the pages were looked through. */
  repeats: Repeat[] | null;
  error: string | null;
  go: (at: LibraryAt) => void;
}

const stores = new WeakMap<ViewStore, StoreApi<LibraryView>>();

export function libraryStore(view: ViewStore): StoreApi<LibraryView> {
  let s = stores.get(view);
  if (!s) {
    s = createStore<LibraryView>((set) => ({
      open: false,
      at: { at: "everything" },
      making: false,
      adding: false,
      data: null,
      tokens: [],
      repeats: null,
      error: null,
      go: (at) => {
        // Only Insert is about what is picked on a page: elsewhere its bar and panel would lie over this one.
        if (at.at !== "insert") {
          overlayLink(view)?.store.getState().select(null);
          view.getState().select(null);
        }
        set({ at, making: false });
        // A new component shows beside the chat that makes it; every other screen is this panel's.
        if (at.at !== "new") panelLink(view)?.getState().setOpen("library");
      },
    }));
    stores.set(view, s);
  }
  return s;
}

export const useLibraryApi = (): StoreApi<LibraryView> => libraryStore(useViewApi());
export const useLibrary = <T>(pick: (s: LibraryView) => T): T => useStore(useLibraryApi(), pick);

const NO_USES = {};
export function useStyles(): LibraryStyles {
  const tokens = useLibrary((s) => s.tokens);
  const uses = useLibrary((s) => s.data?.uses ?? NO_USES);
  return useMemo(() => libraryStyles(tokens, uses), [tokens, uses]);
}

export const usePart = (id: string | undefined): LibraryPart | undefined => useLibrary((s) => s.data?.parts.find((p) => p.id === id));

let ctx: CanvasRenderingContext2D | null | undefined;
/** Any CSS color as red, green, blue and alpha, 0 to 255; null when it isn't one. */
export function bytesOf(css: string): [number, number, number, number] | null {
  if (!CSS.supports("color", css)) return null;
  ctx ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a!];
}

/** A color as `#rrggbb`, or as it is written when it is see-through. */
export function hexOf(css: string): string {
  const c = bytesOf(css);
  return !c || c[3] < 255
    ? css
    : `#${c
        .slice(0, 3)
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("")}`;
}

/**
 * Comes close enough for the pages to be live. Further out they are pictures, which can't show a color that isn't
 * saved or say what is where a component is dropped.
 */
export function useLivePages(): void {
  const view = useViewApi();
  const doc = useContext(EditorContext)!.doc;
  useEffect(() => {
    const { camera: c, setCamera } = view.getState();
    const all = unionBox(doc.getState().frames.filter((f) => !f.draft));
    if (c.zoom >= LIVE_FROM || !all) return;
    // The first pages, whole, beside the panel.
    const side = panelLink(view)?.getState().width ?? 340;
    setCamera({ x: side + (innerWidth < 1280 ? 80 : 126) - all.x * LIVE_FROM, y: 132 - all.y * LIVE_FROM, zoom: LIVE_FROM }, "fit");
  }, [view, doc]);
}
