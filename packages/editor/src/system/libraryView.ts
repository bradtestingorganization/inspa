/**
 * What the Library screens show, one store per editor window: the open screen, and the project's parts, styles and
 * repeats, read once and again after every change to the code. The screens over the canvas
 * (LibraryStage.tsx) and the components to put on a page (panels/InsertPanel.tsx) both read it.
 */
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { zoomCameraTo, type Camera } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import type { Frame } from "../doc.js";
import { overlayLink } from "../layers/overlayLink.js";
import { LIVE_FROM } from "../lod.js";
import type { LibToken } from "../panels/commands.js";
import { createPanelCamera } from "../panels/flights.js";
import { panelLink } from "../panels/panelLink.js";
import type { Mention } from "../composer/mentions.js";
import { useDocApi, useView, useViewApi } from "../stores.js";
import type { ViewStore } from "../view.js";
import type { LibraryData, LibraryPart, Repeat } from "./commands.js";
import { libraryStyles, words, type LibraryStyles } from "./model.js";

export type LibrarySection = "components" | "colors" | "text" | "spacing";

export type LibraryAt =
  | { at: "everything"; section?: LibrarySection }
  | { at: "component"; id: string }
  /** A library the project uses, by its id. */
  | { at: "library"; id: string }
  /** A color, a text size, a space or a corner, with the pages in view. */
  | { at: "style"; name: string }
  | { at: "repeats"; id?: string }
  /** Put a component on a page. */
  | { at: "insert"; id?: string }
  /** A new component: the parts and steps there were when it was asked for. */
  | { at: "new"; ask: string; before: readonly string[]; since: number };

export interface ChosenLook {
  props: Readonly<Record<string, string | number | boolean>>;
  words?: string;
}

export interface LibraryView {
  /** What is typed in the library's search. */
  query: string;
  at: LibraryAt;
  /** Picking part of a page to make a component from. */
  making: boolean;
  /** The Add a library window. */
  adding: boolean;
  data: LibraryData | null;
  tokens: LibToken[];
  /** Null until the pages were looked through. */
  repeats: Repeat[] | null;
  /** Which parts can be drawn on their own, as the last look at each said. */
  drawn: Readonly<Record<string, "drawn" | "alone">>;
  /** How each part was last set on its screen, which is how it goes on a page. */
  chosen: Readonly<Record<string, ChosenLook>>;
  error: string | null;
  go: (at: LibraryAt) => void;
}

const stores = new WeakMap<ViewStore, StoreApi<LibraryView>>();

export function libraryStore(view: ViewStore): StoreApi<LibraryView> {
  let s = stores.get(view);
  if (!s) {
    s = createStore<LibraryView>((set) => ({
      query: "",
      at: { at: "everything" },
      making: false,
      adding: false,
      data: null,
      tokens: [],
      repeats: null,
      drawn: {},
      chosen: {},
      error: null,
      go: (at) => {
        // Only Insert is about what is picked on a page: elsewhere its bar and panel would lie over this one.
        if (at.at !== "insert") {
          overlayLink(view)?.store.getState().select(null);
          view.getState().select(null);
        }
        set({ at, making: false, query: "" });
        const panels = panelLink(view)?.getState();
        if (at.at === "insert") panels?.setOpen("insert");
        else if (panels?.open === "insert") panels.back();
        view.getState().setCanvas(at.at === "insert" ? "frames" : "library");
      },
    }));
    stores.set(view, s);
  }
  return s;
}

export const useLibraryApi = (): StoreApi<LibraryView> => libraryStore(useViewApi());
export const useLibrary = <T>(pick: (s: LibraryView) => T): T => useStore(useLibraryApi(), pick);

/** Whether a part is worth a place in a list: it can be drawn on its own, or nothing has looked yet and it likely can. */
export const showsAlone = ({ drawn, data }: Pick<LibraryView, "drawn" | "data">, part: LibraryPart): boolean =>
  !data?.preview || (drawn[part.id] ? drawn[part.id] === "drawn" : part.drawn);

/** The parts that can be drawn on their own; the others only make sense inside a page, and stay out of every list. */
export function useShownParts(): readonly LibraryPart[] {
  const data = useLibrary((s) => s.data);
  const drawn = useLibrary((s) => s.drawn);
  return useMemo(() => (data?.parts ?? []).filter((p) => showsAlone({ drawn, data }, p)), [data, drawn]);
}

/**
 * What the library shows in place of the pages, for the chat beside it: all of it (`name` is null), or the component or
 * style that is open. Null while the pages are what shows, or what is being picked from.
 */
export function useLibraryTopic(): { name: string | null; mention: Mention | null } | null {
  const on = useView((s) => s.canvas === "library");
  const at = useLibrary((s) => (on && !s.making ? s.at : null));
  const part = usePart(at?.at === "component" ? at.id : undefined);
  return useMemo(() => {
    if (!at || at.at === "insert") return null;
    if (at.at === "component" && part) return { name: words(part.name), mention: { kind: "component", id: part.name, label: part.name } };
    if (at.at === "style") return { name: at.name.replace(/^--/, ""), mention: { kind: "token", id: at.name, label: at.name.replace(/^--/, "") } };
    return { name: null, mention: null };
  }, [at, part]);
}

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
  const doc = useDocApi();
  useEffect(() => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    const before = view.getState().camera;
    if (!canvas || before.zoom >= LIVE_FROM) return;
    const move = createPanelCamera(view, () => ({ w: canvas.clientWidth, h: canvas.clientHeight }));
    const to = livePagesCamera(before, doc.getState().frames, canvasSafeArea(canvas).left, canvas.clientWidth - STYLE_PANEL, canvas.clientHeight);
    move.shift(to);
    return () => {
      move.stop();
      const now = view.getState().camera;
      if (Math.abs(now.x - to.x) + Math.abs(now.y - to.y) < 1 && now.zoom === to.zoom) move.shift(before);
    };
  }, [view, doc]);
}

/** The panel on the right, its margin and a gap. */
const STYLE_PANEL = 332;
const PAGE_TOP = 132;

/** `cam` at LIVE_FROM, with the page nearest the middle of the free canvas whole beside the left panel. */
export function livePagesCamera(cam: Camera, frames: readonly Frame[], left: number, right: number, height: number): Camera {
  const zoom = LIVE_FROM;
  const mid = { x: ((left + right) / 2 - cam.x) / cam.zoom, y: (height / 2 - cam.y) / cam.zoom };
  const far = (f: Frame) => Math.hypot(f.x + f.w / 2 - mid.x, f.y + f.h / 2 - mid.y);
  const at = frames.filter((f) => !!f.src && !f.draft).reduce<Frame | null>((best, f) => (best && far(best) <= far(f) ? best : f), null);
  return at ? { zoom, x: left - at.x * zoom, y: PAGE_TOP - at.y * zoom } : zoomCameraTo(cam, zoom, (left + right) / 2, height / 2);
}
