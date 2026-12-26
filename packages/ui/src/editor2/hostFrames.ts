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
import { pinnedFrames, SCREEN_VIEWPORTS, stateFrames } from "../canvasModel.js";
import { blankDraftsOf, renameDraft, withBlankDrafts } from "../blankDraftModel.js";
import { notesFollow } from "./hostNotes.js";
import { axisFrames, readAxes, withSpread } from "./hostSpread.js";
import { layoutTurn } from "./layoutTurn.js";
import { readAppTheme } from "./projectState.js";

/** The frames' facts as the layout says them, with this person's Spread (FR-7): a route frame per screen, a draft per scratch draft. */
export function factsOf(file: WorkspaceDoc): Record<string, FrameFacts> {
  const axes = readAxes();
  const ws = withSpread(file, undefined, axes);
  const out: Record<string, FrameFacts> = {};
  for (const s of ws.screens) {
    out[s.id] = { states: [], current: s.dataState || null, viewport: s.w, theme: themeOf(s.theme), status: { kind: "live" }, kind: "route" };
  }
  for (const s of ws.screens) {
    for (const r of stateFrames(s))
      out[`${s.id}~state-${r.state}`] = { states: [], current: r.state, viewport: r.w, theme: themeOf(s.theme), status: { kind: "live" }, kind: "route" };
    for (const r of pinnedFrames(s))
      out[`${s.id}~pin-${r.pin.id}`] = { states: [], current: null, viewport: r.w, theme: themeOf(s.theme), status: { kind: "live" }, kind: "pinned" };
    // A spread size or theme frame's scope is its own viewport and theme (FR-7), for the inspector's scope chip.
    for (const r of axisFrames(s, axes[s.id]))
      out[r.id] = { states: [], current: r.state ?? (s.dataState || null), viewport: r.viewport, theme: r.theme, status: { kind: "live" }, kind: "route" };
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

type Change = { x?: number; y?: number; w?: number; h?: number; name?: string; route?: string };

/**
 * The layout with one frame changed: a screen's place, size or label, or a scratch draft's place, size or name.
 * `notes`: the canvas notes anchored to this frame in the doc store, which move with it (`notesFollow`).
 */
export function withFrame(ws: WorkspaceDoc, id: string, c: Change, notes?: readonly string[]): WorkspaceDoc | null {
  const i = ws.screens.findIndex((s) => s.id === id);
  if (i >= 0) {
    const s = ws.screens[i]!;
    const { name, ...box } = c;
    const next: Screen = { ...s, ...box, ...(name !== undefined ? { label: name } : {}) };
    if (c.w !== undefined || c.h !== undefined) next.viewport = viewportFor(next.w, next.h);
    // A frame's canvas notes (FR-16) move with it, in the same save.
    return notesFollow(ws, { ...ws, screens: ws.screens.map((x, j) => (j === i ? next : x)) }, id, notes);
  }
  // A blank draft (#236): `bd:<id>`; its label is its folder name.
  if (id.startsWith("bd:")) {
    const drafts = blankDraftsOf(ws);
    if (!drafts.some((d) => `bd:${d.id}` === id)) return null;
    const { name, route: _route, ...box } = c;
    const moved = drafts.map((d) => (`bd:${d.id}` === id ? { ...d, ...box } : d));
    return withBlankDrafts(ws, name ? renameDraft(moved, id.slice(3), name) : moved);
  }
  // A component placed from the Design system sheet moves like a screen (its box only).
  const k = (ws.components ?? []).findIndex((x) => x.id === id);
  if (k >= 0) {
    const { x, y, w, h } = c;
    return {
      ...ws,
      components: ws.components!.map((n, m) =>
        m === k
          ? { ...n, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}), ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}) }
          : n,
      ),
    };
  }
  const scratch = ws.scratch ?? [];
  const j = scratch.findIndex((d) => d.id === id && d.kind === "draft");
  if (j < 0) return null;
  return notesFollow(ws, { ...ws, scratch: scratch.map((d, k) => (k === j ? { ...d, ...c } : d)) }, id, notes);
}

/** The doc store's frames with one frame changed, as the editor draws it at once (before the save answers). */
export function framesWith(frames: readonly Frame[], id: string, c: Change): Frame[] {
  const was = frames.find((f) => f.id === id);
  const dx = was && c.x !== undefined ? c.x - was.x : 0;
  const dy = was && c.y !== undefined ? c.y - was.y : 0;
  // Its spread and pinned states ride with it (FR-7, FR-10).
  return frames.map((f) => (f.id === id ? { ...f, ...c } : f.stateOf === id && (dx || dy) ? { ...f, x: f.x + dx, y: f.y + dy } : f));
}

/** The values `c` would change on frame `f`, as they are now: the change that undoes it. */
export function undo(f: Frame, c: Change): Change {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(c)) out[k] = (f as unknown as Record<string, unknown>)[k];
  return out as Change;
}

