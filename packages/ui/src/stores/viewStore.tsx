import { createContext, type DependencyList, type ReactNode, type SetStateAction, useContext, useEffect, useState } from "react";
import type { Bounds, Camera } from "../canvasModel.js";
import type { OutlineView } from "../CanvasOutline.js";
import type { LeftTab } from "../shell/LeftPanel.js";
import type { RightTab } from "../shell/RightPanel.js";
import { PANEL_LEFT, PANEL_RIGHT } from "../Workspace.js";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

/**
 * The editor's view store (`docs/architecture.md`, "The editor's three stores"): camera, panels, hover and menus.
 * A Zustand store, local to this window and never synced; it holds nothing about the project. Components read it
 * in slices (`useView(s => s.rightTab)`), so a change re-renders only the components that read what changed. A
 * selector must return a value from the state or a primitive, never a new object per call.
 *
 * Each owner opens its own scope (`ViewScope`): the canvas home view (the camera, and the canvas's outline tab,
 * palette and screen settings: the canvas lives as long as the home view does) and each editor (its panels and
 * menus). A scope lives exactly as long as the component that opens it, as the `useState` it replaces did: a
 * screen's editor opens with its panels as new. The canvas's own transient state (`CANVAS_TRANSIENT`) is cleared when
 * the canvas unmounts (a trip to the full editor or a component view), so it comes back as new, as its `useState` did.
 */
export interface ViewState {
  /** The canvas camera, kept by the home view so it survives a trip to the editor. Null = fit on first size. */
  camera: Camera | null;

  /** The editor's side panels (#209): their tabs, widths and whether each is collapsed. */
  leftTab: LeftTab;
  rightTab: RightTab;
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  /** The editor's Activity panel. */
  activityOpen: boolean;
  /** The editor: Stop with prompts queued (#733) asks whether they still run afterwards. Only the thread reads it. */
  stopAsk: boolean;
  /** The editor: the tour's demo video is open (the left panel's footer). */
  tourDemo: boolean;
  /** The editor (Ink v8 focus): the frame is fitted to the canvas until the zoom is picked by hand. */
  zoomAuto: boolean;
  /** The canvas's left bar: Screens, Flows or System (#331). */
  outlineView: OutlineView;

  /** The open overlay menu: the ⌘K palette or the shortcuts sheet (the canvas only opens the palette). */
  menu: ViewMenu | null;
  /** The canvas: the screen whose settings popover is open. */
  screenSettings: string | null;

  /** The layer row hovered in the Layers panel (the frame outlines it). */
  hover: string | null;

  /** The canvas: the Shift+drag marquee (#330), in canvas px, while it is drawn. Only the marquee itself reads it. */
  marquee: Bounds | null;
  /** The canvas: the box the Section tool (Shift+S) is drawing, in canvas px. Only the draft itself reads it. */
  sectionDraft: Bounds | null;
  /** The canvas: a move in progress (screens, Scratch items or a section) by (dx, dy) canvas px. Only `CanvasDragged` reads it. */
  drag: CanvasDrag | null;
  /** The canvas: the screen whose title is being renamed. */
  renaming: string | null;
  /** The canvas: the screen a Link (#331) starts from, while the next click picks where it goes. */
  linkFrom: string | null;
  /** The canvas: the flow being presented (#331). */
  presenting: { flow: string } | null;
  /** The canvas: the flow whose Report (#1379) is open. */
  reportFor: string | null;

  setCamera: Setter<Camera | null>;
  setLeftTab: Setter<LeftTab>;
  setRightTab: Setter<RightTab>;
  setLeftWidth: Setter<number>;
  setRightWidth: Setter<number>;
  setLeftCollapsed: Setter<boolean>;
  setRightCollapsed: Setter<boolean>;
  setActivityOpen: Setter<boolean>;
  setStopAsk: Setter<boolean>;
  setTourDemo: Setter<boolean>;
  setZoomAuto: Setter<boolean>;
  setOutlineView: Setter<OutlineView>;
  setMenu: Setter<ViewMenu | null>;
  /** Opens or closes the palette (the canvas's ⌘K); closing it leaves another open menu alone. */
  setPaletteOpen: Setter<boolean>;
  setScreenSettings: Setter<string | null>;
  setHover: Setter<string | null>;
  setMarquee: Setter<Bounds | null>;
  setSectionDraft: Setter<Bounds | null>;
  setDrag: Setter<CanvasDrag | null>;
  setRenaming: Setter<string | null>;
  setLinkFrom: Setter<string | null>;
  setPresenting: Setter<{ flow: string } | null>;
  setReportFor: Setter<string | null>;
}

export type ViewMenu = "palette" | "cheatsheet";

/** A canvas move in progress: these screens and Scratch items (or a section, with the screens it holds) moved by (dx, dy). */
export interface CanvasDrag {
  ids: string[];
  section?: string;
  scratch?: string[];
  dx: number;
  dy: number;
}

/** A setter with `useState`'s contract: a value or an updater of the current one; the same value changes nothing. */
export type Setter<T> = (next: SetStateAction<T>) => void;

/** The state without its setters. */
export type ViewData = { [K in keyof ViewState as K extends `set${string}` ? never : K]: ViewState[K] };

