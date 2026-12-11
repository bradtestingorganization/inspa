/**
 * The data service worker's logic (DA-1). Pure but for the scope object it is given, so a test can drive it with a
 * fake. `sw.ts` is the entry that installs it on the real scope; `scripts/build-sw.mjs` bundles that into one file.
 *
 * - Catches `fetch()` and XHR (`request.destination === ""`) to any host, except the daemon's own `/__inspa/` URLs.
 * - Asks `matchRequest` (DA-3) with the frame's state: the `x-inspa-state` header, else the `__inspa_state` parameter on
 *   the requesting page's URL (the frame's URL), else `data`. A match answers with the fixture's status, headers and
 *   delay; `loading` is held; no match is a gap (DA-6, `gap` below): an API call goes to the Live URL when one is set, else
 *   it is reported to the page and answered with an empty 200; anything that isn't an API call goes to the network.
 * - The fixtures come from `GET /__inspa/data/fixtures` (the matcher's `FixtureSet` as JSON, ETag'd), re-checked at most
 *   every `REFRESH_MS` while requests flow, so a hand edit shows on the next request with no reload and no push channel.
 *   A request for a state the set has no folder for re-checks first (`checkUnknownState`), so a state saved or added
 *   less than `REFRESH_MS` after the last check is answered from its own files, not from `data/`.
 * - The worker belongs to one daemon session: its URL carries the session token, which the fixtures call sends back.
 *   When the daemon is gone or is another session (network error, 401, 403, 404) the worker unregisters itself and
 *   every request passes through.
 * - Writes (DA-7, `writes.ts`): POST/PUT/PATCH/DELETE change an in-memory copy of the fixtures, one per page load (the store is
 *   keyed by the requesting client; a reload is a new client, so it starts clean, and so does a worker the browser stopped:
 *   shortcut, the edits live only as long as the worker does, upgrade by mirroring them in the page if that bites). A write
 *   posts `WRITE_EVENT` { count, files } to the page; `RESET_EVENT` from the page clears its copy; `SLOW_EVENT` { on } adds
 *   `SLOW_MS` to every answer for that page.
 * - Static mode (DA-8, a snapshot on GitHub Pages): `opts.staticFixturesUrl` is a JSON file of the same `FixtureSet`
 *   next to the worker. It is read once (no token, no re-check, no daemon), and a request under the worker's own folder
 *   (`/<repo>/s/<id>/app/api/invoices`) matches as its root path (`/api/invoices`), so a Pages subpath is invisible.
 */
import { type DataGap, emptyBody, gapOf, looksLikeApiCall } from "./gap.js";
import { answerBody, type FixtureSet } from "./match.js";
import { clearWrites, createWriteStore, echoWrite, dirtyFiles, matchWithWrites, type WriteStore } from "./writes.js";
import { FIXTURES_PATH, FRAME_STATE, GAP_EVENT, LIVE_PATH, RESET_EVENT, SLOW_EVENT, SLOW_MS, TOKEN_HEADER, WRITE_EVENT } from "./worker-constants.js";

export const REFRESH_MS = 1000;
const NULL_BODY = new Set([101, 204, 205, 304]);

