/**
 * The data service worker's logic (DA-1). Pure but for the scope object it is given, so a test can drive it with a
 * fake. `sw.ts` is the entry that installs it on the real scope; `scripts/build-sw.mjs` bundles that into one file.
 *
 * - Catches `fetch()` and XHR (`request.destination === ""`) to any host, except the daemon's own `/__inspa/` URLs.
 * - Asks `matchRequest` (DA-3) with the frame's state: the `x-inspa-state` header, else the `__inspa_state` parameter on
 *   the requesting page's URL (the frame's URL), else `data`. A match answers with the fixture's status, headers and
 *   delay; `loading` is held; no match goes to the network unchanged (a gap is DA-6's).
 * - The fixtures come from `GET /__inspa/data/fixtures` (the matcher's `FixtureSet` as JSON, ETag'd), re-checked at most
 *   every `REFRESH_MS` while requests flow, so a hand edit shows on the next request with no reload and no push channel.
 * - The worker belongs to one daemon session: its URL carries the session token, which the fixtures call sends back.
 *   When the daemon is gone or is another session (network error, 401, 403, 404) the worker unregisters itself and
 *   every request passes through.
 * - Static mode (DA-8, a snapshot on GitHub Pages): `opts.staticFixturesUrl` is a JSON file of the same `FixtureSet`
 *   next to the worker. It is read once (no token, no re-check, no daemon), and a request under the worker's own folder
 *   (`/<repo>/s/<id>/app/api/invoices`) matches as its root path (`/api/invoices`), so a Pages subpath is invisible.
 */
import { answerBody, type FixtureSet, matchRequest } from "./match.js";
import { FIXTURES_PATH, FRAME_STATE, TOKEN_HEADER } from "./worker-constants.js";

export const REFRESH_MS = 1000;
const NULL_BODY = new Set([101, 204, 205, 304]);

/** The events the worker listens to, as much of them as it uses. */
export interface WorkerEvent extends FetchLike {
  waitUntil(p: Promise<unknown>): void;
  respondWith(r: Promise<Response>): void;
}

interface FetchLike {
  request: Request;
  clientId?: string;
}

/** What the worker needs of its scope: the slice of `ServiceWorkerGlobalScope` it uses. */
export interface WorkerScope {
  location: { href: string; origin: string };
  registration: { unregister(): Promise<boolean> };
  clients: { claim(): Promise<void>; get(id: string): Promise<{ url: string } | undefined> };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, listener: (event: WorkerEvent) => void): void;
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export function installDataWorker(g: WorkerScope, now: () => number = Date.now, opts: { staticFixturesUrl?: string } = {}): void {
  const staticUrl = opts.staticFixturesUrl;
  const prefix = staticUrl ? new URL(".", g.location.href).pathname.replace(/\/$/, "") : "";
  const token = new URL(g.location.href).searchParams.get("t") ?? "";
  let set: FixtureSet | null = null;
  let etag = "";
  let checkedAt = Number.NEGATIVE_INFINITY;
  let dead = false;
  let inflight: Promise<void> | null = null;

  const bury = (): void => {
    dead = true;
    set = null;
    void g.registration.unregister();
  };
  const refresh = (): Promise<void> =>
    (inflight ??= (async () => {
      try {
        const res = await g.fetch(staticUrl ?? `${g.location.origin}${FIXTURES_PATH}`, staticUrl ? undefined : { headers: { [TOKEN_HEADER]: token, ...(etag ? { "if-none-match": etag } : {}) } });
        if (res.status === 200) {
          set = (await res.json()) as FixtureSet;
          etag = res.headers.get("etag") ?? "";
        } else if (res.status !== 304) bury();
        checkedAt = now();
      } catch {
        bury();
      } finally {
        inflight = null;
      }
    })());

  const stateOf = async (event: FetchLike): Promise<string> => {
    const header = event.request.headers.get("x-inspa-state");
    if (header) return header;
    const client = event.clientId ? await g.clients.get(event.clientId) : undefined;
    try {
      return new URL(client?.url ?? event.request.referrer).searchParams.get(FRAME_STATE) || "data";
    } catch {
      return "data";
    }
  };

  const answer = async (event: FetchLike): Promise<Response> => {
    const req = event.request;
    if (!set || (!staticUrl && now() - checkedAt > REFRESH_MS)) await refresh();
    if (dead || !set) return g.fetch(req);
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.clone().text().catch(() => undefined);
    const url = new URL(req.url);
    if (prefix && url.origin === g.location.origin && url.pathname.startsWith(`${prefix}/`)) url.pathname = url.pathname.slice(prefix.length);
    const hit = matchRequest(set, { method: req.method, url: url.href, body, state: await stateOf(event) });
    if (hit.kind === "none") return g.fetch(req);
    if (hit.kind === "held") return new Promise<Response>(() => {});
    const { text, contentType } = answerBody(hit.answer);
    if (hit.answer.delayMs > 0) await new Promise((r) => setTimeout(r, hit.answer.delayMs));
    const headers = new Headers(hit.answer.headers);
    if (!headers.has("content-type")) headers.set("content-type", contentType);
    return new Response(NULL_BODY.has(hit.answer.status) ? null : text, { status: hit.answer.status, headers });
  };

  g.addEventListener("install", (e) => e.waitUntil(g.skipWaiting()));
  g.addEventListener("activate", (e) => e.waitUntil(g.clients.claim()));
  g.addEventListener("fetch", (e) => {
    const req = e.request;
    if (dead || req.destination !== "" || !/^https?:/.test(req.url) || new URL(req.url).pathname.startsWith("/__inspa/")) return;
    e.respondWith(answer(e));
  });
}