export const VIEW_DEFAULTS: ViewData = {
  camera: null,
  leftTab: "layers",
  // Ink v8: the right panel opens on Design, as in the canvas prototype.
  rightTab: "inspector",
  leftWidth: PANEL_LEFT,
  rightWidth: PANEL_RIGHT,
  leftCollapsed: false,
  rightCollapsed: false,
  activityOpen: false,
  stopAsk: false,
  tourDemo: false,
  zoomAuto: true,
  outlineView: "screens",
  menu: null,
  screenSettings: null,
  hover: null,
  marquee: null,
  sectionDraft: null,
  drag: null,
  renaming: null,
  linkFrom: null,
  presenting: null,
  reportFor: null,
};

/** The canvas's state that lives only while the canvas is mounted: `Canvas` puts it back to these on unmount. */
export const CANVAS_TRANSIENT = {
  marquee: null,
  sectionDraft: null,
  drag: null,
  renaming: null,
  linkFrom: null,
  presenting: null,
  reportFor: null,
} satisfies Partial<ViewData>;

export type ViewStore = StoreApi<ViewState>;

export function createViewStore(init: Partial<ViewData> = {}): ViewStore {
  return createStore<ViewState>((set) => {
    const setter =
      <K extends keyof ViewData>(key: K): Setter<ViewData[K]> =>
      (next) =>
        set((s) => {
          const value = typeof next === "function" ? (next as (cur: ViewData[K]) => ViewData[K])(s[key]) : next;
          return Object.is(value, s[key]) ? s : ({ [key]: value } as Partial<ViewState>);
        });
    const setMenu = setter("menu");
    return {
      ...VIEW_DEFAULTS,
      ...init,
      setCamera: setter("camera"),
      setLeftTab: setter("leftTab"),
      setRightTab: setter("rightTab"),
      setLeftWidth: setter("leftWidth"),
      setRightWidth: setter("rightWidth"),
      setLeftCollapsed: setter("leftCollapsed"),
      setRightCollapsed: setter("rightCollapsed"),
      setActivityOpen: setter("activityOpen"),
      setStopAsk: setter("stopAsk"),
      setTourDemo: setter("tourDemo"),
      setZoomAuto: setter("zoomAuto"),
      setOutlineView: setter("outlineView"),
      setMenu,
      setPaletteOpen: (next) =>
        setMenu((m) => {
          const open = typeof next === "function" ? next(m === "palette") : next;
          return open ? "palette" : m === "palette" ? null : m;
        }),
      setScreenSettings: setter("screenSettings"),
      setHover: setter("hover"),
      setMarquee: setter("marquee"),
      setSectionDraft: setter("sectionDraft"),
      setDrag: setter("drag"),
      setRenaming: setter("renaming"),
      setLinkFrom: setter("linkFrom"),
      setPresenting: setter("presenting"),
      setReportFor: setter("reportFor"),
    };
  });
}

const ViewContext = createContext<ViewStore | null>(null);

/**
 * Opens a view scope for `children`: a new store per mount (starting from `init`, read once), or `store` when given
 * (tests, a caller that keeps one).
 */
export function ViewScope({ store, init, children }: { store?: ViewStore; init?: Partial<ViewData>; children: ReactNode }) {
  const [own] = useState(() => store ?? createViewStore(init));
  return <ViewContext.Provider value={store ?? own}>{children}</ViewContext.Provider>;
}

/** The nearest scope's store, to read or set outside render (handlers, effects) without subscribing. */
export function useViewApi(): ViewStore {
  const store = useContext(ViewContext);
  if (!store) throw new Error("useView: no <ViewScope> above this component");
  return store;
}

/** A slice of the nearest scope's view state; the component renders again only when that slice changes. */
export function useView<U>(selector: (s: ViewState) => U): U {
  return useStore(useViewApi(), selector);
}

/**
 * Renders `children` with a slice of the view state: only this re-renders when the slice changes, not the component
 * that builds `children` (App builds its Activity pane and menus here, #15).
 */
export function ViewSlice<U>({ select, children }: { select: (s: ViewState) => U; children: (slice: U) => ReactNode }) {
  return <>{children(useView(select))}</>;
}

/**
 * `useEffect` gated on the view state, without the caller rendering again when it changes: `effect` runs while
 * `when(state)` is true, and its cleanup runs when it turns false, on a deps change and on unmount, as an effect with
 * that condition in its deps would. `when` is read again whenever the store changes or `deps` do.
 */
export function useViewEffect(when: (s: ViewState) => boolean, effect: () => void | (() => void), deps: DependencyList): void {
  const store = useViewApi();
  useEffect(() => {
    let active = false;
    let cleanup: void | (() => void);
    const check = (s: ViewState) => {
      const want = when(s);
      if (want === active) return;
      active = want;
      if (want) cleanup = effect();
      else if (cleanup) cleanup();
    };
    check(store.getState());
    const unsubscribe = store.subscribe(check);
    return () => {
      unsubscribe();
      if (active && cleanup) cleanup();
    };
    // `when` and `effect` are taken fresh whenever `deps` change, as useEffect takes its own callback.
  }, [store, ...deps]);
}
