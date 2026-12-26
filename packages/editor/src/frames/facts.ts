/**
 * The frame facts (#486, master doc › E04 Frames): what the host knows about each frame beyond its place on the
 * canvas (its states, viewport, theme, status, kind and file) and the app's viewports (#453, `GET /api/app/viewports`).
 * Like the session store it is a read-only mirror the host feeds (`mirror`); the editor reads it in slices and asks
 * for every change through `FrameCommands`. Every field is typed now so the later frame tickets only read it.
 *
 * The host passes both through the editor's `frames` prop; `FramesProvider` puts them in context, and
 * `useFrameFacts(id)`, `useAppViewports()` and `useFrameCommands()` read them.
 */
import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { FrameCommands } from "./commands.js";

export type { FrameCommands } from "./commands.js";

/** A page's own choice; `system`: it follows the canvas. */
export type FrameTheme = "light" | "dark" | "system";
export type ShownTheme = "light" | "dark";
export type FrameKind = "route" | "draft" | "explore" | "pinned";

/** One state a frame can show (FR-3): from a fixture, or pinned (FR-10). */
export interface FrameStateFact {
  id: string;
  label: string;
  kind: "fixture" | "pinned";
  thumbnail?: string;
  /** How many rows (or items) the state holds, shown in mono after its name ("Data 6"). */
  count: number;
  /** The page can be in this state but has no look of its own for it: what it shows instead. It isn't one of the frame's looks. */
  missing?: "normal" | "blank" | "loading" | "empty";
}

/**
 * Whether the frame can show its screen (FR-8). The shape of `@inspa/protocol`'s `FrameStatus` (frame-status.ts),
 * kept structural here because @inspa/editor does not depend on the protocol package yet.
 */
export type FrameStatusFact =
  | { kind: "live" }
  | { kind: "loading" }
  | { kind: "crashed"; message: string; stack?: string; source?: { file: string; line: number; column?: number } }
  | { kind: "sign-in"; from?: string; to?: string }
  | { kind: "snapshot"; reason: "app-stopped" | "relay-lost"; at?: string; url?: string };

/**
 * The agent's own one fix for a crashed frame on a draft file (E04 FR-8 Simple; Decisions › Reliability, "one automatic
 * retry"): `trying` while that fix runs, `tried` once it ran and the screen still doesn't show. Absent otherwise.
 */
export type FrameFix = "trying" | "tried";

/** Why a frame shows its last good picture over its page. */
export type FrameCover = "updating" | "broken";

export interface FrameFacts {
  states: readonly FrameStateFact[];
  /**
   * FR-3 (#1450): `states` may still grow, because the app hasn't said which data states it declares yet (no frame has
   * sent `inspa:ready`). The open page has no state menu until then, so the list never changes under the pointer.
   */
  statesPending?: boolean;
  /** The state shown, or null for the live app. */
  current: string | null;
  /** The viewport width, in CSS px. */
  viewport: number;
  theme: FrameTheme;
  status: FrameStatusFact;
  /**
   * The page has nothing of its screen to show, so its last good picture stays up: `updating` while a change is under way,
   * `broken` when the build is broken and that was told. Absent: the frame shows the page itself.
   */
  cover?: FrameCover;
  /** The agent's own one fix for this frame's crash, on a draft file (FR-8 Simple). */
  fix?: FrameFix;
  kind: FrameKind;
  /** A draft's file (`inspa/drafts/…`), shown in its header in place of a route (FR-9). */
  file?: string;
  /**
   * SR-6: a new screen's route, the one Make it real gives its page: the designer's, once they edit it in the header.
   * Absent: the route its name proposes (`Pricing` → `/pricing`).
   */
  route?: string;
  /** A screen draft's take (#838): which draft, which letter, whether it is the picked one, and whether any is. */
  take?: { slug: string; letter: string; picked: boolean; decided: boolean };
  /** An agent proposal sheet (Make component): promoted into the repo with Make it real, or discarded with Remove. */
  proposal?: { name: string };
  /** An explore draft in a pick (FR-19, P1-2): it lost one (Rejected), or `peers` are the options it can be picked over. */
  pick?: {
    rejected: boolean;
    why?: string;
    /** What the check pass measured on a rejected option, in plain words ("92% on-system"), for the chip's tooltip. */
    metrics?: readonly string[];
    peers: readonly string[];
    /** DX-9: an option brought back after losing a pick: its Pick re-runs that pick ("Pick it instead"). */
    instead?: boolean;
  };
  /**
   * DX-6: the explore set this draft belongs to (the takes of one ask, or the options of one pick) when it has more
   * than one, so the frame menu offers "Throw away the set".
   */
  exploreSet?: { name: string; size: number };
  /** #1935: the Explore badge's set and take ("Invoices · B"), shown after the word Explore on an explore draft. */
  exploreBadge?: string;
  /** #1935: the drafts filter shows only drafts, so this real screen is dimmed. */
  dimmed?: boolean;
  /**
   * SR-8: the screen an explore draft was made beside (its route and the name its frame shows). `page` is false when
   * that screen has no page file of its own to replace (a links-only router, a placeholder screen), with `why`.
   */
  origin?: ExploreOrigin;
}

