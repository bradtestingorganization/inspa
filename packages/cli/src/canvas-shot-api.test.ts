import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScreenshotsUnavailableError } from "@inspa/core";
import type { CanvasShotRequest, ShotOption } from "./canvas-shot-api.js";
import { createCanvasShotApi, parseShotQuery, prune, SHOT_CACHE_DIR, sourceFingerprint } from "./canvas-shot-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let server: InspaServer | undefined;
const tmps: string[] = [];

afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A throwaway project folder with one source file. */
function project(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-shots-"));
  tmps.push(dir);
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src", "App.tsx"), "export const App = () => null;\n");
  return dir;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

async function start(shoot: (r: CanvasShotRequest) => Promise<Buffer>, mainUrl?: string) {
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:5173/",
    port: 0,
    canvasShooter: shoot,
    mainUrl: () => mainUrl,
  });
  return server;
}

const get = (s: InspaServer, qs: string) => fetch(`${s.url}api/canvas/shot?${qs}`);

describe("parseShotQuery (#415)", () => {
  it("takes the viewer's colour scheme, light or dark only", () => {
    expect(parseShotQuery(new URLSearchParams("route=/&w=1280&h=800&scheme=dark&v=1"))).toMatchObject({ scheme: "dark", theme: null });
    expect(parseShotQuery(new URLSearchParams("route=/&w=1280&h=800&scheme=sepia&v=1"))).toEqual({ error: '"scheme" must be "light" or "dark"' });
  });

  it("accepts a route, size, theme and branch", () => {
    expect(parseShotQuery(new URLSearchParams("route=/invoices?x=1&w=1280&h=800&theme=dark&branch=main&v=a-1"))).toEqual({
      route: "/invoices?x=1",
      width: 1280,
      height: 800,
      theme: "dark",
      scheme: null,
      branch: "main",
      option: null,
      v: "a-1",
    });
  });
  it.each([
    ["route=//evil.example/&w=100&h=100", "route"],
    ["route=http://evil.example/&w=100&h=100", "route"],
    ["route=/&w=10&h=100", "w"],
    ["route=/&w=100&h=99999", "h"],
    ["route=/&w=1.5&h=100", "w"],
    ["route=/&w=100&h=100&theme=<x>", "theme"],
    ["route=/&w=100&h=100&branch=dev", "branch"],
    ["route=/&w=100&h=100&option=../b", "option"],
    ["route=/&w=100&h=100&option=late-b&branch=main", "option"],
  ])("rejects %s", (qs, word) => {
    const r = parseShotQuery(new URLSearchParams(qs));
    expect("error" in r && r.error).toContain(word);
  });
});

