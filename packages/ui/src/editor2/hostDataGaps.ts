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

/** Fired on `window` with a {@link DataRunDetail} each time the generate run moves: the runs tray (hostRuns.ts) shows it as a card. */
export const DATA_RUN_EVENT = "inspa:data-run";

export interface DataRunDetail {
  id: string;
  label: string;
  state: "running" | "landed" | "failed";
  agent?: string;
  /** Dollars, only when the agent reported them. */
  cost?: number;
  /** A failed run's words: "2 fixtures didn't pass: GET /api/x: body[0].due missing". */
  error?: string;
  /** The manifest keys that did not pass: Retry runs only these. */
  failedKeys: string[];
  /** The History step the fixtures landed as. */
  step?: number;
}

const failedLine = (failed: Array<{ key?: string; errors?: string[] }>): string =>
  `${failed.length} ${failed.length === 1 ? "fixture didn't" : "fixtures didn't"} pass: ${failed.map((f) => `${f.key}: ${f.errors?.[0] ?? "wrong shape"}`).join("; ")}`;

/** One `GET /api/data/status` `run`, as the card's detail (null for something that is not a run). */
export function dataRunDetail(run: unknown): DataRunDetail | null {
  const o = (k: string) => field(run, k);
  if (typeof o("runId") !== "string") return null;
  const failed = Array.isArray(o("failed")) ? (o("failed") as Array<{ key?: string; errors?: string[] }>) : [];
  const usage = o("usage") as { costUsd?: unknown } | undefined;
  const raw = o("state");
  const error = typeof o("error") === "string" ? (o("error") as string) : failed.length ? failedLine(failed) : undefined;
  return {
    id: o("runId") as string,
    label: typeof o("label") === "string" ? (o("label") as string) : "Generating sample data",
    state: raw === "running" ? "running" : raw === "failed" || failed.length ? "failed" : "landed",
    ...(typeof o("agent") === "string" ? { agent: o("agent") as string } : {}),
    ...(typeof usage?.costUsd === "number" ? { cost: usage.costUsd } : {}),
    ...(error ? { error } : {}),
    failedKeys: failed.flatMap((f) => (typeof f.key === "string" ? [f.key] : [])),
    ...(typeof o("step") === "number" ? { step: o("step") as number } : {}),
  };
}

type Get = (path: string) => Promise<unknown>;
const get: Get = async (path) => (await fetch(path)).json().catch(() => ({}));
const emitRun = (d: DataRunDetail) => {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(DATA_RUN_EVENT, { detail: d }));
};

/**
 * Generate the fixtures for `keys` as a normal run (DA-4, E11): the daemon starts it, this follows it through
 * `GET /api/data/status` and tells the runs tray (`DATA_RUN_EVENT`) until it ends. Resolves once it has ended (so the
 * frame loads again on the real fixtures); a run that didn't land is an error with its failure line.
 */
export async function generateAsRun(
  keys: string[],
  send: Post = post,
  read: Get = get,
  wait = 800,
  emit: (d: DataRunDetail) => void = emitRun,
): Promise<DataResult> {
  const first = await send("/api/data/generate", { endpoints: keys });
  const result = dataResult(first);
  const runId = field(first.json, "runId");
  if (!result.ok || typeof runId !== "string") return result;
  for (let i = 0; i < 1500; i++) {
    const d = dataRunDetail(field(await read("/api/data/status"), "run"));
    if (d && d.id === runId) {
      emit(d);
      if (d.state !== "running") return d.state === "failed" ? { ok: false, reason: "error", message: d.error ?? "The run didn't land." } : { ok: true };
    }
    await new Promise((r) => setTimeout(r, wait));
  }
  return { ok: false, reason: "error", message: "Generating is taking too long." };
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
    generateData: async (id, keys) => {
      let result: DataResult;
      try {
        result = await generateAsRun(keys, send);
      } catch {
        return { ok: false, reason: "error", message: "inspa couldn't be reached." };
      }
      // Reload even when some fixtures didn't pass: the ones that landed answer their calls now.
      if (result.ok || result.reason === "error") reload(id);
      return result;
    },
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
        if (d.success)
          setFrameDirty(
            id,
            d.data.count,
            d.data.files.map((f) => ({ key: f.key, body: f.body })),
          );
        return;
      }
      const m = DataGapsMessageSchema.safeParse(e.data);
      if (m.success) setFrameGaps(id, m.data.gaps as DataGap[]);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}
