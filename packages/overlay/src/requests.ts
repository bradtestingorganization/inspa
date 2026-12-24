/**
 * Forced request states (#307), overlay side: hold the page's same-origin `fetch`
 * calls (Loading) or answer them with a 500 / a network error (Request error), so
 * loading and error states can be designed with no app changes.
 *
 * Nothing is patched while no state is forced: `window.fetch` is wrapped only while
 * a hold is on and put back when it's switched off. The state is read from the
 * app's URL (`?__inspa_requests=…`, see protocol.ts) when the overlay installs,
 * which is before the app's own modules run, so the page's first requests are
 * already held after a reload. The overlay is a dev / preview-only module: none of
 * this is in production builds (the plugin is a no-op there).
 *
 * Only `fetch` is intercepted; `XMLHttpRequest` is not.
 */
import {
  PROTOCOL_VERSION,
  isInspaMessage,
  parseRequestHold,
  requestHoldOf,
  requestMatches,
  sameRequestHold,
  withRequestHold,
  type RequestHold,
  type RequestsMessage,
} from "./protocol.js";

/** In the body and status text of every answer the overlay makes up (and a marker for the prod-build test). */
export const FORCED_BY = "forced by Inspa";

export interface RequestInterceptor {
  readonly hold: RequestHold | null;
  /** Requests waiting while Loading is forced. */
  readonly held: number;
  /** Requests held or failed since the page loaded. */
  readonly caught: number;
  /** Change the forced state. Held requests that no longer match go out for real (or get the new error). */
  set(hold: RequestHold | null): void;
  destroy(): void;
}

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return (input as { url?: string }).url ?? String(input);
}

function abortError(win: Window): Error {
  const DE = (win as unknown as { DOMException?: typeof DOMException }).DOMException;
  return DE ? new DE("The operation was aborted.", "AbortError") : Object.assign(new Error("Aborted"), { name: "AbortError" });
}

/** The `fetch` wrapper: matching requests are held or failed per the current hold; the rest pass through untouched. */
export function createRequestInterceptor(win: Window, onChange: () => void = () => {}): RequestInterceptor {
  let hold: RequestHold | null = null;
  let caught = 0;
  let original: FetchFn | null = null;
  let wrapper: FetchFn | null = null;
  interface Held {
    url: string;
    go: () => void;
    fail: (e: unknown) => void;
    answer: (mode: RequestHold["mode"]) => void;
  }
  const queue: Held[] = [];
  const origin = () => String(win.location?.origin ?? "");
  const errorResponse = (mode: RequestHold["mode"]): Response => {
    const R = (win as unknown as { Response?: typeof Response }).Response ?? Response;
    const [status, words] = mode === "not-found" ? [404, "Not Found"] : mode === "no-access" ? [403, "Forbidden"] : [500, "Internal Server Error"];
    return new R(JSON.stringify({ error: `${words} (${FORCED_BY})` }), {
      status,
      statusText: `${words} (${FORCED_BY})`,
      headers: { "Content-Type": "application/json" },
    });
  };
  const networkError = () => new TypeError(`Failed to fetch (${FORCED_BY})`);

  function install() {
    if (wrapper || typeof win.fetch !== "function") return;
    const real = win.fetch as FetchFn;
    original = real;
    wrapper = function inspaFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = urlOf(input);
      const h = hold;
      if (!h || !requestMatches(url, origin(), h.match)) return real.call(win, input, init);
      caught++;
      if (h.mode !== "loading") onChange();
      if (h.mode === "network") return Promise.reject(networkError());
      if (h.mode !== "loading") return Promise.resolve(errorResponse(h.mode));
      const signal = init?.signal ?? (typeof input === "object" && !(input instanceof URL) ? (input as Request).signal : undefined);
      if (signal?.aborted) return Promise.reject(abortError(win));
      return new Promise<Response>((resolve, reject) => {
        const onAbort = () => {
          drop();
          reject(abortError(win));
        };
        const drop = () => {
          const i = queue.indexOf(entry);
          if (i >= 0) queue.splice(i, 1);
          signal?.removeEventListener?.("abort", onAbort);
          onChange();
        };
        const entry: Held = {
          url,
          go: () => {
            drop();
            real.call(win, input, init).then(resolve, reject);
          },
          fail: (e) => {
            drop();
            reject(e);
          },
          answer: (mode) => {
            drop();
            resolve(errorResponse(mode));
          },
        };
        signal?.addEventListener?.("abort", onAbort);
        queue.push(entry);
        onChange();
      });
    };
    win.fetch = wrapper as typeof win.fetch;
  }

  function uninstall() {
    if (wrapper && win.fetch === (wrapper as typeof win.fetch) && original) win.fetch = original as typeof win.fetch;
    wrapper = null;
    original = null;
  }

  return {
    get hold() {
      return hold;
    },
    get held() {
      return queue.length;
    },
    get caught() {
      return caught;
    },
    set(next) {
      if (sameRequestHold(hold, next)) return;
      hold = next;
      if (next) install();
      for (const q of [...queue]) {
        if (!next || !requestMatches(q.url, origin(), next.match)) q.go();
        else if (next.mode === "network") q.fail(networkError());
        else if (next.mode !== "loading") q.answer(next.mode);
      }
      if (!next) uninstall();
      onChange();
    },
    destroy() {
      hold = null;
      for (const q of [...queue]) q.go();
      uninstall();
    },
  };
}