/** SR-8: the screen an explore draft was made beside, and whether Make it real can replace its page. */
export interface ExploreOrigin {
  route: string;
  name: string;
  page: boolean;
  /** Why it can't replace the page, in one plain sentence (when `page` is false). */
  why?: string;
}

/** One of the app's breakpoints: the `AppBreakpointSchema` shape of `app.viewports` (#441). */
export interface AppBreakpoint {
  name?: string;
  width: number;
  source: "tailwind-config" | "tailwind-theme" | "css-media" | "css-token";
  file: string;
}

/** The app's viewports: the `AppViewportsSchema` shape of `app.viewports` (#441, #453). */
export interface AppViewports {
  /** Sorted by width. */
  breakpoints: readonly AppBreakpoint[];
  presets: readonly { name: string; width: number }[];
  darkMode: { has: boolean; mechanism?: "class" | "attribute" | "media"; selector?: string; file?: string };
}

/** Phone 390, Tablet 834, Desktop 1440 (core's APP_VIEWPORT_PRESETS), until the host has read the app's. */
export const DEFAULT_VIEWPORTS: AppViewports = {
  breakpoints: [],
  presets: [
    { name: "Phone", width: 390 },
    { name: "Tablet", width: 834 },
    { name: "Desktop", width: 1440 },
  ],
  darkMode: { has: false },
};

/** The project's build (FR-8, `@inspa/protocol` `ProjectBuildStatus`): broken dims every frame under one banner. */
export type BuildFact = { ok: true } | { ok: false; message: string; source?: { file: string; line: number; column?: number } };

export interface FramesData {
  /** Per frame, by the frame's id. */
  frames: Readonly<Record<string, FrameFacts>>;
  viewports: AppViewports;
  build: BuildFact;
  /**
   * Why an edit isn't in the frames yet (FR-8; engine's `frameUpdates.message` on `GET /api/config`, #851): one sentence,
   * no git words, e.g. when the frames show a deployed preview that must be deployed again. Null on a normal dev server.
   */
  updates: string | null;
  /** The theme the person looks at their app in, on every page; null until they pick one: each page as the app shows it. */
  appTheme: ShownTheme | null;
  /** The theme each live page says it shows, by frame id; a page of an app with one look says none. */
  shown: Readonly<Record<string, ShownTheme>>;
}

export interface FramesState extends FramesData {
  /** The host's feed. Fields left out keep their value; the same values change nothing. */
  mirror: (next: Partial<FramesData>) => void;
}

export type FramesStore = StoreApi<FramesState>;

export const FRAMES_EMPTY: FramesData = { frames: {}, viewports: DEFAULT_VIEWPORTS, build: { ok: true }, updates: null, appTheme: null, shown: {} };

