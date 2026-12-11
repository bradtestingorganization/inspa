import { DATA_GAP_EVENT, DATA_WRITE_EVENT } from "@inspa/protocol";
import { FRAME_STATE_PARAM } from "@inspa/protocol/overlay/constants";
import { describe, expect, it, vi } from "vitest";
import { createFixtureSet, type FixtureFile } from "./match.js";
import { FRAME_STATE, FIXTURES_PATH, GAP_EVENT, LIVE_PATH, RESET_EVENT, SLOW_EVENT, TOKEN_HEADER, WRITE_EVENT } from "./worker-constants.js";
import { installDataWorker, REFRESH_MS, type WorkerScope } from "./worker.js";

const f = (state: string, name: string, content: unknown): FixtureFile => ({ state, name, content });
const SET = createFixtureSet([
  f("data", "GET api.invoices.json", [{ id: 1 }]),
  f("empty", "GET api.invoices.json", []),
  f("error", "GET api.invoices.json", { status: 500, headers: { "x-why": "boom" }, body: { message: "down" } }),
  f("loading", "GET api.invoices.json", []),
  f("data", "gql.GetCustomers.json", { customers: [] }),
  f("data", "GET api.slow.json", { delay: 300, body: { ok: true } }),
]);

interface Setup {
  fire(type: string, event: unknown): void;
  fetchCalls: string[];
  unregistered: () => boolean;
  fixturesFetches: () => number;
  /** What the fixtures endpoint answers next. */
  endpoint: { status: number; set: unknown; fail: boolean };
  setClient(url: string | undefined): void;
  clock: { now: number };
  /** What the worker posted to the page. */
  posted: unknown[];
  /** What the daemon's Live URL route answers next; the paths it was asked for. */
  live: { answer: number | "down" | "plain"; asked: string[] };
}

function setup(href = "http://127.0.0.1:4000/__inspa/data/sw.js?t=tok"): Setup {
  const handlers = new Map<string, (e: unknown) => void>();
  const fetchCalls: string[] = [];
  let fixtures = 0;
  let dead = false;
  let client: string | undefined;
  const endpoint = { status: 200, set: SET as unknown, fail: false };
  const clock = { now: 1000 };
  const posted: unknown[] = [];
  const live: Setup["live"] = { answer: 200, asked: [] };
  const scope: WorkerScope = {
    location: { href, origin: new URL(href).origin },
    registration: { unregister: async () => ((dead = true), true) },
    clients: { claim: async () => {}, get: async () => (client ? { url: client, postMessage: (m: unknown) => void posted.push(m) } : undefined) },
    skipWaiting: async () => {},
    addEventListener: (t, l) => void handlers.set(t, l as (e: unknown) => void),
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      fetchCalls.push(url);
      if (url.endsWith(FIXTURES_PATH)) {
        fixtures++;
        expect((init?.headers as Record<string, string>)[TOKEN_HEADER]).toBe("tok");
        if (endpoint.fail) throw new TypeError("down");
        return new Response(endpoint.status === 200 ? JSON.stringify(endpoint.set) : null, { status: endpoint.status, headers: { etag: '"v1"' } });
      }
      if (new URL(url).pathname === LIVE_PATH) {
        expect((init?.headers as Record<string, string>)[TOKEN_HEADER]).toBe("tok");
        live.asked.push(new URL(url).searchParams.get("p") ?? "");
        if (live.answer === "down") throw new TypeError("down");
        if (live.answer === "plain") return new Response("daemon says 502", { status: 502 });
        return new Response(JSON.stringify([{ id: "live" }]), { status: live.answer, headers: { "x-inspa-live": "1" } });
      }
      return new Response("from the network", { status: 200 });
    },
  };
  installDataWorker(scope, () => clock.now);
  return {
    fire: (t, e) => handlers.get(t)?.(e),
    fetchCalls,
    unregistered: () => dead,
    fixturesFetches: () => fixtures,
    endpoint,
    setClient: (u) => void (client = u),
    clock,
    posted,
    live,
  };
}

