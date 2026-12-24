/**
 * The daemon's side of the data service worker (DA-1, master doc › Architecture 3 · Data without a backend).
 *
 * - `GET /__inspa/data/sw.js?t=<token>`: the worker (`@inspa/data/sw`), allowed to control `/` (the frame's proxied
 *   origin only: the worker lives on the proxy's own origin, never on the user's dev server or normal browser).
 * - `GET /__inspa/data/fixtures` with the `x-inspa-token` header: the matcher's `FixtureSet` of `inspa/fixtures/` as
 *   JSON, with an ETag so the worker's re-checks cost a 304. A wrong or missing token is 403, no new-layout folder 404:
 *   the worker unregisters itself on either (a stale worker from an earlier inspa session, or a stopped project).
 * - `GET /__inspa/data/live?p=<path and query>` with the token (DA-6): the worker's pass-through for a call no fixture
 *   answers, when the project has a Live URL (`liveUrl` in `.inspa/settings.json`). The daemon fetches
 *   `<Live URL><p>` server-side (so the Live URL's CORS never matters; the host can't change, only the path) and sends
 *   back what it answered with `x-inspa-live: 1`; with no Live URL or no answer it is 404 / 502 without that header,
 *   which the worker takes as a gap. Nothing it answers is stored.
 * - `meta()`: what `window.__INSPA__.dataWorker` carries (the worker's URL with this session's token), or null when the
 *   project has no new-layout fixtures or this build has no worker file, so such frames behave exactly as before.
 *
 * The token is random per proxy start. It is not a secret against the page (the page gets it in `client.js`); it names
 * the session so a worker left over from another one dies.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { readSettings } from "@inspa/core";
import { FIXTURES_PATH, LIVE_PATH, TOKEN_HEADER, WORKER_PATH } from "@inspa/data";
import { createFixtureDirReader, fixturesDirOf } from "@inspa/data/node";

export interface DataWorker {
  /** The worker's URL for `window.__INSPA__.dataWorker`, or null (no fixtures in the new layout, no worker file). */
  meta(): string | null;
  /** Answer one of this module's URLs; false for any other. */
  serve(req: IncomingMessage, res: ServerResponse): boolean;
}

/** The built worker next to `@inspa/data`, or null when it is not built. */
export function builtDataWorker(): string | null {
  try {
    return fileURLToPath(import.meta.resolve("@inspa/data/sw"));
  } catch {
    return null;
  }
}

export function createDataWorker(root: string | undefined, workerFile: string | null = builtDataWorker()): DataWorker {
  const token = randomBytes(16).toString("hex");
  const reader = root && workerFile && existsSync(workerFile) ? createFixtureDirReader(fixturesDirOf(root)) : null;
  const send = (res: ServerResponse, status: number, body: string | Buffer, headers: Record<string, string> = {}, head = false): true => {
    res.writeHead(status, { "Cache-Control": "no-store", ...headers });
    res.end(head ? undefined : body);
    return true;
  };
  return {
    meta: () => (reader?.load() ? `${WORKER_PATH}?t=${token}` : null),
    serve(req, res) {
      const pathname = (req.url ?? "").split(/[?#]/)[0];
      if (pathname !== WORKER_PATH && pathname !== FIXTURES_PATH && pathname !== LIVE_PATH) return false;
      const head = req.method === "HEAD";
      if (req.method !== "GET" && !head) return send(res, 405, "Inspa proxy: method not allowed.\n", { Allow: "GET, HEAD" });
      if (!reader || !workerFile) return send(res, 404, "Inspa proxy: no data worker.\n");
      if (pathname === LIVE_PATH) {
        if (req.headers[TOKEN_HEADER] !== token) return send(res, 403, "Inspa proxy: not this session's worker.\n");
        void passThrough(root!, new URL(req.url ?? "/", "http://x").searchParams.get("p"), String(req.headers.accept ?? "*/*"), res, send);
        return true;
      }
      if (pathname === WORKER_PATH) {
        const js = readFileSync(workerFile);
        return send(res, 200, js, { "Content-Type": "text/javascript; charset=utf-8", "Service-Worker-Allowed": "/" }, head);
      }
      if (req.headers[TOKEN_HEADER] !== token) return send(res, 403, "Inspa proxy: not this session's worker.\n");
      const set = reader.load();
      if (!set) return send(res, 404, "Inspa proxy: no fixtures.\n");
      const live = root ? readSettings(root).liveUrl : undefined;
      const json = JSON.stringify(live ? { ...set, live } : set);
      const etag = `"${createHash("sha1").update(json).digest("hex").slice(0, 16)}"`;
      if (req.headers["if-none-match"] === etag) return send(res, 304, "", { ETag: etag });
      return send(res, 200, json, { "Content-Type": "application/json; charset=utf-8", ETag: etag }, head);
    },
  };
}

/** The Live URL's answer to `path`, relayed; see the header. Never a host of the caller's choosing, never stored. */
async function passThrough(
  root: string,
  path: string | null,
  accept: string,
  res: ServerResponse,
  send: (res: ServerResponse, status: number, body: string | Buffer, headers?: Record<string, string>) => true,
): Promise<void> {
  const live = readSettings(root).liveUrl;
  if (!live) return void send(res, 404, "Inspa proxy: no Live URL.\n");
  let target: URL;
  try {
    if (!path?.startsWith("/") || path.startsWith("//")) throw new Error("bad path");
    target = new URL(live + path);
    if (target.origin !== new URL(live).origin) throw new Error("other host");
  } catch {
    return void send(res, 400, "Inspa proxy: bad Live URL path.\n");
  }
  try {
    const up = await fetch(target, { headers: { accept }, signal: AbortSignal.timeout(8000) });
    const body = Buffer.from(await up.arrayBuffer());
    send(res, up.status, body, { "Content-Type": up.headers.get("content-type") ?? "application/octet-stream", "x-inspa-live": "1" });
  } catch {
    send(res, 502, "Inspa proxy: the Live URL did not answer.\n");
  }
}