export function createFramesStore(init: Partial<FramesData> = {}): FramesStore {
  return createStore<FramesState>((set) => ({
    ...FRAMES_EMPTY,
    ...init,
    mirror: (next) =>
      set((s) => {
        const changed: Partial<FramesData> = {};
        if (next.viewports !== undefined && !same(next.viewports, s.viewports)) changed.viewports = next.viewports;
        if (next.build !== undefined && !same(next.build, s.build)) changed.build = next.build;
        if (next.updates !== undefined && next.updates !== s.updates) changed.updates = next.updates;
        if (next.appTheme !== undefined && next.appTheme !== s.appTheme) changed.appTheme = next.appTheme;
        if (next.shown !== undefined && !same(next.shown, s.shown)) changed.shown = next.shown;
        if (next.frames !== undefined && !same(next.frames, s.frames)) {
          // Keep each unchanged frame's object, so that frame's selector sees no change.
          const frames: Record<string, FrameFacts> = {};
          for (const [id, f] of Object.entries(next.frames)) {
            const old = s.frames[id];
            frames[id] = old && same(old, f) ? old : f;
          }
          changed.frames = frames;
        }
        return Object.keys(changed).length ? changed : s;
      }),
  }));
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A frame's facts, or null when the host has said nothing about it. */
export const selectFrame = (s: FramesData, id: string): FrameFacts | null => s.frames[id] ?? null;

/** The theme a page is put into: its own choice, else the one picked for the whole app. Null: the app decides. */
export function themeAsked(s: FramesData, id: string): ShownTheme | null {
  const own = s.frames[id]?.theme ?? "system";
  return own === "system" ? s.appTheme : own;
}

/** The theme a page shows; null when nothing said (it isn't live, or its app has one look). */
export const themeShown = (s: FramesData, id: string): ShownTheme | null => themeAsked(s, id) ?? s.shown[id] ?? null;

/** The app can be seen in light and in dark. */
export const hasThemes = (s: FramesData): boolean => s.viewports.darkMode.has || Object.values(s.shown).includes("dark");

/** What the host passes as the editor's `frames` prop. */
export interface FramesProp {
  store: FramesStore;
  commands?: FrameCommands;
}

const NO_COMMANDS: FrameCommands = {};
const FALLBACK: FramesProp = { store: createFramesStore(), commands: NO_COMMANDS };
const FramesContext = createContext<FramesProp>(FALLBACK);

export function FramesProvider({ value, children }: { value?: FramesProp | undefined; children?: ReactNode }) {
  return createElement(FramesContext.Provider, { value: value ?? FALLBACK }, children);
}

export function useFrameFacts(id: string): FrameFacts | null {
  return useStore(useContext(FramesContext).store, (s) => selectFrame(s, id));
}

export function useThemeAsked(id: string): ShownTheme | null {
  return useStore(useContext(FramesContext).store, (s) => themeAsked(s, id));
}

export function useHasThemes(): boolean {
  return useStore(useContext(FramesContext).store, hasThemes);
}

export function useThemeShown(id: string): ShownTheme | null {
  return useStore(useContext(FramesContext).store, (s) => themeShown(s, id));
}

const osDark = () => globalThis.matchMedia?.("(prefers-color-scheme: dark)");
const onOsScheme = (cb: () => void) => {
  const q = osDark();
  q?.addEventListener?.("change", cb);
  return () => q?.removeEventListener?.("change", cb);
};
const readOsScheme = (): ShownTheme => (osDark()?.matches ? "dark" : "light");

/** The theme the canvas shows the app in: the picked one, else what the page at hand says, else any page. */
export function useCanvasTheme(at: string | null): ShownTheme {
  const os = useSyncExternalStore(onOsScheme, readOsScheme, readOsScheme);
  return useStore(useContext(FramesContext).store, (s) => {
    const said = (at ? themeShown(s, at) : null) ?? s.appTheme ?? Object.values(s.shown)[0];
    return said ?? (s.viewports.darkMode.mechanism === "media" ? os : "light");
  });
}

/**
 * What an <iframe> of the app needs to come up in the theme its page is put into: the window name the overlay reads
 * (overlay force-theme.ts), and the scheme its media queries see. Without one that is the computer's, never the
 * editor's own, which a frame would otherwise take over from the page round it while its picture does not.
 */
export function useAppLook(id: string): { name?: string; colorScheme: ShownTheme } {
  const os = useSyncExternalStore(onOsScheme, readOsScheme, readOsScheme);
  const asked = useThemeAsked(id);
  return asked ? { name: `inspa-theme:${asked}`, colorScheme: asked } : { colorScheme: os };
}

/** The facts store itself, for a reader that needs the latest facts outside a render (SY-2's announcement). */
export function useFramesStore(): FramesStore {
  return useContext(FramesContext).store;
}

export function useAppViewports(): AppViewports {
  return useStore(useContext(FramesContext).store, (s) => s.viewports);
}

export function useBuildFact(): BuildFact {
  return useStore(useContext(FramesContext).store, (s) => s.build);
}

/** Why an edit isn't in the frames yet (`FramesData.updates`), or null. */
export function useFrameUpdates(): string | null {
  return useStore(useContext(FramesContext).store, (s) => s.updates);
}

export function useFrameCommands(): FrameCommands {
  return useContext(FramesContext).commands ?? NO_COMMANDS;
}
