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
 * - `addSized` (⌥-pick in the size menu): a copy of the screen at that width, placed beside it in free space.
 */
import type { DocStore, FrameCommands, FrameFacts, FramesProp } from "@inspa/editor";
import { useEffect, useMemo } from "react";
import type { InspaApi } from "../api.js";
import { newId, placeScreen, screenTitle, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { PROTOCOL_VERSION } from "../protocol.js";
import { factsOf } from "./hostFrames.js";
import { frameIframe } from "./hostFrameMenu.js";
import { layoutTurn } from "./layoutTurn.js";

type FrameTheme = FrameFacts["theme"];

/** What the overlay is told for a frame theme: a theme name, or null for the system's. */
export const forced = (t: FrameTheme): string | null => (t === "system" ? null : t);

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

/** Tell frame `id`'s overlay which theme to show. False when the frame has no window yet. */
export function postTheme(root: ParentNode, id: string, theme: FrameTheme): boolean {
  const win = frameIframe(root, id)?.contentWindow;
  if (!win) return false;
  try {
    win.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: forced(theme) }, "*");
    return true;
  } catch {
    return false;
  }
}

export function viewportCommands(api: InspaApi, doc: DocStore, frames: FramesProp, root: ParentNode): FrameCommands {
  if (!api.getWorkspace || !api.saveWorkspace) return {};
  const store = frames.store;
  return {
    setTheme: (id, theme) => {
      const before = store.getState().frames[id];
      if (before) store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...before, theme } } });
      postTheme(root, id, theme);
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
            postTheme(root, id, before.theme);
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
  useEffect(() => {
    // An iframe's load does not bubble, but a capture listener on the document still sees it.
    const onLoad = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.tagName !== "IFRAME") return;
      const id = el.closest<HTMLElement>("[data-frame]")?.dataset.frame;
      const theme = id ? frames.store.getState().frames[id]?.theme : undefined;
      if (id && theme && theme !== "system") postTheme(document, id, theme);
    };
    document.addEventListener("load", onLoad, true);
    // A theme the facts learn after the frame loaded (the layout read answers late) is forced then.
    const sent = new Map<string, FrameTheme>();
    const sync = () => {
      for (const [id, f] of Object.entries(frames.store.getState().frames)) {
        const was = sent.get(id) ?? "system";
        if (f.theme !== was && postTheme(document, id, f.theme)) sent.set(id, f.theme);
      }
    };
    sync();
    const off = frames.store.subscribe(sync);
    return () => {
      document.removeEventListener("load", onLoad, true);
      off();
    };
  }, [frames.store]);

  return useMemo(() => ({ ...frames, commands: { ...frames.commands, ...viewportCommands(api, doc, frames, document) } }), [frames, api, doc]);
}
