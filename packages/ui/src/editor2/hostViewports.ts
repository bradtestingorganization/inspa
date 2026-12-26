/**
 * The size and theme chips' host half (FR-5, FR-6, #560; master doc › E04 Frames): the `FrameCommands` slots the v2
 * editor's size and theme chips call, added on top of `useHostFrames`'s (which already feeds `app.viewports` and
 * saves `resize`).
 *
 * - `setTheme`: saves the screen's `theme` in the canvas layout (`api.saveWorkspace`, as FR-1's writes do) and forces
 *   it in that one frame with the overlay's `inspa:force-theme` (a theme name, or null for the system's). The app is
 *   on its own origin, so the host only posts to the frame's window; the overlay applies it through the mechanism it
 *   detected (class, attribute, or rewriting `prefers-color-scheme` rules). The editor's own theme is never touched
 *   (SY-4). A frame that loads again (a reload, a route change) gets its saved theme again.
 * - `setAppTheme`: the theme every page without its own is looked at in, kept in this browser. Until one is picked each
 *   page shows the app's own, and says which that is (`inspa:themes`): the pictures of pages that aren't live follow it.
 * - `addSized` (⌥-pick in the size menu): a copy of the screen at that width, placed beside it in free space.
 */
import { themeAsked, type DocStore, type FrameCommands, type FrameFacts, type FramesProp, type ShownTheme } from "@inspa/editor";
import { useEffect, useMemo, useRef } from "react";
import type { InspaApi } from "../api.js";
import { newId, placeScreen, screenTitle, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { PROTOCOL_VERSION } from "../protocol.js";
import { factsOf } from "./hostFrames.js";
import { frameIframe } from "./hostFrameMenu.js";
import { frameIdOfWindow } from "./hostFrameStatus.js";
import { layoutTurn } from "./layoutTurn.js";
import { saveAppTheme } from "./projectState.js";

type FrameTheme = FrameFacts["theme"];

/** How long a page's own theme must hold before the canvas believes it: many write one as they load and another a moment later. */
export const THEME_SETTLE_MS = 300;

/** The layout with screen `id`'s theme set (System takes the field away). Null when there is no such screen. */
export function withTheme(ws: WorkspaceDoc, id: string, theme: FrameTheme): WorkspaceDoc | null {
  const i = ws.screens.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const { theme: _old, ...rest } = ws.screens[i]!;
  const next: Screen = theme === "system" ? rest : { ...rest, theme };
  return { ...ws, screens: ws.screens.map((s, j) => (j === i ? next : s)) };
}

/** The layout with a copy of screen `id` at `w` × `h`, placed beside it in free space; null when there is no such screen. */
export function withSized(ws: WorkspaceDoc, id: string, w: number, h: number): { ws: WorkspaceDoc; screen: Screen } | null {
  const src = ws.screens.find((s) => s.id === id);
  if (!src) return null;
  const size = { w, h };
  const { label: _l, ...base } = src;
  const screen: Screen = { ...base, id: newId(ws.screens), viewport: "custom", ...size, ...placeScreen(ws, size, src) };
  const at = ws.screens.indexOf(src) + 1;
  return { ws: { ...ws, screens: [...ws.screens.slice(0, at), screen, ...ws.screens.slice(at)] }, screen };
}

/** Tell frame `id`'s overlay which theme to show, null for the app's own. False when the frame has no window yet. */
export function postTheme(root: ParentNode, id: string, theme: ShownTheme | null): boolean {
  const win = frameIframe(root, id)?.contentWindow;
  if (!win) return false;
  try {
    win.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme }, "*");
    return true;
  } catch {
    return false;
  }
}

function pickAppTheme(frames: FramesProp, theme: ShownTheme): void {
  saveAppTheme(theme);
  frames.store.getState().mirror({ appTheme: theme });
}

