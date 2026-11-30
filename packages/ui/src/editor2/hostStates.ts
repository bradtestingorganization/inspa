/**
 * The state chip's host half (FR-3, #560; master doc › E04 Frames): which states each route frame can show, and
 * `FrameCommands.switchState`.
 *
 * - The states are the app's fixture states: what its overlay declares in `inspa:ready` (`dataStates`, #291: a query
 *   parameter and its values, Ledgerly's `?state=empty|error`), then the held request states Loading and Request error
 *   (#307), after the live data. Until a frame says `inspa:ready` only the held ones and the live data are listed.
 *   Pinned states (FR-10) and per-state thumbnails (engine #440) are not fed yet.
 * - `switchState` saves the screen's `dataState` in the canvas layout (`api.saveWorkspace`, as FR-1's writes do) and
 *   points that one frame at the state's route (`screenRoute`, the old shell's: the app's query parameter, or a held
 *   request). Its neighbours don't change. A failed save puts the frame back.
 * - A frame saved in a declared state loads its plain route first (the editor host doesn't know the declaration until
 *   a frame says `inspa:ready`); once it is known the frame is pointed at the state's route.
 */
import { fixtureStates, type DocStore, type FrameCommands, type FrameFacts, type FramesProp } from "@inspa/editor";
import { useEffect, useMemo, useRef } from "react";
import type { InspaApi } from "../api.js";
import { screenRoute, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { type DataStates, parseDataStates } from "../protocol.js";

/** The layout with screen `id` in data state `state` ("" for the live data). Null when there is no such screen. */
export function withDataState(ws: WorkspaceDoc, id: string, state: string): WorkspaceDoc | null {
  const i = ws.screens.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const { dataState: _old, ...rest } = ws.screens[i]!;
  const next = state ? { ...rest, dataState: state } : rest;
  return { ...ws, screens: ws.screens.map((s, j) => (j === i ? next : s)) };
}

/** The frame's `src` for `route`, on the origin its current `src` loads from. Null when it has none. */
export function srcFor(src: string | null | undefined, route: string): string | null {
  if (!src) return null;
  try {
    return new URL(route, src).toString();
  } catch {
    return null;
  }
}

/** Each route frame's facts with the app's states listed. Unchanged frames keep their object. */
export function withStates(frames: Readonly<Record<string, FrameFacts>>, decl: DataStates | null): Record<string, FrameFacts> {
  const states = fixtureStates(decl);
  const key = JSON.stringify(states);
  const out: Record<string, FrameFacts> = {};
  for (const [id, f] of Object.entries(frames)) {
    out[id] = f.kind === "route" && !id.includes("~") && JSON.stringify(f.states) !== key ? { ...f, states } : f;
  }
  return out;
}

export function stateCommands(api: InspaApi, doc: DocStore, frames: FramesProp, decl: () => DataStates | null): FrameCommands {
  if (!api.getWorkspace || !api.saveWorkspace) return {};
  const store = frames.store;
  const point = (id: string, route: string) => {
    const d = doc.getState();
    const f = d.frames.find((x) => x.id === id);
    const src = srcFor(f?.src, route);
    if (!f || !src || src === f.src) return;
    d.mirror({ frames: d.frames.map((x) => (x.id === id ? { ...x, src } : x)) });
  };
  return {
    switchState: (id, state) => {
      const before = store.getState().frames[id];
      if (!before || before.kind !== "route") return;
      const route = doc.getState().frames.find((x) => x.id === id)?.route;
      if (route === undefined) return;
      const was = before.current ?? "";
      store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...before, current: state || null } } });
      point(id, screenRoute({ route, dataState: state } as Screen, decl()));
      void (async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          const next = withDataState(workspace, id, state);
          if (!next) throw new Error(`no screen ${id}`);
          await api.saveWorkspace!(next);
        } catch {
          // Not saved: the chip and the frame go back to what they were (docs/polish.md: a failed write shows).
          const now = store.getState().frames[id];
          if (now) store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...now, current: was || null } } });
          point(id, screenRoute({ route, dataState: was } as Screen, decl()));
        }
      })();
    },
  };
}

/** `frames` with the states listed on every route frame and `switchState` merged in. */
export function useHostStates(frames: FramesProp, api: InspaApi, doc: DocStore): FramesProp {
  const decl = useRef<DataStates | null>(null);
  useEffect(() => {
    const store = frames.store;
    const sync = () => {
      const cur = store.getState().frames;
      const next = withStates(cur, decl.current);
      if (Object.entries(next).some(([id, f]) => f !== cur[id])) store.getState().mirror({ frames: next });
    };
    /** Frames saved in a declared state load their plain route until the declaration is known: point them now. */
    const repoint = () => {
      const d = doc.getState();
      const facts = store.getState().frames;
      let changed = false;
      const list = d.frames.map((f) => {
        const cur = facts[f.id]?.current;
        if (!cur || f.draft) return f;
        const src = srcFor(f.src, screenRoute({ route: f.route, dataState: cur } as Screen, decl.current));
        if (!src || src === f.src) return f;
        changed = true;
        return { ...f, src };
      });
      if (changed) d.mirror({ frames: list });
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as { type?: unknown; dataStates?: unknown } | null;
      if (!m || m.type !== "inspa:ready") return;
      // Only a frame of this canvas speaks for the app.
      const fromFrame = [...document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe")].some((el) => el.contentWindow === e.source);
      if (!fromFrame) return;
      const next = parseDataStates(m.dataStates);
      if (JSON.stringify(next) === JSON.stringify(decl.current)) return;
      decl.current = next;
      sync();
      repoint();
    };
    window.addEventListener("message", onMessage);
    sync();
    repoint();
    // The declaration can come before the layout feed has given the frame its saved state (or its `src`): point the
    // frames again whenever either changes. `repoint` writes only when a `src` is wrong, so this settles.
    const off = store.subscribe(() => {
      sync();
      repoint();
    });
    const offDoc = doc.subscribe(repoint);
    return () => {
      window.removeEventListener("message", onMessage);
      off();
      offDoc();
    };
  }, [frames.store, doc]);

  return useMemo(() => ({ ...frames, commands: { ...frames.commands, ...stateCommands(api, doc, frames, () => decl.current) } }), [frames, api, doc]);
}