/**
 * Frames that are not screens of the layout (a spread or pinned state, a take, an explore draft) have no place in the
 * layout file: where the person put them is kept in this browser, by frame id, and put back whenever the frames are fed.
 */
const BOX_KEY = "inspa.editor.frameBoxes";
type Box = { x?: number; y?: number; w?: number; h?: number };
function readBoxes(): Record<string, Box> {
  try {
    return JSON.parse(localStorage.getItem(BOX_KEY) ?? "{}") as Record<string, Box>;
  } catch {
    return {};
  }
}
export const isLoose = (id: string) => id.includes("~") || id.startsWith("explore:");
export function setBox(id: string, c: Box): void {
  try {
    localStorage.setItem(BOX_KEY, JSON.stringify({ ...readBoxes(), [id]: { ...readBoxes()[id], ...c } }));
  } catch {
    /* kept for this visit only */
  }
}
/** `frames` with each loose frame at the box the person gave it. */
export function withBoxes(frames: Frame[]): Frame[] {
  const boxes = readBoxes();
  return frames.map((f) => (isLoose(f.id) && boxes[f.id] ? { ...f, ...boxes[f.id] } : f));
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
  const [store] = useState(() => createFramesStore({ appTheme: readAppTheme() }));

  useEffect(() => {
    let live = true;
    // Pages laid out after the first read (a first open's, or added later) get their facts too: without them a page
    // shows no crash, no states and no size.
    let read = false;
    const asked = new Set<string>();
    const look = () => {
      if (!live || !read) return;
      const fresh = doc.getState().frames.filter((f) => !isLoose(f.id) && !store.getState().frames[f.id] && !asked.has(f.id));
      if (!fresh.length) return;
      for (const f of fresh) asked.add(f.id);
      api.getWorkspace!().then(
        (r) => live && store.getState().mirror({ frames: { ...factsOf(r.workspace), ...store.getState().frames } }),
        () => fresh.forEach((f) => asked.delete(f.id)),
      );
    };
    const off = doc.subscribe((s, prev) => void (s.frames !== prev.frames && look()));
    api.getWorkspace?.().then(
      (r) => {
        if (live) store.getState().mirror({ frames: factsOf(r.workspace) });
        read = true;
        look();
      },
      () => void (read = true),
    );
    viewports().then(
      (v) => live && store.getState().mirror({ viewports: v }),
      () => undefined,
    );
    return () => {
      live = false;
      off();
    };
  }, [api, doc, store, viewports]);

  const commands = useMemo<FrameCommands>(() => {
    if (!api.getWorkspace || !api.saveWorkspace) return {};
    // The saves go one after another: each reads the layout the one before it saved, so several moves made at once
    // (Arrange by flow moves every frame, E05 FR-15) all land instead of the last one overwriting the others.
    const write = (id: string, c: Change) => {
      // At once, before the read: the frame stays where it was dropped. The drag wrote its place to the DOM only, so a
      // rollback must be a real change of the frame's props for React to put it back.
      // A rollback puts back only what this write changed on this one frame, so a write to another frame made while
      // this one was saving stays.
      const was = doc.getState().frames.find((f) => f.id === id);
      const back = was ? undo(was, c) : null;
      doc.getState().mirror({ frames: framesWith(doc.getState().frames, id, c) });
      const facts = store.getState().frames[id];
      // The notes this frame carries are the ones the editor anchored to it (FR-16), not whatever the layout has under
      // its old place: read now, while the doc store still says which they are.
      const notes = doc.getState().notes.flatMap((n) => (n.anchor?.frame === id ? [n.id] : []));
      return layoutTurn(api, async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          const next = withFrame(workspace, id, c, notes);
          if (!next && isLoose(id)) return setBox(id, c);
          if (!next) throw new Error(`no frame ${id} in the layout`);
          store.getState().mirror({ frames: factsOf(next) });
          await api.saveWorkspace!(next);
        } catch {
          // The read, the frame or the save failed: the frame goes back, visibly (docs/polish.md).
          if (back) doc.getState().mirror({ frames: framesWith(doc.getState().frames, id, back) });
          if (facts) store.getState().mirror({ frames: { ...store.getState().frames, [id]: facts } });
        }
      });
    };
    return {
      move: (id, x, y) => void write(id, { x, y }),
      resize: (id, w, h) => void write(id, { w, h }),
      rename: (id, name) => void write(id, { name }),
      // SR-3 (#1140): Keep the page a screen landed on as its route (a layout screen only).
      keepRoute: (id, route) => {
        if (route.startsWith("/") && doc.getState().frames.some((f) => f.id === id && !f.draft && f.route)) void write(id, { route });
      },
    };
  }, [api, doc, store]);

  return useMemo(() => ({ store, commands }), [store, commands]);
}
