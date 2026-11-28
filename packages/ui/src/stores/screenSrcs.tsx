import { createContext, type ReactNode, useContext, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

/**
 * What each canvas screen's page renders, for the blast radius (#233, ../blastRadius.ts). View state: local to this
 * window, never synced, nothing about the project itself. The canvas writes it (each live frame's latest
 * `inspa:page-srcs`, the screens' names and thumbnails, the focused screen, how to focus one); the Design panel of a
 * screen's editor reads it in slices. It outlives a screen's frame: a screen that scrolled off (its frame unloaded) keeps
 * the last page it reported.
 *
 * Its scope is the canvas home view (Home opens it), so the editor focused over the canvas reads the same one; an
 * editor with no canvas has none, and shows no blast radius.
 */
export interface BlastScreen {
  id: string;
  /** The screen's name on the canvas (its label, else its route): plain words, no file paths. */
  title: string;
  /** Its cached screenshot's URL (CanvasShot); null when the canvas has none to give (no shot API, a `main` screen). */
  shot: string | null;
}

export interface ScreenSrcsState {
  /** Each screen's latest `inspa:page-srcs`, by screen id. */
  srcs: Readonly<Record<string, readonly string[]>>;
  /** The canvas's screens, in its order. */
  screens: readonly BlastScreen[];
  /** The screen focused in the editor (being edited), if any. */
  current: string | null;
  /** Focus a screen on the canvas (its editor opens on it); null until the canvas is mounted. */
  focus: ((id: string) => void) | null;

  setSrcs: (id: string, srcs: readonly string[]) => void;
  setScreens: (screens: readonly BlastScreen[]) => void;
  setCurrent: (id: string | null) => void;
  setFocus: (focus: ((id: string) => void) | null) => void;
}

export type ScreenSrcsStore = StoreApi<ScreenSrcsState>;

const sameList = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

export function createScreenSrcsStore(): ScreenSrcsStore {
  return createStore<ScreenSrcsState>((set) => ({
    srcs: {},
    screens: [],
    current: null,
    focus: null,
    // The same value changes nothing (no re-render of a reader).
    setSrcs: (id, next) => set((s) => (s.srcs[id] && sameList(s.srcs[id], next) ? s : { srcs: { ...s.srcs, [id]: [...next] } })),
    setScreens: (next) => set((s) => (sameList(s.screens, next) ? s : { screens: [...next] })),
    setCurrent: (id) => set((s) => (s.current === id ? s : { current: id })),
    setFocus: (focus) => set((s) => (s.focus === focus ? s : { focus })),
  }));
}

const ScreenSrcsContext = createContext<ScreenSrcsStore | null>(null);

/** Opens the scope for `children`: a new store per mount, or `store` when given (tests). */
export function ScreenSrcsScope({ store, children }: { store?: ScreenSrcsStore; children: ReactNode }) {
  const [own] = useState(() => store ?? createScreenSrcsStore());
  return <ScreenSrcsContext.Provider value={store ?? own}>{children}</ScreenSrcsContext.Provider>;
}

/** The nearest scope's store, to write outside render; null outside any (a canvas or editor mounted alone). */
export function useScreenSrcsApi(): ScreenSrcsStore | null {
  return useContext(ScreenSrcsContext);
}

/** Read outside any scope: always empty. */
const NONE = createScreenSrcsStore();

/** A slice of the nearest scope's state; the caller renders again only when that slice changes. Empty outside a scope. */
export function useScreenSrcs<U>(selector: (s: ScreenSrcsState) => U): U {
  return useStore(useScreenSrcsApi() ?? NONE, selector);
}