/** Fires a fetch event; resolves to the response the worker gave, or "passed" when it did not respondWith. */
async function request(
  s: Setup,
  url: string,
  init: { method?: string; destination?: string; mode?: string; body?: string; headers?: Record<string, string> } = {},
): Promise<Response | "passed"> {
  let response: Promise<Response> | undefined;
  const body = init.body;
  const req = {
    url,
    method: init.method ?? "GET",
    destination: init.destination ?? "",
    mode: init.mode ?? "cors",
    headers: new Headers(init.headers),
    referrer: "",
    clone: () => ({ text: async () => body ?? "" }),
  };
  s.fire("fetch", { request: req, clientId: "c1", respondWith: (p: Promise<Response>) => void (response = p) });
  return response ? response : "passed";
}

describe("data service worker", () => {
  it("shares the state parameter name with the protocol", () => {
    expect(FRAME_STATE).toBe(FRAME_STATE_PARAM);
    expect(GAP_EVENT).toBe(DATA_GAP_EVENT);
    expect(WRITE_EVENT).toBe(DATA_WRITE_EVENT);
  });

  it("answers a fetch to any host from the fixtures, with status, headers and the frame's state", async () => {
    const s = setup();
    s.setClient("http://127.0.0.1:4000/invoices");
    const data = (await request(s, "https://api.ledgerly.com/api/invoices?x=1")) as Response;
    expect(data.status).toBe(200);
    expect(await data.json()).toEqual([{ id: 1 }]);
    expect(data.headers.get("content-type")).toBe("application/json");

    s.setClient(`http://127.0.0.1:4000/invoices?${FRAME_STATE}=empty`);
    expect(await ((await request(s, "/api/invoices".replace(/^/, "http://127.0.0.1:4000"))) as Response).json()).toEqual([]);

    s.setClient(`http://127.0.0.1:4000/invoices?${FRAME_STATE}=error`);
    const err = (await request(s, "http://127.0.0.1:4000/api/invoices")) as Response;
    expect(err.status).toBe(500);
    expect(err.headers.get("x-why")).toBe("boom");
    expect(await err.json()).toEqual({ message: "down" });

    // the x-inspa-state header wins over the page's URL
    const viaHeader = (await request(s, "http://127.0.0.1:4000/api/invoices", { headers: { "x-inspa-state": "empty" } })) as Response;
    expect(await viaHeader.json()).toEqual([]);
  });

  it("passes unmatched requests, assets and the daemon's own URLs through untouched", async () => {
    const s = setup();
    const miss = (await request(s, "http://127.0.0.1:4000/static/logo.txt")) as Response;
    expect(await miss.text()).toBe("from the network");
    expect(await request(s, "http://127.0.0.1:4000/src/main.tsx", { destination: "script" })).toBe("passed");
    expect(await request(s, "http://127.0.0.1:4000/__inspa/client.js")).toBe("passed");
    expect(await request(s, "chrome-extension://x/api/invoices")).toBe("passed");
  });

  it("answers an unmatched API call with an empty 200 and reports the gap to the page (DA-6)", async () => {
    const s = setup();
    s.setClient("http://127.0.0.1:4000/invoices");
    const list = (await request(s, "http://127.0.0.1:4000/api/orders?page=2", { headers: { accept: "application/json" } })) as Response;
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([]);
    const one = (await request(s, "http://127.0.0.1:4000/api/orders/42")) as Response;
    expect(await one.json()).toEqual({});
    expect(s.posted).toEqual([
      { type: GAP_EVENT, gap: { key: "GET api.orders", method: "GET", path: "/api/orders?page=2", list: true } },
      { type: GAP_EVENT, gap: { key: "GET api.orders.[id]", method: "GET", path: "/api/orders/42", list: false } },
    ]);
    expect(s.fetchCalls.filter((u) => u.includes("/api/orders"))).toEqual([]);
  });

  it("sends an unmatched GET to the Live URL through the daemon, and falls back to a gap when it doesn't answer", async () => {
    const s = setup();
    s.endpoint.set = { ...SET, live: "https://api.example.com" };
    s.setClient("http://127.0.0.1:4000/invoices");
    const hit = (await request(s, "http://127.0.0.1:4000/api/orders?x=1")) as Response;
    expect(await hit.json()).toEqual([{ id: "live" }]);
    expect(s.live.asked).toEqual(["/api/orders?x=1"]);
    expect(s.posted).toEqual([]);
    for (const answer of [404, 500, "down", "plain"] as const) {
      s.live.answer = answer;
      expect(await ((await request(s, "http://127.0.0.1:4000/api/orders")) as Response).json()).toEqual([]);
    }
    expect(s.posted).toHaveLength(4);
    // a write never goes to the Live URL
    s.live.answer = 200;
    s.live.asked.length = 0;
    await request(s, "http://127.0.0.1:4000/api/orders", { method: "POST", body: "{}" });
    expect(s.live.asked).toEqual([]);
  });

  it("names Firebase calls a gap that needs a Live URL and leaves them on the network", async () => {
    const s = setup();
    s.setClient("http://127.0.0.1:4000/");
    const res = (await request(s, "https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/channel", { method: "POST" })) as Response;
    expect(await res.text()).toBe("from the network");
    expect((s.posted[0] as { gap: { needsLive?: boolean } }).gap.needsLive).toBe(true);
  });

  it("holds a request in the loading state, never answering it", async () => {
    const s = setup();
    s.setClient(`http://127.0.0.1:4000/?${FRAME_STATE}=loading`);
    const held = request(s, "http://127.0.0.1:4000/api/invoices");
    const raced = await Promise.race([held, new Promise((r) => setTimeout(() => r("still held"), 50))]);
    expect(raced).toBe("still held");
  });

  it("honours a fixture's delay and reads a GraphQL body", async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      let done = false;
      const slow = request(s, "http://x.test/api/slow").then((r) => ((done = true), r));
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(250);
      expect(await ((await slow) as Response).json()).toEqual({ ok: true });
      const p = request(s, "http://x.test/graphql", {
        method: "POST",
        body: JSON.stringify({ operationName: "GetCustomers", query: "query GetCustomers { a }" }),
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(await ((await p) as Response).json()).toEqual({ data: { customers: [] } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads the fixtures after REFRESH_MS, with a 304 keeping the set", async () => {
    const s = setup();
    await request(s, "http://x.test/api/invoices");
    await request(s, "http://x.test/api/invoices");
    expect(s.fixturesFetches()).toBe(1);
    s.clock.now += REFRESH_MS + 1;
    s.endpoint.status = 304;
    const again = (await request(s, "http://x.test/api/invoices")) as Response;
    expect(s.fixturesFetches()).toBe(2);
    expect(await again.json()).toEqual([{ id: 1 }]);
    s.clock.now += REFRESH_MS + 1;
    s.endpoint.status = 200;
    s.endpoint.set = createFixtureSet([f("data", "GET api.invoices.json", [{ id: 2 }])]);
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toEqual([{ id: 2 }]);
  });

  it("answers a state saved less than REFRESH_MS after the last check from its own files, on its first request (#1323)", async () => {
    const s = setup();
    s.setClient("http://127.0.0.1:4000/invoices");
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toEqual([{ id: 1 }]);
    expect(s.fixturesFetches()).toBe(1);
    // Save as state writes a new folder; the frame asks for it well inside REFRESH_MS of that check.
    s.endpoint.set = {
      ...SET,
      entries: [...SET.entries, ...createFixtureSet([f("three", "GET api.invoices.json", [{ id: 1 }, { id: 2 }, { id: 3 }])]).entries],
    };
    s.clock.now += REFRESH_MS / 10;
    s.setClient(`http://127.0.0.1:4000/invoices?${FRAME_STATE}=three`);
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(s.fixturesFetches()).toBe(2);
    // Known states, and `data`, keep the normal cadence.
    await request(s, "http://x.test/api/invoices");
    s.setClient(`http://127.0.0.1:4000/invoices?${FRAME_STATE}=empty`);
    await request(s, "http://x.test/api/invoices");
    expect(s.fixturesFetches()).toBe(2);
  });

  it("re-checks for a state with no folder at most once per REFRESH_MS, answering it from data/", async () => {
    const s = setup();
    s.setClient(`http://127.0.0.1:4000/invoices?${FRAME_STATE}=signed-out`);
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toEqual([{ id: 1 }]);
    const first = s.fixturesFetches();
    s.endpoint.status = 304;
    for (let i = 0; i < 5; i++) {
      s.clock.now += 10;
      expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toEqual([{ id: 1 }]);
    }
    expect(s.fixturesFetches()).toBe(first);
    // The normal re-check covers it too: no second fetch in the same window.
    s.clock.now += REFRESH_MS + 1;
    await request(s, "http://x.test/api/invoices");
    await request(s, "http://x.test/api/invoices");
    expect(s.fixturesFetches()).toBe(first + 1);
    // A window later, the first request for it re-checks once.
    s.clock.now += REFRESH_MS / 2;
    await request(s, "http://x.test/api/invoices");
    s.clock.now += REFRESH_MS / 2 + 1;
    await request(s, "http://x.test/api/invoices");
    await request(s, "http://x.test/api/invoices");
    expect(s.fixturesFetches()).toBe(first + 2);
  });

  it("does not answer a new state from a check that was already in flight before it was saved", async () => {
    const s = setup();
    await request(s, "http://x.test/api/invoices");
    // A normal re-check starts while the old set is still on disk...
    s.clock.now += REFRESH_MS + 1;
    s.endpoint.status = 304;
    const stale = request(s, "http://x.test/api/invoices");
    // ...then the state is saved, and the frame asks for it before that check has come back.
    s.endpoint.status = 200;
    s.endpoint.set = createFixtureSet([f("data", "GET api.invoices.json", [{ id: 1 }]), f("three", "GET api.invoices.json", [{ id: 3 }])]);
    const fresh = request(s, "http://x.test/api/invoices", { headers: { "x-inspa-state": "three" } });
    const alsoFresh = request(s, "http://x.test/api/invoices", { headers: { "x-inspa-state": "three" } });
    expect(await ((await stale) as Response).json()).toEqual([{ id: 1 }]);
    expect(await ((await fresh) as Response).json()).toEqual([{ id: 3 }]);
    expect(await ((await alsoFresh) as Response).json()).toEqual([{ id: 3 }]);
    expect(s.fixturesFetches()).toBe(3);
  });

  it.each([403, 404])("unregisters itself and passes through when the daemon answers %i (another session)", async (status) => {
    const s = setup();
    s.endpoint.status = status;
    const res = (await request(s, "http://x.test/api/invoices")) as Response;
    expect(await res.text()).toBe("from the network");
    expect(s.unregistered()).toBe(true);
    expect(await request(s, "http://x.test/api/invoices")).toBe("passed");
  });

  it("unregisters itself when the daemon is unreachable", async () => {
    const s = setup();
    s.endpoint.fail = true;
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).text()).toBe("from the network");
    expect(s.unregistered()).toBe(true);
  });

  it("a page load re-reads the fixtures, so a state saved a moment ago answers its first request (#1147)", async () => {
    const s = setup();
    s.setClient(`http://127.0.0.1:4000/invoices?${FRAME_STATE}=three`);
    // No `three` folder yet: the state falls back to data/.
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toEqual([{ id: 1 }]);
    // Save as state writes it; well inside REFRESH_MS the frame loads again on that state.
    s.endpoint.set = createFixtureSet([
      f("data", "GET api.invoices.json", [{ id: 1 }]),
      f("three", "GET api.invoices.json", [{ id: 1 }, { id: 2 }, { id: 3 }]),
    ]);
    s.clock.now += 10;
    expect(await request(s, `http://127.0.0.1:4000/invoices?${FRAME_STATE}=three`, { mode: "navigate", destination: "iframe" })).toBe("passed");
    expect(await ((await request(s, "http://x.test/api/invoices")) as Response).json()).toHaveLength(3);
    expect(s.fixturesFetches()).toBe(2);
    // Requests within the page still re-check at most every REFRESH_MS.
    await request(s, "http://x.test/api/invoices");
    expect(s.fixturesFetches()).toBe(2);
  });

  it("static mode (a snapshot): reads the fixtures file once, without a token, and matches under the Pages subpath", async () => {
    const handlers = new Map<string, (e: unknown) => void>();
    const urls: string[] = [];
    const href = "https://u.github.io/repo/s/abc/app/inspa-data-sw.js?static=inspa-data/fixtures.json";
    const scope: WorkerScope = {
      location: { href, origin: "https://u.github.io" },
      registration: { unregister: async () => true },
      clients: { claim: async () => {}, get: async () => ({ url: "https://u.github.io/repo/s/abc/app/?__inspa_state=empty" }) },
      skipWaiting: async () => {},
      addEventListener: (t, l) => void handlers.set(t, l as (e: unknown) => void),
      fetch: async (input, init) => {
        urls.push(typeof input === "string" ? input : input.url);
        expect(init).toBeUndefined();
        return new Response(JSON.stringify(SET), { status: 200 });
      },
    };
    installDataWorker(scope, Date.now, { staticFixturesUrl: "https://u.github.io/repo/s/abc/app/inspa-data/fixtures.json" });
    const ask = async (url: string) => {
      let r: Promise<Response> | undefined;
      handlers.get("fetch")?.({
        request: { url, method: "GET", destination: "", headers: new Headers(), referrer: "", clone: () => ({}) },
        clientId: "c",
        respondWith: (p: Promise<Response>) => void (r = p),
      });
      return (await r!).text();
    };
    expect(await ask("https://u.github.io/repo/s/abc/app/api/invoices")).toBe("[]"); // empty state, prefix stripped
    expect(await ask("https://u.github.io/repo/s/abc/app/api/invoices")).toBe("[]");
    expect(urls).toEqual(["https://u.github.io/repo/s/abc/app/inspa-data/fixtures.json"]);
  });
});

describe("data service worker: writes, reset and slow (DA-7)", () => {
  const post = (s: Setup, url: string, method: string, body?: unknown) =>
    request(s, url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) as Promise<Response>;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("a POST adds a row the next GET shows, tells the page, and Reset puts it back", async () => {
    const s = setup();
    s.setClient("http://127.0.0.1:4000/invoices");
    const created = await post(s, "http://127.0.0.1:4000/api/invoices", "POST", { customer: "New" });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ customer: "New", id: 2 });
    expect(await ((await request(s, "http://127.0.0.1:4000/api/invoices")) as Response).json()).toEqual([{ id: 1 }, { customer: "New", id: 2 }]);
    await tick();
    expect(s.posted).toEqual([{ type: WRITE_EVENT, count: 1, files: [{ key: "GET api.invoices", body: [{ id: 1 }, { customer: "New", id: 2 }] }] }]);

    s.fire("message", { data: { type: RESET_EVENT }, source: { id: "c1" } });
    await tick();
    expect(s.posted.at(-1)).toEqual({ type: WRITE_EVENT, count: 0, files: [] });
    expect(await ((await request(s, "http://127.0.0.1:4000/api/invoices")) as Response).json()).toEqual([{ id: 1 }]);
  });

  it("keeps each page's edits to itself", async () => {
    const s = setup();
    await post(s, "http://127.0.0.1:4000/api/invoices", "POST", { customer: "New" });
    const other: Promise<Response>[] = [];
    s.fire("fetch", {
      request: {
        url: "http://127.0.0.1:4000/api/invoices",
        method: "GET",
        destination: "",
        headers: new Headers(),
        referrer: "",
        clone: () => ({ text: async () => "" }),
      },
      clientId: "c2",
      respondWith: (p: Promise<Response>) => void other.push(p),
    });
    expect(await (await other[0]!).json()).toEqual([{ id: 1 }]);
  });

  it("echoes a write nothing answers (201 / 200 / 204) with no gap", async () => {
    const s = setup();
    s.setClient("http://127.0.0.1:4000/");
    const made = await post(s, "http://127.0.0.1:4000/api/anything", "POST", { a: 1 });
    expect([made.status, await made.json()]).toEqual([201, { a: 1 }]);
    expect((await post(s, "http://127.0.0.1:4000/api/anything/3", "PATCH", { b: 2 })).status).toBe(200);
    expect((await post(s, "http://127.0.0.1:4000/api/anything/3", "DELETE")).status).toBe(204);
    await tick();
    expect(s.posted).toEqual([]);
  });

  it("Slow adds 1.5 s to every answered request of that page", async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      s.fire("message", { data: { type: SLOW_EVENT, on: true }, source: { id: "c1" } });
      let done = false;
      const p = (request(s, "http://127.0.0.1:4000/api/invoices") as Promise<Response>).then((r) => ((done = true), r));
      await vi.advanceTimersByTimeAsync(1400);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect((await p).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
