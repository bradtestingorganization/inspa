/**
 * The new editor's frames, host side (#486; master doc › E04 Frames, FR-1, FR-2, FR-9): feeds the editor's frame
 * facts and app viewports, and turns its frame commands into writes of the canvas layout.
 *
 * Writes go through the existing `api.saveWorkspace` (packages/ui/src/api/canvas.ts), the smallest safe write path
 * until the canvas document is a Yjs doc (docs/architecture.md): each write reads the layout fresh, changes the one
 * screen (or scratch draft) and saves. The doc store is mirrored at once, so the frame stays where it was dropped; a
 * failed read or save puts the frame back where it was. The viewports are `GET /api/app/viewports` (#441, #453).
 */
import {
  createFramesStore,
  DEFAULT_VIEWPORTS,
  type AppViewports,
  type DocStore,
  type Frame,
  type FrameCommands,
  type FrameFacts,
  type FramesProp,
} from "@inspa/editor";
import { useEffect, useMemo, useState } from "react";
import type { InspaApi } from "../api.js";
import type { Screen, WorkspaceDoc } from "../canvasModel.js";
import { SCREEN_VIEWPORTS } from "../canvasModel.js";

/** The frames' facts as the layout says them: a route frame per screen, a draft per scratch draft. */
export function factsOf(ws: WorkspaceDoc): Record<string, FrameFacts> {
  const out: Record<string, FrameFacts> = {};
  for (const s of ws.screens) {
    out[s.id] = { states: [], current: null, viewport: s.w, theme: themeOf(s.theme), status: { kind: "live" }, kind: "route" };
  }
  for (const d of ws.scratch ?? []) {
    if (d.kind !== "draft") continue;
    out[d.id] = { states: [], current: null, viewport: d.w, theme: "system", status: { kind: "live" }, kind: "draft" };
  }
  return out;
}

const themeOf = (t: string | undefined): FrameFacts["theme"] => (t === "light" || t === "dark" ? t : "system");

/** A screen's viewport class for a new size: its preset when the size is one, else `custom`. */
function viewportFor(w: number, h: number): Screen["viewport"] {
  return SCREEN_VIEWPORTS.find((v) => v.w === w && v.h === h)?.id ?? "custom";
}

type Change = { x?: number; y?: number; w?: number; h?: number; name?: string };

/** The layout with one frame changed: a screen's place, size or label, or a scratch draft's place, size or name. */
export function withFrame(ws: WorkspaceDoc, id: string, c: Change): WorkspaceDoc | null {
  const i = ws.screens.findIndex((s) => s.id === id);
  if (i >= 0) {
    const s = ws.screens[i]!;
    const { name, ...box } = c;
    const next: Screen = { ...s, ...box, ...(name !== undefined ? { label: name } : {}) };
    if (c.w !== undefined || c.h !== undefined) next.viewport = viewportFor(next.w, next.h);
    return { ...ws, screens: ws.screens.map((x, j) => (j === i ? next : x)) };
  }
  const scratch = ws.scratch ?? [];
  const j = scratch.findIndex((d) => d.id === id && d.kind === "draft");
  if (j < 0) return null;
  return { ...ws, scratch: scratch.map((d, k) => (k === j ? { ...d, ...c } : d)) };
}

/** The doc store's frames with one frame changed, as the editor draws it at once (before the save answers). */
export function framesWith(frames: readonly Frame[], id: string, c: Change): Frame[] {
  return frames.map((f) => (f.id === id ? { ...f, ...c } : f));
}

async function fetchViewports(): Promise<AppViewports> {
  const r = await fetch("/api/app/viewports");
  if (!r.ok) throw new Error(`viewports: ${r.status}`);
  const v = (await r.json()) as Partial<AppViewports>;
  return {
    breakpoints: Array.isArray(v.breakpoints) ? v.breakpoints : [],
    presets: Array.isArray(v.presets) && v.presets.length ? v.presets : DEFAULT_VIEWPORTS.presets,
    darkMode: v.darkMode && typeof v.darkMode.has === "boolean" ? v.darkMode : { has: false },
  };
}

/** The editor's `frames` prop: the facts store, fed from the layout and the app's viewports, and the frame commands. */
export function useHostFrames(api: InspaApi, doc: DocStore, viewports: () => Promise<AppViewports> = fetchViewports): FramesProp {
  const [store] = useState(() => createFramesStore());

  useEffect(() => {
    let live = true;
    api.getWorkspace?.().then(
      (r) => live && store.getState().mirror({ frames: factsOf(r.workspace) }),
      () => undefined,
    );
    viewports().then(
      (v) => live && store.getState().mirror({ viewports: v }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, store, viewports]);

  const commands = useMemo<FrameCommands>(() => {
    if (!api.getWorkspace || !api.saveWorkspace) return {};
    const write = async (id: string, c: Change) => {
      // At once, before the read: the frame stays where it was dropped. The drag wrote its place to the DOM only, so a
      // rollback must be a real change of the frame's props for React to put it back.
      const before = doc.getState().frames;
      doc.getState().mirror({ frames: framesWith(before, id, c) });
      const facts = store.getState().frames;
      try {
        const { workspace } = await api.getWorkspace!();
        const next = withFrame(workspace, id, c);
        if (!next) throw new Error(`no frame ${id} in the layout`);
        store.getState().mirror({ frames: factsOf(next) });
        await api.saveWorkspace!(next);
      } catch {
        // The read, the frame or the save failed: the frame goes back, visibly (docs/polish.md).
        doc.getState().mirror({ frames: before });
        store.getState().mirror({ frames: facts });
      }
    };
    return {
      move: (id, x, y) => void write(id, { x, y }),
      resize: (id, w, h) => void write(id, { w, h }),
      rename: (id, name) => void write(id, { name }),
    };
  }, [api, doc, store]);

  return useMemo(() => ({ store, commands }), [store, commands]);
}
