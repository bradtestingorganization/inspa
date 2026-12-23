// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import {
  parseRequestHold,
  requestHoldLabel,
  requestHoldOf,
  requestMatches,
  withRequestHold,
  type OverlayToUiMessage,
  type RequestsMessage,
} from "../src/protocol.js";
import { createRequestInterceptor, FORCED_BY } from "../src/requests.js";

const ORIGIN = "http://app.test";

describe("requestMatches (#307)", () => {
  it("matches every same-origin request with no filter, and nothing cross-origin", () => {
    expect(requestMatches("/api/invoices", ORIGIN)).toBe(true);
    expect(requestMatches("http://app.test/api/invoices?page=2", ORIGIN)).toBe(true);
    expect(requestMatches("api/invoices", ORIGIN)).toBe(true);
    expect(requestMatches("https://api.other.test/invoices", ORIGIN)).toBe(false);
    expect(requestMatches("http://app.test:8080/api", ORIGIN)).toBe(false);
  });

  it("never touches the dev server's own requests", () => {
    for (const p of [
      "/@vite/client",
      "/@fs/x.ts",
      "/__inspa/harness",
      "/__vite_ping",
      "/node_modules/.vite/deps/react.js",
      // Next's own files (#1898): the Pages Router reads its middleware matchers from this JSON.
      "/_next/static/development/_devMiddlewareManifest.json",
      "http://app.test/_next/static/development/_devPagesManifest.json",
      "/_next/data/development/invoices.json",
      // The app's own code, which Inspa reads to say where an element is written.
      "/src/features/tasks/index.tsx",
      "/static/js/bundle.js.map",
    ]) {
      expect(requestMatches(p, ORIGIN)).toBe(false);
    }
  });

  it("narrows by substring", () => {
    expect(requestMatches("/api/invoices", ORIGIN, "invoices")).toBe(true);
    expect(requestMatches("/api/customers", ORIGIN, "invoices")).toBe(false);
    expect(requestMatches("/api/invoices?status=paid", ORIGIN, "status=paid")).toBe(true);
    expect(requestMatches("/api/invoices", ORIGIN, "  ")).toBe(true); // blank filter = all
  });

  it("narrows by glob over the path + query (or the whole URL)", () => {
    expect(requestMatches("/api/invoices", ORIGIN, "/api/*")).toBe(true);
    expect(requestMatches("/api/invoices/42?x=1", ORIGIN, "/api/invoices/*")).toBe(true);
    expect(requestMatches("/v2/api/invoices", ORIGIN, "/api/*")).toBe(false);
    expect(requestMatches("/api/invoices", ORIGIN, "http://app.test/api/*")).toBe(true);
    expect(requestMatches("/api/a.b", ORIGIN, "/api/a.b")).toBe(true);
    expect(requestMatches("/api/axb", ORIGIN, "/api/a.b*")).toBe(false); // `.` is literal
  });
});

describe("request hold in the URL (#307)", () => {
  it("round-trips through a route and keeps other parameters", () => {
    const r = withRequestHold("/invoices?state=empty#top", { mode: "loading", match: "/api/*" });
    expect(r).toBe("/invoices?state=empty&__inspa_requests=loading&__inspa_requests_match=%2Fapi%2F*#top");
    expect(requestHoldOf(r)).toEqual({ mode: "loading", match: "/api/*" });
    expect(withRequestHold(r, null)).toBe("/invoices?state=empty#top");
    expect(requestHoldOf("/invoices")).toBeNull();
    expect(requestHoldOf("/invoices?__inspa_requests=bogus")).toBeNull();
  });

  it("parses only known modes", () => {
    expect(parseRequestHold({ mode: "error", match: "" })).toEqual({ mode: "error" });
    expect(parseRequestHold({ mode: "network" })).toEqual({ mode: "network" });
    expect(parseRequestHold({ mode: "slow" })).toBeNull();
    expect(parseRequestHold(null)).toBeNull();
    expect(requestHoldLabel({ mode: "loading" })).toBe("Loading");
    expect(requestHoldLabel({ mode: "error" })).toBe("Request error (500)");
  });
});