describe("GET /api/canvas/shot (#415)", () => {
  it("shoots the route at the screen's size and theme, and serves it from the cache after", async () => {
    const calls: CanvasShotRequest[] = [];
    const s = await start(async (r) => {
      calls.push(r);
      return PNG;
    });
    const res = await get(s, "route=/invoices&w=390&h=844&theme=dark&v=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(calls).toEqual([
      {
        url: "http://127.0.0.1:5173/invoices",
        width: 390,
        height: 844,
        theme: "dark",
        scheme: null,
      },
    ]);
    await (await get(s, "route=/invoices&w=390&h=844&theme=dark&v=1")).arrayBuffer();
    expect(calls).toHaveLength(1);
    // A new reload key (an edit) shoots again.
    await (await get(s, "route=/invoices&w=390&h=844&theme=dark&v=2")).arrayBuffer();
    expect(calls).toHaveLength(2);
  });

  it("runs at most two shots at a time and shares a shot between identical requests", async () => {
    let running = 0;
    let most = 0;
    let count = 0;
    const s = await start(async () => {
      count++;
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 20));
      running--;
      return PNG;
    });
    const qs = (i: number) => `route=/p${i % 4}&w=200&h=200&v=1`;
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => get(s, qs(i))));
    expect(all.every((r) => r.status === 200)).toBe(true);
    expect(most).toBe(2);
    expect(count).toBe(4);
  });

  it("drops a queued shot whose every request has closed, and keeps one another request still waits on (#1874)", async () => {
    const shot: string[] = [];
    const gates: (() => void)[] = [];
    const s = await start(async (r) => {
      shot.push(new URL(r.url).pathname);
      await new Promise<void>((done) => gates.push(done));
      return PNG;
    });
    const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
    // Two shots fill the screenshot browser's two pages.
    const busy = [get(s, "route=/a&w=200&h=200&v=1"), get(s, "route=/b&w=200&h=200&v=1")];
    await vi.waitFor(() => expect(shot).toHaveLength(2));
    // /c queued behind them, then dropped by the canvas (a new `v`, or the tile gone): its connection closes.
    const dropC = new AbortController();
    const c = get(s, "route=/c&w=200&h=200&v=1");
    void c.catch(() => undefined);
    const cAborted = fetch(`${s.url}api/canvas/shot?route=/c&w=200&h=200&v=2`, { signal: dropC.signal }).catch(() => "aborted");
    // /d is asked twice; one of the two goes away, the other still waits.
    const dropD = new AbortController();
    const dGone = fetch(`${s.url}api/canvas/shot?route=/d&w=200&h=200&v=1`, { signal: dropD.signal }).catch(() => "aborted");
    const dKept = get(s, "route=/d&w=200&h=200&v=1");
    await tick();
    dropC.abort();
    dropD.abort();
    expect(await cAborted).toBe("aborted");
    expect(await dGone).toBe("aborted");
    // /c under v=1 is still asked for; only v=2 of it went away. Release every page as it is taken.
    const release = setInterval(() => gates.splice(0).forEach((g) => g()), 10);
    try {
      expect((await Promise.all(busy)).map((r) => r.status)).toEqual([200, 200]);
      expect((await dKept).status).toBe(200);
      expect((await c).status).toBe(200);
    } finally {
      clearInterval(release);
    }
    // The v=2 shot of /c was never taken; /c v=1 and /d were.
    expect(shot.sort()).toEqual(["/a", "/b", "/c", "/d"]);
  });

  it("takes no page for a shot whose only request closed while it waited (#1874)", async () => {
    let count = 0;
    const gates: (() => void)[] = [];
    const s = await start(async () => {
      count++;
      await new Promise<void>((done) => gates.push(done));
      return PNG;
    });
    const busy = [get(s, "route=/a&w=200&h=200&v=1"), get(s, "route=/b&w=200&h=200&v=1")];
    await vi.waitFor(() => expect(count).toBe(2));
    const drop = new AbortController();
    const gone = fetch(`${s.url}api/canvas/shot?route=/c&w=200&h=200&v=1`, { signal: drop.signal }).catch(() => "aborted");
    await new Promise((r) => setTimeout(r, 60));
    drop.abort();
    await gone;
    await new Promise((r) => setTimeout(r, 60));
    gates.splice(0).forEach((g) => g());
    expect((await Promise.all(busy)).map((r) => r.status)).toEqual([200, 200]);
    await new Promise((r) => setTimeout(r, 60));
    expect(count).toBe(2);
    // Asked again later, it is shot then.
    const again = get(s, "route=/c&w=200&h=200&v=1");
    await vi.waitFor(() => expect(count).toBe(3));
    gates.splice(0).forEach((g) => g());
    expect((await again).status).toBe(200);
  });

  it("shoots the main app for branch=main, and says so (409) while it isn't running", async () => {
    const calls: string[] = [];
    let s = await start(async (r) => {
      calls.push(r.url);
      return PNG;
    }, "http://127.0.0.1:6000/");
    expect((await get(s, "route=/settings&w=200&h=200&branch=main")).status).toBe(200);
    expect(calls).toEqual(["http://127.0.0.1:6000/settings"]);
    await s.close();
    s = await start(async () => PNG);
    const res = await get(s, "route=/&w=200&h=200&branch=main");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/main app/);
  });

  it("shoots an option's own dev server for option=<id>, not the main app (#331)", async () => {
    const calls: string[] = [];
    const options: Record<string, ShotOption> = {
      "late-b": { url: "http://127.0.0.1:6101/" },
    };
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://127.0.0.1:5173/",
      port: 0,
      canvasShooter: async (r) => (calls.push(r.url), PNG),
      mainUrl: () => "http://127.0.0.1:6000/",
      shotOption: (id) => options[id],
    });
    const res = await get(server, "route=/invoices&w=200&h=200&option=late-b&v=1");
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(calls).toEqual(["http://127.0.0.1:6101/invoices"]);
    // The same route of the project's app is another shot, of another server.
    await (await get(server, "route=/invoices&w=200&h=200&v=1")).arrayBuffer();
    expect(calls).toEqual(["http://127.0.0.1:6101/invoices", "http://127.0.0.1:5173/invoices"]);
    // An option not in the current set is a 404; with branch=main, a 400.
    const missing = await get(server, "route=/&w=200&h=200&option=late-z");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toMatch(/option/);
    expect((await get(server, "route=/&w=200&h=200&option=late-b&branch=main")).status).toBe(400);
    expect(calls).toHaveLength(2);
  });

  it("keys an option's shot by its own folder, so a rewritten option shoots again (#331)", async () => {
    const optionDir = project();
    let shots = 0;
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://127.0.0.1:5173/",
      port: 0,
      projectRoot: project(),
      canvasShooter: async () => (shots++, PNG),
      shotOption: (id) => (id === "late-a" ? { url: "http://127.0.0.1:6102/", root: optionDir } : undefined),
    });
    const url = `${server.url}api/canvas/shot?route=/&w=200&h=200&option=late-a&v=0`;
    const first = await fetch(url);
    const etag = first.headers.get("etag")!;
    expect(first.status).toBe(200);
    expect((await fetch(url, { headers: { "if-none-match": etag } })).status).toBe(304);
    expect(shots).toBe(1);
    // A Retry rewrites the option's files: after the 1 s fingerprint memo, it is a new shot with a new ETag.
    writeFileSync(path.join(optionDir, "src", "App.tsx"), "export const App = () => 'late';\n");
    await new Promise((r) => setTimeout(r, 1100));
    const changed = await fetch(url, { headers: { "if-none-match": etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    expect(shots).toBe(2);
    // Frame status (FR-8) is about the project's app only.
    expect(server.shotTakenAt("/")).toBeUndefined();
  });

  it("answers 503 when no screenshot browser can be had, and 400 for a bad query", async () => {
    const s = await start(async () => {
      throw new ScreenshotsUnavailableError("no browser");
    });
    const res = await get(s, "route=/&w=200&h=200");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "no browser" });
    expect((await get(s, "route=/&w=0&h=200")).status).toBe(400);
  });
});