export interface RequestStatesOptions {
  win: Window;
  post: (msg: RequestsMessage) => void;
  /** Reload the page so its data is fetched again. Default `location.reload()`. */
  reload?: () => void;
}

export interface RequestStates {
  readonly interceptor: RequestInterceptor;
  destroy(): void;
}

const MAX_SEEN = 20;

/**
 * Wire the interceptor to the page: read the forced state from the URL now, switch it
 * on `inspa:request-hold` from the parent, keep it in the URL when the app navigates
 * without it, and report `inspa:requests` (state, held count, requests seen).
 */
export function installRequestStates(options: RequestStatesOptions): RequestStates {
  const { win, post } = options;
  const reload = options.reload ?? (() => win.location.reload());
  // What the UI assumes before any report (off, nothing seen): not worth a message.
  let sent = JSON.stringify({ type: "inspa:requests", version: PROTOCOL_VERSION, hold: null, held: 0, seen: [] });
  const report = () => {
    const msg: RequestsMessage = {
      type: "inspa:requests",
      version: PROTOCOL_VERSION,
      hold: interceptor.hold,
      held: interceptor.held,
      seen: seen(),
      ...(interceptor.hold ? { caught: interceptor.caught } : {}),
    };
    const key = JSON.stringify(msg);
    if (key === sent) return;
    sent = key;
    post(msg);
  };
  /** seen() as last read; dropped when a fetch/XHR resource entry arrives. Only kept while resourceWatch runs. */
  let seenCache: string[] | null = null;
  let resourceWatch: PerformanceObserver | null = null;
  try {
    const PO = (win as unknown as { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver;
    if (typeof PO === "function") {
      resourceWatch = new PO((list) => {
        if (list.getEntries().some((e) => ["fetch", "xmlhttprequest"].includes((e as PerformanceResourceTiming).initiatorType))) seenCache = null;
      });
      resourceWatch.observe({ type: "resource" });
    }
  } catch {
    resourceWatch = null;
  }
  const interceptor = createRequestInterceptor(win, () => report());
  const route = () => {
    const l = win.location;
    return l ? l.pathname + l.search + l.hash : "/";
  };
  const setUrl = (hold: RequestHold | null) => {
    const next = withRequestHold(route(), hold);
    if (next === route()) return;
    try {
      win.history.replaceState(win.history.state, "", next);
    } catch {
      // not same-origin after all
    }
  };

  /** Same-origin fetch/XHR paths the page made (from resource timing: no patching needed), for the filter's suggestions. */
  function seen(): string[] {
    // Perf: the list only changes when a resource entry arrives (watched below); keep() asks every 500 ms in every
    // live frame, and reading every resource entry each time (hundreds of modules on a dev server) added up.
    if (seenCache) return seenCache;
    const perf = (win as unknown as { performance?: Performance }).performance;
    let entries: PerformanceEntry[];
    try {
      entries = perf?.getEntriesByType?.("resource") ?? [];
    } catch {
      entries = [];
    }
    const out: string[] = [];
    const o = String(win.location?.origin ?? "");
    for (const e of entries) {
      const t = (e as PerformanceResourceTiming).initiatorType;
      if (t !== "fetch" && t !== "xmlhttprequest") continue;
      if (!requestMatches(e.name, o)) continue;
      let u: URL;
      try {
        u = new URL(e.name);
      } catch {
        continue;
      }
      const p = u.pathname + u.search;
      const i = out.indexOf(p);
      if (i >= 0) out.splice(i, 1);
      out.push(p);
    }
    const list = out.slice(-MAX_SEEN);
    if (resourceWatch) seenCache = list;
    return list;
  }

  const initial = requestHoldOf(route());
  if (initial) interceptor.set(initial);

  const onMessage = (e: MessageEvent) => {
    if (e.source !== win.parent || !isInspaMessage(e.data) || e.data.type !== "inspa:request-hold") return;
    const next = parseRequestHold(e.data.hold);
    const prev = interceptor.hold;
    if (sameRequestHold(prev, next)) {
      report();
      return;
    }
    setUrl(next);
    interceptor.set(next);
    report();
    // Loading off: the held requests just went out for real, nothing to re-run. Anything
    // else: reload so the page asks for its data again under the new state.
    if (!next && prev?.mode === "loading") return;
    reload();
  };
  win.addEventListener("message", onMessage);

  // The app navigated and dropped the parameter: put it back (the hold itself never left).
  const keep = () => {
    const h = interceptor.hold;
    if (h && !sameRequestHold(requestHoldOf(route()), h)) setUrl(h);
    report();
  };
  const timer = setInterval(keep, 500);
  win.addEventListener("popstate", keep);
  report();

  return {
    interceptor,
    destroy() {
      clearInterval(timer);
      resourceWatch?.disconnect();
      win.removeEventListener("message", onMessage);
      win.removeEventListener("popstate", keep);
      interceptor.destroy();
    },
  };
}