export function viewportCommands(api: InspaApi, doc: DocStore, frames: FramesProp, root: ParentNode): FrameCommands {
  const store = frames.store;
  const setAppTheme = (theme: ShownTheme) => pickAppTheme(frames, theme);
  if (!api.getWorkspace || !api.saveWorkspace) return { setAppTheme };
  return {
    setAppTheme,
    setTheme: (id, theme) => {
      const before = store.getState().frames[id];
      if (before) store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...before, theme } } });
      postTheme(root, id, themeAsked(store.getState(), id));
      void layoutTurn(api, async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          const next = withTheme(workspace, id, theme);
          if (!next) throw new Error(`no screen ${id}`);
          await api.saveWorkspace!(next);
        } catch {
          // Not saved: the chip and the frame go back to what they were (docs/polish.md: a failed write shows).
          if (before) {
            store.getState().mirror({ frames: { ...store.getState().frames, [id]: before } });
            postTheme(root, id, themeAsked(store.getState(), id));
          }
        }
      });
    },
    addSized: (id, w, h) => {
      void layoutTurn(api, async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          const made = withSized(workspace, id, w, h);
          if (!made) return;
          await api.saveWorkspace!(made.ws);
          const src = doc.getState().frames.find((f) => f.id === id);
          if (src) {
            const { screen: s } = made;
            doc.getState().mirror({ frames: [...doc.getState().frames, { ...src, name: screenTitle(s), id: s.id, x: s.x, y: s.y, w: s.w, h: s.h }] });
          }
          store.getState().mirror({ frames: factsOf(made.ws) });
        } catch {
          // Nothing was added; the canvas stays as it was.
        }
      });
    },
  };
}

/** `frames` with the size and theme chips' slots merged in, and each frame's saved theme forced again when it loads. */
export function useHostViewports(frames: FramesProp, api: InspaApi, doc: DocStore): FramesProp {
  const commands = useRef<FrameCommands>(null);
  useEffect(() => {
    const { store } = frames;
    const again = (id: string) => {
      const theme = themeAsked(store.getState(), id);
      if (theme) postTheme(document, id, theme);
    };
    // An iframe's load does not bubble, but a capture listener on the document still sees it.
    const onLoad = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.tagName !== "IFRAME") return;
      const id = el.closest<HTMLElement>("[data-frame]")?.dataset.frame;
      if (id) again(id);
    };
    const said = new Map<string, ShownTheme | null>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      const shown: Record<string, ShownTheme> = {};
      // A page that is no longer live said it before the app's own switch may have been used on another one.
      for (const [id, t] of Object.entries(store.getState().shown)) if (frameIframe(document, id)) shown[id] = t;
      for (const [id, t] of said) {
        if (t) shown[id] = t;
        else delete shown[id];
      }
      said.clear();
      store.getState().mirror({ shown });
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as { type?: unknown; forced?: unknown; current?: unknown; picked?: unknown } | null;
      if (m?.type !== "inspa:themes" || !e.source) return;
      const id = frameIdOfWindow(document, e.source);
      if (!id) return;
      const current = m.current === "light" || m.current === "dark" ? m.current : null;
      // The app's own switch, used in the page while a theme is picked here: the canvas follows it.
      if (m.picked === true && current) {
        if ((store.getState().frames[id]?.theme ?? "system") !== "system") commands.current?.setTheme?.(id, current);
        else pickAppTheme(frames, current);
        return;
      }
      if (m.forced !== null) return;
      said.set(id, current);
      clearTimeout(timer);
      timer = setTimeout(settle, THEME_SETTLE_MS);
    };
    document.addEventListener("load", onLoad, true);
    window.addEventListener("message", onMessage);
    // A theme picked, or learnt after the frame loaded (the layout read answers late), is forced then.
    const sent = new Map<string, ShownTheme | null>();
    const sync = () => {
      const s = store.getState();
      for (const id of Object.keys(s.frames)) {
        const theme = themeAsked(s, id);
        if (theme !== (sent.get(id) ?? null) && postTheme(document, id, theme)) sent.set(id, theme);
      }
    };
    sync();
    const off = store.subscribe(sync);
    return () => {
      document.removeEventListener("load", onLoad, true);
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      off();
    };
  }, [frames.store]);

  const prop = useMemo(() => ({ ...frames, commands: { ...frames.commands, ...viewportCommands(api, doc, frames, document) } }), [frames, api, doc]);
  commands.current = prop.commands;
  return prop;
}
