/**
 * The daemon's side of the data service worker (DA-1, master doc › Architecture 3 · Data without a backend).
 *
 * - `GET /__inspa/data/sw.js?t=<token>`: the worker (`@inspa/data/sw`), allowed to control `/` (the frame's proxied
 *   origin only: the worker lives on the proxy's own origin, never on the user's dev server or normal browser).
 * - `GET /__inspa/data/fixtures` with the `x-inspa-token` header: the matcher's `FixtureSet` of `inspa/fixtures/` as
 *   JSON, with an ETag so the worker's re-checks cost a 304. A wrong or missing token is 403, no new-layout folder 404:
 *   the worker unregisters itself on either (a stale worker from an earlier inspa session, or a stopped project).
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
import { FIXTURES_PATH, TOKEN_HEADER, WORKER_PATH } from "@inspa/data";
import { createFixtureDirReader, fixturesDirOf } from "@inspa/data/node";

export interface DataWorker {
  /** The worker's URL for `window.__INSPA__.dataWorker`, or null (no fixtures in the new layout, no worker file). */
  meta(): string | null;
  /** Answer one of this module's URLs; false for any other. */
  serve(req: IncomingMessage, res: ServerResponse): boolean;
}

/** The built worker next to `@inspa/data`, or null when it is not built. */
function defaultWorkerFile(): string | null {
  try {
    return fileURLToPath(import.meta.resolve("@inspa/data/sw"));
  } catch {
    return null;
  }
}

export function createDataWorker(root: string | undefined, workerFile: string | null = defaultWorkerFile()): DataWorker {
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
      if (pathname !== WORKER_PATH && pathname !== FIXTURES_PATH) return false;
      const head = req.method === "HEAD";
      if (req.method !== "GET" && !head) return send(res, 405, "Inspa proxy: method not allowed.\n", { Allow: "GET, HEAD" });
      if (!reader || !workerFile) return send(res, 404, "Inspa proxy: no data worker.\n");
      if (pathname === WORKER_PATH) {
        const js = readFileSync(workerFile);
        return send(res, 200, js, { "Content-Type": "text/javascript; charset=utf-8", "Service-Worker-Allowed": "/" }, head);
      }
      if (req.headers[TOKEN_HEADER] !== token) return send(res, 403, "Inspa proxy: not this session's worker.\n");
      const set = reader.load();
      if (!set) return send(res, 404, "Inspa proxy: no fixtures.\n");
      const json = JSON.stringify(set);
      const etag = `"${createHash("sha1").update(json).digest("hex").slice(0, 16)}"`;
      if (req.headers["if-none-match"] === etag) return send(res, 304, "", { ETag: etag });
      return send(res, 200, json, { "Content-Type": "application/json; charset=utf-8", ETag: etag }, head);
    },
  };
}