describe("the shot cache on disk and in the browser (load perf)", () => {
  const startIn = async (root: string, shoot: (r: CanvasShotRequest) => Promise<Buffer>) => {
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://127.0.0.1:5173/",
      port: 0,
      canvasShooter: shoot,
      projectRoot: root,
    });
    return server;
  };

  it("keeps shots on disk: a restarted server serves them without shooting, until the source changes", async () => {
    const root = project();
    let shots = 0;
    const shoot = async () => (shots++, PNG);
    let s = await startIn(root, shoot);
    expect((await get(s, "route=/a&w=200&h=200&v=0")).status).toBe(200);
    expect(shots).toBe(1);
    // Written in the background: wait for it.
    const dir = path.join(root, SHOT_CACHE_DIR);
    const kept = () => existsSync(dir) && readdirSync(dir).some((n) => n.endsWith(".png"));
    for (let i = 0; i < 50 && !kept(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(kept()).toBe(true);
    await s.close();
    s = await startIn(root, shoot);
    const again = await get(s, "route=/a&w=200&h=200&v=0");
    expect(again.status).toBe(200);
    expect(Buffer.from(await again.arrayBuffer())).toEqual(PNG);
    expect(shots).toBe(1);
    // An edit to the source: the old shot is not the app any more.
    await s.close();
    const file = path.join(root, "src", "App.tsx");
    writeFileSync(file, "export const App = () => 1;\n");
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    s = await startIn(root, shoot);
    expect((await get(s, "route=/a&w=200&h=200&v=0")).status).toBe(200);
    expect(shots).toBe(2);
  });

  it("says when a route's newest shot was taken, for a frame on a snapshot (FR-8): now for a new one, the file's time for a kept one", async () => {
    const root = project();
    let s = await startIn(root, async () => PNG);
    expect(s.shotTakenAt("/a")).toBeUndefined();
    const before = Date.now();
    expect((await get(s, "route=/a&w=200&h=200&v=0")).status).toBe(200);
    const taken = s.shotTakenAt("/a?tab=1");
    expect(taken).toBeDefined();
    expect(Date.parse(taken!)).toBeGreaterThanOrEqual(before - 1000);
    expect(s.shotTakenAt("/b")).toBeUndefined();
    const dir = path.join(root, SHOT_CACHE_DIR);
    const kept = () => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".png")) : []);
    for (let i = 0; i < 50 && !kept().length; i++) await new Promise((r) => setTimeout(r, 20));
    const old = new Date("2026-11-28T10:00:00.000Z");
    utimesSync(path.join(dir, kept()[0]!), old, old);
    await s.close();
    s = await startIn(root, async () => PNG);
    expect((await get(s, "route=/a&w=200&h=200&v=0&cache=only")).status).toBe(200);
    expect(s.shotTakenAt("/a")).toBe(old.toISOString());
  });

  it("answers If-None-Match with a 304 when the shot is the same", async () => {
    const s = await startIn(project(), async () => PNG);
    const first = await get(s, "route=/a&w=200&h=200&v=0");
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    expect(first.headers.get("cache-control")).toContain("no-cache");
    const again = await fetch(`${s.url}api/canvas/shot?route=/a&w=200&h=200&v=0`, { headers: { "if-none-match": etag! } });
    expect(again.status).toBe(304);
    // Another size is another shot.
    const other = await fetch(`${s.url}api/canvas/shot?route=/a&w=300&h=200&v=0`, { headers: { "if-none-match": etag! } });
    expect(other.status).toBe(200);
  });

  it("cache=only shoots a cold first open's first misses at once (#1631), then answers 404 at once on a miss and takes the shot later", async () => {
    let shots = 0;
    const s = await startIn(project(), async () => (shots++, PNG));
    // No shot is kept on a first open: its first four misses are shot now and answered when done.
    for (const r of ["/e1", "/e2", "/e3", "/e4"]) {
      const first = await get(s, `route=${r}&w=200&h=200&v=0&cache=only`);
      expect(first.status).toBe(200);
      expect(Buffer.from(await first.arrayBuffer())).toEqual(PNG);
    }
    expect(shots).toBe(4);
    const miss = await get(s, "route=/b&w=200&h=200&v=0&cache=only");
    expect(miss.status).toBe(404);
    expect(miss.headers.get("cache-control")).toBe("no-store");
    expect(shots).toBe(4);
    // The default background wait is 3 s.
    for (let i = 0; i < 100 && shots === 4; i++) await new Promise((r) => setTimeout(r, 50));
    expect(shots).toBe(5);
    const hit = await get(s, "route=/b&w=200&h=200&v=0&cache=only");
    expect(hit.status).toBe(200);
    expect(shots).toBe(5);
  }, 10_000);

  it("holds at most `concurrency` cache=only misses at a time (#1631), and answers 404 when a held shot fails", async () => {
    const release: (() => void)[] = [];
    let fail = false;
    const shoot = () =>
      new Promise<Buffer>((resolve, reject) => {
        if (fail) return reject(new Error("no browser"));
        release.push(() => resolve(PNG));
      });
    const s = await startIn(project(), shoot);
    const a = get(s, "route=/a&w=200&h=200&v=0&cache=only");
    const b = get(s, "route=/b&w=200&h=200&v=0&cache=only");
    for (let i = 0; i < 100 && release.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(release.length).toBe(2);
    // Two are held (the default concurrency): a third miss is not held.
    expect((await get(s, "route=/c&w=200&h=200&v=0&cache=only")).status).toBe(404);
    for (const r of release.splice(0)) r();
    expect((await a).status).toBe(200);
    expect((await b).status).toBe(200);
    // A held shot that fails answers like any miss.
    fail = true;
    expect((await get(s, "route=/d&w=200&h=200&v=0&cache=only")).status).toBe(404);
  });

  it("keeps a superseded v's shot that the new v joined, and drops it once both requests close (#1874)", async () => {
    const shot: string[] = [];
    const gates: (() => void)[] = [];
    const api = createCanvasShotApi({
      appUrl: "http://127.0.0.1:5173/",
      shoot: async (req) => (shot.push(new URL(req.url).pathname), await new Promise<void>((r) => gates.push(r)), PNG),
      fingerprint: async () => "fp",
      eagerMisses: 0,
    });
    const http = createServer((req, res) => {
      if (!api.handle(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    try {
      const { port } = http.address() as AddressInfo;
      const at = (q: string, signal?: AbortSignal) =>
        fetch(`http://127.0.0.1:${port}/api/canvas/shot?${q}`, { signal }).catch(() => "aborted" as const);
      const tick = () => new Promise((r) => setTimeout(r, 60));
      const busy = [at("route=/a&w=200&h=200&v=s-0"), at("route=/b&w=200&h=200&v=s-0")];
      await vi.waitFor(() => expect(shot).toHaveLength(2));
      // /c at s-0 waits for a page; the canvas bumps v and asks s-1, which joins it; then s-0's request closes.
      const old = new AbortController();
      const c0 = at("route=/c&w=200&h=200&v=s-0", old.signal);
      await tick();
      const c1 = at("route=/c&w=200&h=200&v=s-1");
      await tick();
      old.abort();
      expect(await c0).toBe("aborted");
      // /d at s-0 and s-1 both close: nobody waits for it any more.
      const d0 = new AbortController();
      const d1 = new AbortController();
      const gone = [at("route=/d&w=200&h=200&v=s-0", d0.signal)];
      await tick();
      gone.push(at("route=/d&w=200&h=200&v=s-1", d1.signal));
      await tick();
      d0.abort();
      d1.abort();
      expect(await Promise.all(gone)).toEqual(["aborted", "aborted"]);
      const release = setInterval(() => gates.splice(0).forEach((g) => g()), 10);
      try {
        const r = await c1;
        expect(r !== "aborted" && r.status).toBe(200);
        await Promise.all(busy);
        await tick();
      } finally {
        clearInterval(release);
      }
      // /c was taken once, for both v; /d never.
      expect(shot.sort()).toEqual(["/a", "/b", "/c"]);
    } finally {
      await api.close();
      await new Promise((r) => http.close(r));
    }
  });

  it("never holds a cache=only miss with eagerMisses 0", async () => {
    let shots = 0;
    const api = createCanvasShotApi({ appUrl: "http://127.0.0.1:5173/", shoot: async () => (shots++, PNG), eagerMisses: 0 });
    const http = createServer((req, res) => {
      if (!api.handle(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    try {
      const { port } = http.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/canvas/shot?route=/a&w=200&h=200&v=0&cache=only`);
      expect(res.status).toBe(404);
      expect(shots).toBe(0);
    } finally {
      await api.close();
      await new Promise((r) => http.close(r));
    }
  });

  it("warms up with the editor's first tile of /: its cache=only request is answered from that one shot (#1631)", async () => {
    const urls: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const api = createCanvasShotApi({
      appUrl: "http://127.0.0.1:5173/",
      shoot: async (req) => (urls.push(`${req.url} ${req.width}x${req.height}`), await slow, PNG),
      fingerprint: async () => "fp",
      eagerMisses: 0,
      warm: true,
    });
    const http = createServer((req, res) => {
      if (!api.handle(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    try {
      const { port } = http.address() as AddressInfo;
      const at = (q: string) => fetch(`http://127.0.0.1:${port}/api/canvas/shot?${q}`);
      // Asked while the warm-up is still shooting: the request joins that shot (no eager miss is left to take it).
      await vi.waitFor(() => expect(urls).toHaveLength(1));
      const first = at("route=%2F&w=1280&h=800&v=s-0&cache=only");
      release();
      const res = await first;
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
      // Asked again: from the cache.
      expect((await at("route=%2F&w=1280&h=800&v=s-0&cache=only")).status).toBe(200);
      // Another tile is not warmed: a miss, as before.
      expect((await at("route=%2Fa&w=1280&h=800&v=s-0&cache=only")).status).toBe(404);
      expect(urls).toEqual(["http://127.0.0.1:5173/ 1280x800"]);
    } finally {
      await api.close();
      await new Promise((r) => http.close(r));
    }
  });

  it("answers a new v with the shot of the same source under another v, never another source's (#1631)", async () => {
    const urls: string[] = [];
    let source = "fp-1";
    let release!: () => void;
    let slow: Promise<void> = Promise.resolve();
    const api = createCanvasShotApi({
      appUrl: "http://127.0.0.1:5173/",
      shoot: async (req) => (urls.push(new URL(req.url).pathname), await slow, PNG),
      fingerprint: async () => source,
      eagerMisses: 0,
      backgroundIdleMs: 60_000,
    });
    const http = createServer((req, res) => {
      if (!api.handle(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    try {
      const { port } = http.address() as AddressInfo;
      const at = (q: string) => fetch(`http://127.0.0.1:${port}/api/canvas/shot?${q}`);
      // Shot under v=s-0; the editor's reload count then moves on to s-1: the same picture, with no new shot.
      expect((await at("route=%2Fa&w=1280&h=800&v=s-0")).status).toBe(200);
      const again = await at("route=%2Fa&w=1280&h=800&v=s-1&cache=only");
      expect(again.status).toBe(200);
      expect(Buffer.from(await again.arrayBuffer()).equals(PNG)).toBe(true);
      expect(urls).toEqual(["/a"]);
      // Another size, or a route never shot: a miss, as before.
      expect((await at("route=%2Fa&w=800&h=800&v=s-1&cache=only")).status).toBe(404);
      expect((await at("route=%2Fb&w=1280&h=800&v=s-1&cache=only")).status).toBe(404);
      // A shot still being taken under s-0 is joined.
      slow = new Promise<void>((r) => (release = r));
      const first = at("route=%2Fc&w=1280&h=800&v=s-0");
      await vi.waitFor(() => expect(urls).toContain("/c"));
      const joined = at("route=%2Fc&w=1280&h=800&v=s-1&cache=only");
      release();
      expect((await first).status).toBe(200);
      expect((await joined).status).toBe(200);
      expect(urls.filter((u) => u === "/c")).toHaveLength(1);
      // A full request under a new v of the same source: that picture too, with no new shot.
      expect((await at("route=%2Fa&w=1280&h=800&v=s-2")).status).toBe(200);
      expect(urls.filter((u) => u === "/a")).toHaveLength(1);
      // The source changed (an edit, then its hot reload): the old picture is never shown for it.
      source = "fp-2";
      expect((await at("route=%2Fa&w=1280&h=800&v=s-3&cache=only")).status).toBe(404);
      expect((await at("route=%2Fa&w=1280&h=800&v=s-3")).status).toBe(200);
      expect(urls.filter((u) => u === "/a")).toHaveLength(2);
    } finally {
      await api.close();
      await new Promise((r) => http.close(r));
    }
  });

  it("parses cache=only, and nothing else", () => {
    expect(parseShotQuery(new URLSearchParams("route=/&w=200&h=200&cache=only"))).toMatchObject({ cachedOnly: true });
    expect(parseShotQuery(new URLSearchParams("route=/&w=200&h=200"))).not.toHaveProperty("cachedOnly");
    expect(parseShotQuery(new URLSearchParams("route=/&w=200&h=200&cache=all"))).toEqual({ error: '"cache" must be "only" or omitted' });
  });
});

describe("sourceFingerprint", () => {
  it("changes when a source file changes, not for dependencies, builds or hidden folders", async () => {
    const root = project();
    const a = await sourceFingerprint(root);
    expect(await sourceFingerprint(root)).toBe(a);
    for (const d of ["node_modules", "dist", ".inspa", ".git"]) {
      mkdirSync(path.join(root, d), { recursive: true });
      writeFileSync(path.join(root, d, "x.js"), "1");
    }
    expect(await sourceFingerprint(root)).toBe(a);
    writeFileSync(path.join(root, "src", "New.tsx"), "x");
    expect(await sourceFingerprint(root)).not.toBe(a);
  });
});

describe("prune", () => {
  it("keeps the newest shots", async () => {
    const dir = project();
    for (let i = 0; i < 5; i++) {
      const f = path.join(dir, `${i}.png`);
      writeFileSync(f, "x");
      utimesSync(f, new Date(), new Date(Date.now() + i * 1000));
    }
    await prune(dir, 2);
    expect(
      readdirSync(dir)
        .filter((n) => n.endsWith(".png"))
        .sort(),
    ).toEqual(["3.png", "4.png"]);
  });
});
