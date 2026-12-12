/**
 * Start and Restart app from the editor's app status popover (E07 SH-10): `POST /api/app/start` and
 * `POST /api/app/restart`, on the dev server Inspa itself started (`connected.how === "started"`). One Inspa keeps
 * at most one such server, so the routes only ever touch that one. A server the person started themselves (or
 * `--url`) is never stopped or started from here: the reply is 409 with the reason, and the editor says so.
 *
 *   POST /api/app/start    →  { ok: true, url }   starts it when it is not running (no-op when it runs)
 *   POST /api/app/restart  →  { ok: true, url }   stops it, then starts it again with the project's own command
 *   GET  /api/app/status   →  { state, managed, url, exit? }   whether it runs (#1356; @inspa/protocol `app.status`)
 *
 * When the dev server exits on its own, inspa keeps running (#1356, V3-11 SF-8): the editor reads `stopped` here and shows
 * the error banner with Restart app, which is `POST /api/app/restart`.
 *
 * Mounted through `startInspaServer`'s `api` option (index.ts), ahead of the variants API. The guard (guard.ts)
 * already covers every write. The server's output is not exposed here: it can hold secrets the app printed.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppStatus } from "@inspa/protocol";
import { sendJson } from "./http.js";

export interface AppControl {
  /** Whether Inspa started the dev server (so it may stop and start it). */
  managed: () => boolean;
  running: () => boolean;
  /** Stops it when `restart`, then starts it; resolves to its URL. */
  start: (restart: boolean) => Promise<string>;
  /** Whether the app's dev server is up (#1356). Without it, the status route is not served. */
  status?: () => Promise<AppStatus>;
}

export function createAppControlApi(control: AppControl) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://x").pathname;
    } catch {
      return false;
    }
    if (path === "/api/app/status" && control.status) {
      if (req.method !== "GET") {
        res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET" });
        res.end(JSON.stringify({ error: "method not allowed" }));
        return true;
      }
      sendJson(res, 200, await control.status());
      return true;
    }
    if (path !== "/api/app/start" && path !== "/api/app/restart") return false;
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return true;
    }
    if (!control.managed()) {
      sendJson(res, 409, {
        ok: false,
        reason: "not-managed",
        error: "inspa didn't start this app, so it can't start or restart it. Use the terminal you started it in.",
      });
      return true;
    }
    try {
      const restart = path === "/api/app/restart";
      if (!restart && control.running()) {
        sendJson(res, 200, { ok: true, url: await control.start(false) });
        return true;
      }
      sendJson(res, 200, { ok: true, url: await control.start(restart) });
    } catch (e) {
      sendJson(res, 500, { ok: false, reason: "start-failed", error: (e as Error).message });
    }
    return true;
  };
}
