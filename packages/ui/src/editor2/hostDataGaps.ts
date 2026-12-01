/**
 * The Missing data chip's host half (DA-6; master doc › Architecture 3 · Data without a backend): what the overlay
 * says about calls no fixture answers goes into the editor's per-frame list, and the chip's two actions call the daemon.
 *
 * - `inspa:data-gaps` (the page's whole list) -> `setFrameGaps`; `inspa:ready` (a page load) -> `clearFrameGaps`.
 * - `generateData`: `POST /api/data/generate { endpoints: keys }` (DA-4). `{ error: "no-agent" }` is the chip's
 *   "Connect an agent in Settings"; a 404 (a daemon without the route) is "not available", never a crash.
 * - DA-7: `inspa:data-dirty` (the page's edits, in memory) -> `setFrameDirty`. `resetData` tells the overlay (`inspa:data-reset`)
 *   and loads the frame again; `saveDataState` is `POST /api/data/save-state` (then the state list is read again, `STATES_CHANGED`);
 *   `setDataSlow` is `inspa:data-slow` to the frame and the chip's flag.
 * - `saveFixture`: `POST /api/data/fixture { key, body, status? }` (writes `data/<key>.json` by hand). Both then load
 *   the frame again, so it asks for its data on the new fixtures (the worker re-reads them within a second).
 */
import { clearFrameDirty, clearFrameGaps, setFrameDirty, setFrameGaps, setFrameSlow, type DataGap, type DataResult, type FrameCommands } from "@inspa/editor";
import { DataDirtyMessageSchema, DataGapsMessageSchema } from "@inspa/protocol";
import { useEffect } from "react";
import { PROTOCOL_VERSION } from "../protocol.js";
import { frameIdOfWindow } from "./hostFrameStatus.js";

type Post = (path: string, body: unknown) => Promise<{ status: number; ok: boolean; json: unknown }>;

const post: Post = async (path, body) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, ok: r.ok, json: await r.json().catch(() => ({})) };
};

const field = (v: unknown, k: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined);

/** One daemon answer as the chip's result. */
export function dataResult(r: { status: number; ok: boolean; json: unknown }): DataResult {
  if (r.ok && field(r.json, "error") === undefined) return { ok: true };
  const error = field(r.json, "error");
  if (error === "no-agent") return { ok: false, reason: "no-agent" };
  if (r.status === 404 || r.status === 405) return { ok: false, reason: "unavailable" };
  const message = typeof error === "string" ? error : field(r.json, "message");
  return { ok: false, reason: "error", ...(typeof message === "string" ? { message } : {}) };
}

/** Fired on `window` when a state was saved: the state list (hostStates.ts) reads the daemon's again. */
export const STATES_CHANGED = "inspa:data-states-changed";

export function dataCommands(
  reload: (id: string) => unknown,
  send: Post = post,
  frameWindow: (id: string) => Window | null | undefined = () => null,
): Pick<FrameCommands, "generateData" | "saveFixture" | "resetData" | "saveDataState" | "setDataSlow"> {
  const run = async (path: string, body: unknown, id: string): Promise<DataResult> => {
    let result: DataResult;
    try {
      result = dataResult(await send(path, body));
    } catch {
      return { ok: false, reason: "error", message: "inspa couldn't be reached." };
    }
    if (result.ok) reload(id);
    return result;
  };
  return {
    generateData: (id, keys) => run("/api/data/generate", { endpoints: keys }, id),
    saveFixture: (id, key, body, status) => run("/api/data/fixture", { key, body, ...(status ? { status } : {}) }, id),
    resetData: (id) => {
      frameWindow(id)?.postMessage({ type: "inspa:data-reset", version: PROTOCOL_VERSION }, "*");
      clearFrameDirty(id);
      reload(id);
    },
    // No reload: the frame already shows the edits, and the new state is only a name in the list.
    saveDataState: async (_id, name, files) => {
      try {
        const r = dataResult(await send("/api/data/save-state", { name, files }));
        if (r.ok && typeof window !== "undefined") window.dispatchEvent(new Event(STATES_CHANGED));
        return r;
      } catch {
        return { ok: false, reason: "error", message: "inspa couldn't be reached." };
      }
    },
    setDataSlow: (id, on) => {
      setFrameSlow(id, on);
      frameWindow(id)?.postMessage({ type: "inspa:data-slow", version: PROTOCOL_VERSION, on }, "*");
    },
  };
}

/** The gaps and page loads the overlays report, per frame. */
export function useHostDataGaps(): void {
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const type = field(e.data, "type");
      if (type !== "inspa:data-gaps" && type !== "inspa:data-dirty" && type !== "inspa:ready") return;
      const id = e.source ? frameIdOfWindow(document, e.source) : null;
      if (!id) return;
      if (type === "inspa:ready") {
        clearFrameDirty(id);
        return clearFrameGaps(id);
      }
      if (type === "inspa:data-dirty") {
        const d = DataDirtyMessageSchema.safeParse(e.data);
        if (d.success) setFrameDirty(id, d.data.count, d.data.files.map((f) => ({ key: f.key, body: f.body })));
        return;
      }
      const m = DataGapsMessageSchema.safeParse(e.data);
      if (m.success) setFrameGaps(id, m.data.gaps as DataGap[]);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}