describe("createRequestInterceptor (#307)", () => {
  let real: ReturnType<typeof vi.fn>;
  let original: typeof window.fetch;
  beforeEach(() => {
    original = window.fetch;
    real = vi.fn(async (input: RequestInfo | URL) => new Response(`real ${String(input)}`, { status: 200 }));
    window.fetch = real as unknown as typeof window.fetch;
  });
  afterEach(() => {
    window.fetch = original;
  });

  it("intercepts nothing while off: fetch is the app's own", async () => {
    const i = createRequestInterceptor(window);
    expect(window.fetch).toBe(real);
    i.set({ mode: "loading" });
    expect(window.fetch).not.toBe(real);
    i.set(null);
    expect(window.fetch).toBe(real);
    await window.fetch("/api/x");
    expect(real).toHaveBeenCalledTimes(1);
  });

  it("Loading holds matching requests until switched off, then sends them for real", async () => {
    const changes: number[] = [];
    const i = createRequestInterceptor(window, () => changes.push(i.held));
    i.set({ mode: "loading", match: "invoices" });
    let done = false;
    const held = window.fetch("/api/invoices").then((r) => {
      done = true;
      return r.text();
    });
    const other = await (await window.fetch("/api/customers")).text();
    expect(other).toBe("real /api/customers"); // doesn't match the filter: passes through
    await new Promise((r) => setTimeout(r, 20)); // intentional: proves the held request doesn't finish within 20ms
    expect(done).toBe(false);
    expect(i.held).toBe(1);
    expect(real).toHaveBeenCalledTimes(1);
    i.set(null);
    expect(await held).toBe("real /api/invoices");
    expect(i.held).toBe(0);
    expect(changes).toContain(1);
    expect(real).toHaveBeenCalledTimes(2);
  });

  it("Request error answers with a 500, or fails like the network with the network option", async () => {
    const i = createRequestInterceptor(window);
    i.set({ mode: "error" });
    const res = await window.fetch("/api/invoices");
    expect(res.status).toBe(500);
    expect(res.ok).toBe(false);
    expect(await res.text()).toContain(FORCED_BY);
    i.set({ mode: "network" });
    await expect(window.fetch("/api/invoices")).rejects.toBeInstanceOf(TypeError);
    expect(real).not.toHaveBeenCalled();
    // Cross-origin is never touched.
    await window.fetch("https://elsewhere.test/x");
    expect(real).toHaveBeenCalledTimes(1);
    i.set(null);
  });

  it("Request error and Loading leave Next's own files alone (#1898)", async () => {
    const i = createRequestInterceptor(window);
    const manifest = "/_next/static/development/_devMiddlewareManifest.json";
    for (const mode of ["error", "network", "loading"] as const) {
      i.set({ mode });
      expect(await (await window.fetch(manifest)).text()).toBe(`real ${manifest}`);
    }
    expect(i.held).toBe(0);
    expect(real).toHaveBeenCalledTimes(3);
    i.set(null);
  });

  it("switching Loading to Request error answers the held requests with the error", async () => {
    const i = createRequestInterceptor(window);
    i.set({ mode: "loading" });
    const p = window.fetch("/api/invoices");
    i.set({ mode: "error" });
    expect((await p).status).toBe(500);
    i.set(null);
  });

  it("an aborted held request is dropped", async () => {
    const i = createRequestInterceptor(window);
    i.set({ mode: "loading" });
    const ac = new AbortController();
    const p = window.fetch("/api/invoices", { signal: ac.signal });
    expect(i.held).toBe(1);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(i.held).toBe(0);
    i.set(null);
    expect(real).not.toHaveBeenCalled();
  });
});

describe("overlay request states (#307)", () => {
  let overlay: OverlayHandle | undefined;
  let sent: OverlayToUiMessage[];
  let reload: ReturnType<typeof vi.fn>;
  let original: typeof window.fetch;
  /** The page's URL before this block: its tests leave `?__inspa_requests=` in it, and the next file's overlay would read it (`isolate: false`). */
  let href: string;
  const fromParent = (data: object) => window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, source: window.parent }));
  const last = () => sent.filter((m): m is RequestsMessage => m.type === "inspa:requests").at(-1);
  const install = () => {
    overlay = installOverlay({ post: (m) => sent.push(m), storage: null, reload: reload as unknown as () => void });
  };

  beforeEach(() => {
    original = window.fetch;
    href = window.location.href;
    window.fetch = (async () => new Response("[]")) as typeof window.fetch;
    window.history.replaceState(null, "", "/invoices");
    document.body.innerHTML = `<div id="app"></div>`;
    sent = [];
    reload = vi.fn();
  });
  afterEach(() => {
    overlay?.destroy();
    overlay = undefined;
    window.fetch = original;
    window.history.replaceState(null, "", href);
  });

  it("sends nothing and leaves fetch alone by default", () => {
    const own = window.fetch;
    install();
    expect(last()).toBeUndefined();
    expect(window.fetch).toBe(own);
  });

  it("request-hold puts the state in the URL and reloads; Loading off releases without a reload", async () => {
    install();
    fromParent({ type: "inspa:request-hold", hold: { mode: "loading" } });
    expect(window.location.search).toBe("?__inspa_requests=loading");
    expect(reload).toHaveBeenCalledTimes(1);
    const p = window.fetch("/api/invoices");
    await Promise.resolve();
    expect(last()).toMatchObject({ hold: { mode: "loading" }, held: 1 });
    fromParent({ type: "inspa:request-hold", hold: null });
    expect(await (await p).text()).toBe("[]");
    expect(window.location.search).toBe("");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(last()).toMatchObject({ hold: null, held: 0 });
  });

  it("holds from the first request after a reload with the state in the URL", async () => {
    window.history.replaceState(null, "", "/invoices?__inspa_requests=error");
    install();
    expect(last()).toMatchObject({ hold: { mode: "error" } });
    expect((await window.fetch("/api/invoices")).status).toBe(500);
    // Error off: reload so the page fetches its data again.
    fromParent({ type: "inspa:request-hold", hold: null });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
  });

  it("puts the parameter back when the app navigates without it", async () => {
    window.history.replaceState(null, "", "/invoices?__inspa_requests=loading");
    install();
    window.history.pushState(null, "", "/customers");
    // Poll for the parameter instead of sleeping a fixed time (#539).
    await vi.waitFor(
      () => {
        expect(window.location.pathname).toBe("/customers");
        expect(window.location.search).toBe("?__inspa_requests=loading");
      },
      { timeout: 5000, interval: 10 },
    );
  });
});
