/**
 * The Missing data chip's host half (DA-6; master doc › Architecture 3 · Data without a backend): what the overlay
 * says about calls no fixture answers goes into the editor's per-frame list, and the chip's two actions call the daemon.
 *
 * - `inspa:data-gaps` (the page's whole list) -> `setFrameGaps`; `inspa:ready` (a page load) -> `clearFrameGaps`.
 * - `generateData`: `POST /api/data/generate { endpoints: keys }` (DA-4). `{ error: "no-agent" }` is the chip's
 *   "Connect an agent in Settings"; a 404 (a daemon without the route) is "not available", never a crash.
 * - `saveFixture`: `POST /api/data/fixture { key, body, status? }` (writes `data/<key>.json` by hand). Both then load
 *   the frame again, so it asks for its data on the new fixtures (the worker re-reads them within a second).
 */
import { clearFrameGaps, setFrameGaps, type DataGap, type DataResult, type FrameCommands } from "@inspa/editor";
import { DataGapsMessageSchema } from "@inspa/protocol";
import { useEffect } from "react";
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

export function dataCommands(reload: (id: string) => unknown, send: Post = post): Pick<FrameCommands, "generateData" | "saveFixture"> {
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
  };
}

/** The gaps and page loads the overlays report, per frame. */
export function useHostDataGaps(): void {
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const type = field(e.data, "type");
      if (type !== "inspa:data-gaps" && type !== "inspa:ready") return;
      const id = e.source ? frameIdOfWindow(document, e.source) : null;
      if (!id) return;
      if (type === "inspa:ready") return clearFrameGaps(id);
      const m = DataGapsMessageSchema.safeParse(e.data);
      if (m.success) setFrameGaps(id, m.data.gaps as DataGap[]);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}