/** The events the worker listens to, as much of them as it uses. */
export interface WorkerEvent extends FetchLike {
  /** A `message` event (DA-7): what the page posted, and the client that posted it. */
  data?: unknown;
  source?: { id?: string } | null;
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
  clients: { claim(): Promise<void>; get(id: string): Promise<{ url: string; postMessage?(message: unknown): void } | undefined> };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, listener: (event: WorkerEvent) => void): void;
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export function installDataWorker(g: WorkerScope, now: () => number = Date.now, opts: { staticFixturesUrl?: string } = {}): void {
  const staticUrl = opts.staticFixturesUrl;
  const prefix = staticUrl ? new URL(".", g.location.href).pathname.replace(/\/$/, "") : "";
  const token = new URL(g.location.href).searchParams.get("t") ?? "";
  let set: (FixtureSet & { live?: string }) | null = null;
  let etag = "";
  let checkedAt = Number.NEGATIVE_INFINITY;
  /** Checks sent so far, and the number of the last one that came back (200 or 304): it saw the files as they were when sent. */
  let sent = 0;
  let seen = 0;
  let dead = false;
  let inflight: Promise<void> | null = null;
  const stores = new Map<string, WriteStore>();
  const slow = new Set<string>();
  const storeOf = (id: string): WriteStore => {
    let s = stores.get(id);
    if (!s) {
      s = createWriteStore();
      stores.set(id, s);
      if (stores.size > 30) stores.delete(stores.keys().next().value as string);
    }
    return s;
  };

  const bury = (): void => {
    dead = true;
    set = null;
    void g.registration.unregister();
  };
  const refresh = (): Promise<void> =>
    (inflight ??= (async () => {
      const n = ++sent;
      try {
        const res = await g.fetch(
          staticUrl ?? `${g.location.origin}${FIXTURES_PATH}`,
          staticUrl ? undefined : { headers: { [TOKEN_HEADER]: token, ...(etag ? { "if-none-match": etag } : {}) } },
        );
        if (res.status === 200) {
          set = (await res.json()) as FixtureSet & { live?: string };
          etag = res.headers.get("etag") ?? "";
        } else if (res.status !== 304) bury();
        checkedAt = now();
        seen = n;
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

  /**
   * No fixture answers an API call (DA-6): a GET goes to the Live URL when there is one (through the daemon, which
   * fetches server-side so the Live URL's CORS never matters); what it doesn't answer, and every call with no Live
   * URL, is a gap: reported to the page, answered with an empty 200. Writes never go to a Live URL.
   */
  const gap = async (event: FetchLike, body: string | undefined): Promise<Response> => {
    const req = event.request;
    const url = new URL(req.url);
    if (!looksLikeApiCall(req.method, req.url, req.headers.get("accept"), url.origin === g.location.origin)) return g.fetch(req);
    if (set?.live && req.method === "GET") {
      try {
        const res = await g.fetch(`${g.location.origin}${LIVE_PATH}?p=${encodeURIComponent(url.pathname + url.search)}`, {
          headers: { [TOKEN_HEADER]: token, accept: req.headers.get("accept") ?? "*/*" },
        });
        if (res.headers.has("x-inspa-live") && res.status !== 404 && res.status < 500) return res;
      } catch {
        // Unreachable: a gap, below.
      }
    }
    const found: DataGap = gapOf(req.method, req.url, body);
    // DA-7: a write nothing answers is echoed (201 / 200 / 204) and is no gap: it changes nothing a fixture could hold.
    const echo = found.needsLive ? null : echoWrite(req.method, body);
    if (echo) return new Response(echo.body === undefined ? null : JSON.stringify(echo.body), { status: echo.status, headers: echo.headers });
    const client = event.clientId ? await g.clients.get(event.clientId).catch(() => undefined) : undefined;
    client?.postMessage?.({ type: GAP_EVENT, gap: found });
    if (found.needsLive) return g.fetch(req);
    return new Response(JSON.stringify(emptyBody(found.key)), { status: 200, headers: { "content-type": "application/json" } });
  };

  /**
   * A state with no folder in the set may be one that was just saved (Save as state, DA-7) or added by hand since the last
   * check: re-check before answering it from `data/`, so its first request is answered from its own files. At most once
   * per `REFRESH_MS` per state, so a state that never has a folder (Signed out answers from the manifest) costs no more
   * than the normal re-check. A check already in flight may predate the new files, so it is waited out and a fresh one made.
   */
  const stateChecks = new Map<string, { at: number; done: Promise<void> }>();
  const checkUnknownState = (state: string, sentBefore: number): Promise<void> | undefined => {
    if (staticUrl || state === "data" || !set || set.entries.some((e) => e.state === state)) return;
    const note = (done: Promise<void>): Promise<void> => {
      stateChecks.set(state, { at: now(), done });
      if (stateChecks.size > 50) stateChecks.delete(stateChecks.keys().next().value as string);
      return done;
    };
    // A check sent after this request arrived already saw the files: the state has no folder.
    if (seen > sentBefore) return void note(Promise.resolve());
    // Requests for the state that arrive while its check is out wait for that check, not for the old set.
    const last = stateChecks.get(state);
    if (last && now() - last.at <= REFRESH_MS) return last.done;
    return note(
      (async () => {
        if (inflight) await inflight;
        await refresh();
      })(),
    );
  };

  const answer = async (event: FetchLike): Promise<Response> => {
    const req = event.request;
    const sentBefore = sent;
    if (!set || (!staticUrl && now() - checkedAt > REFRESH_MS)) await refresh();
    if (dead || !set) return g.fetch(req);
    const state = await stateOf(event);
    await checkUnknownState(state, sentBefore);
    if (dead || !set) return g.fetch(req);
    const body =
      req.method === "GET" || req.method === "HEAD"
        ? undefined
        : await req
            .clone()
            .text()
            .catch(() => undefined);
    const url = new URL(req.url);
    if (prefix && url.origin === g.location.origin && url.pathname.startsWith(`${prefix}/`)) url.pathname = url.pathname.slice(prefix.length);
    const cid = event.clientId ?? "";
    const store = storeOf(cid);
    const writes = store.count;
    const hit = matchWithWrites(set, store, { method: req.method, url: url.href, body, state });
    if (store.count !== writes)
      void g.clients.get(cid).then(
        (c) => c?.postMessage?.({ type: WRITE_EVENT, count: store.count, files: dirtyFiles(store) }),
        () => {},
      );
    if (hit.kind === "none") return gap(event, body);
    if (hit.kind === "held") return new Promise<Response>(() => {});
    const { text, contentType } = answerBody(hit.answer);
    const delayMs = hit.answer.delayMs + (slow.has(cid) ? SLOW_MS : 0);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    const headers = new Headers(hit.answer.headers);
    if (!headers.has("content-type")) headers.set("content-type", contentType);
    return new Response(NULL_BODY.has(hit.answer.status) ? null : text, { status: hit.answer.status, headers });
  };

  g.addEventListener("message", (e) => {
    const m = e.data as { type?: unknown; on?: unknown } | null;
    const id = e.source?.id ?? "";
    if (m?.type === RESET_EVENT) {
      clearWrites(storeOf(id));
      void g.clients.get(id).then(
        (c) => c?.postMessage?.({ type: WRITE_EVENT, count: 0, files: [] }),
        () => {},
      );
    } else if (m?.type === SLOW_EVENT) {
      if (m.on === true) slow.add(id);
      else slow.delete(id);
    }
  });
  g.addEventListener("install", (e) => e.waitUntil(g.skipWaiting()));
  g.addEventListener("activate", (e) => e.waitUntil(g.clients.claim()));
  g.addEventListener("fetch", (e) => {
    const req = e.request;
    // A page load (a navigation in the worker's scope) always re-checks on its first request (a 304 when nothing
    // changed): a state saved a moment ago (Save as state, then pick it) is in the set the new page reads, not a
    // fallback to `data/` from a set up to `REFRESH_MS` old (#1147, data-writes e2e).
    if (req.mode === "navigate") checkedAt = Number.NEGATIVE_INFINITY;
    if (dead || req.destination !== "" || !/^https?:/.test(req.url) || new URL(req.url).pathname.startsWith("/__inspa/")) return;
    e.respondWith(answer(e));
  });
}
