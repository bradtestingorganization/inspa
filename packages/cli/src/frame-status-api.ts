/**
 * Frame status over the local API (FR-8, #442): `@inspa/protocol`'s `canvas.frame-status` commands
 * (`commands/frames.ts`) on the daemon's {@link FrameStatusTracker} (./frame-status.ts).
 *
 *   GET  /api/frames/status                         →  { frames: [{ frameId, status }], build }  (not listed: live)
 *   POST /api/frames/status { frameId, status }     →  { ok: true, frameId, status }  (the frame's status now)
 *
 * The POST is the editor relaying what a frame's page did: `crashed` (the overlay's `inspa:frame-error`) or `live`
 * (it loaded again). A body the schema refuses answers 400 `{ ok: false, reason: "invalid-request", error }`, a frame
 * that is neither one of the canvas's screens nor a frame the editor made from one (`<screen>~state-…`, #951) 404, a body over {@link MAX_BODY} 413; no reply quotes the body (#1572).
 * Writes pass guard.ts first (same origin or the session token), like every route.
 *
 * Mounted through `startInspaServer`'s `api` option (index.ts), ahead of the variants API, so server.ts is unchanged.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { FrameStatusReportSchema } from "@inspa/protocol";
import { describeIssues } from "./command-check.js";
import type { FrameStatusTracker } from "./frame-status.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

/** The largest report read: a crash's message (2,000) and stack (16,000) with room for JSON escaping. */
export const MAX_BODY = 64 * 1024;

const FRAMES_STATUS_PATH = "/api/frames/status";

/** The handler for `startInspaServer`'s `api`: true when it answered the request. */
export function createFrameStatusApi(tracker: Pick<FrameStatusTracker, "all" | "build" | "report">) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      return false;
    }
    if (path !== FRAMES_STATUS_PATH) return false;
    if (req.method === "GET" || req.method === "HEAD") {
      sendJson(res, 200, { frames: tracker.all(), build: tracker.build() });
      return true;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD, POST" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return true;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req, { maxBytes: MAX_BODY });
    } catch (e) {
      sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: (e as Error).message });
      return true;
    }
    const parsed = FrameStatusReportSchema.safeParse(body);
    if (!parsed.success) {
      sendJson(res, 400, { ok: false, reason: "invalid-request", error: `canvas.frame-status.report: ${describeIssues(parsed.error)}` });
      return true;
    }
    const status = await tracker.report(parsed.data);
    if (!status) {
      sendJson(res, 404, { ok: false, reason: "unknown-frame", error: "No screen on the canvas has that id." });
      return true;
    }
    sendJson(res, 200, { ok: true, frameId: parsed.data.frameId, status });
    return true;
  };
}
