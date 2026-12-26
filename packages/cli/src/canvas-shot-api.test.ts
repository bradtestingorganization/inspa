import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScreenshotsUnavailableError } from "@inspa/core";
import type { CanvasShotRequest, ShotOption } from "./canvas-shot-api.js";
import { createCanvasShotApi, PAGE_NOTE, PAGE_READY, parseShotQuery, prune, SHOT_CACHE_DIR, sourceFingerprint } from "./canvas-shot-api.js";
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

describe("PAGE_NOTE", () => {
  /** What the script says of a page at `at` with these lines, of which `links` are in its menu. */
  const noteOf = (at: string, words: string[], links: string[] = []) => {
    const document = {
      body: {
        innerText: [...links, ...words].join("\n"),
        querySelectorAll: (q: string) => (q.startsWith("a,") ? links.map((innerText) => ({ innerText })) : []),
      },
      querySelector: () => null,
    };
    return new Function("document", "window", "location", `return ${PAGE_NOTE(200)}`)(document, {}, { pathname: at }) as unknown;
  };

  it("says a page isn't there by its own words, not by a menu's link to the 404 page", () => {
    expect(noteOf("/ai", ["ERROR", "We can’t seem to find the page you are looking for!"])).toBe("missing");
    expect(noteOf("/ai", ["404 Error"])).toBe("missing");
    expect(noteOf("/blank", ["Blank Page"], ["Dashboard", "404 Error"])).toBeNull();
    expect(noteOf("/error-404", ["404 Error"])).toBeNull();
  });
});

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

  it("runs at most eight shots at a time and shares a shot between identical requests", async () => {
    let running = 0;
    let most = 0;
    let count = 0;
    // The first ones last until eight run, however slowly the requests come in; the 20 ms after that let a ninth show.
    let full!: () => void;
    const eight = new Promise<void>((r) => (full = r));
    const s = await start(async () => {
      count++;
      most = Math.max(most, ++running);
      if (running === 8) full();
      await eight;
      await new Promise((r) => setTimeout(r, 20));
      running--;
      return PNG;
    });
    const qs = (i: number) => `route=/p${i % 10}&w=200&h=200&v=1`;
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => get(s, qs(i))));
    expect(all.every((r) => r.status === 200)).toBe(true);
    expect(most).toBe(8);
    expect(count).toBe(10);
  });

  it("says when a page was empty or isn't there, and takes an empty one again next time", async () => {
    let taken = 0;
    const notes = ["blank", undefined, "missing"] as const;
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://127.0.0.1:5173/",
      port: 0,
      canvasShooter: async (r, onPage) => {
        const note = notes[taken++];
        onPage?.(r.url, { dataStates: null, ...(note ? { note } : {}) });
        return PNG;
      },
    });
    const note = async (route: string) => (await get(server!, `route=${route}&w=200&h=200&v=1`)).headers.get("x-inspa-picture");
    const empty = await get(server!, "route=/a&w=200&h=200&v=1");
    expect(empty.headers.get("x-inspa-picture")).toBe("blank");
    // A browser that kept it would ask with its ETag and be told nothing changed.
    expect(empty.headers.get("etag")).toBeNull();
    expect(empty.headers.get("cache-control")).toBe("no-store");
    expect(await note("/a")).toBeNull();
    expect(await note("/a")).toBeNull();
    expect(await note("/b")).toBe("missing");
    expect(await note("/b")).toBe("missing");
    expect(taken).toBe(3);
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
    expect((await get(s, "route=/a&w=200&h=200&v=0")).status).toBe(200);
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

  it("warms up with the editor's first tiles: their requests are answered from those shots (#1631)", async () => {
    const urls: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const api = createCanvasShotApi({
      appUrl: "http://127.0.0.1:5173/",
      shoot: async (req) => (urls.push(`${req.url} ${req.width}x${req.height}`), await slow, PNG),
      fingerprint: async () => "fp",
      warm: async () => ["/", "/a"],
    });
    const http = createServer((req, res) => {
      if (!api.handle(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    try {
      const { port } = http.address() as AddressInfo;
      const at = (q: string) => fetch(`http://127.0.0.1:${port}/api/canvas/shot?${q}`);
      // Asked while the warm-up is still shooting: the request joins that shot.
      await vi.waitFor(() => expect(urls).toHaveLength(2));
      const first = at("route=%2F&w=1280&h=800&v=s-0");
      release();
      const res = await first;
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
      // Asked again: from the cache.
      expect((await at("route=%2F&w=1280&h=800&v=s-0")).status).toBe(200);
      expect((await at("route=%2Fa&w=1280&h=800&v=s-0")).status).toBe(200);
      expect(urls).toEqual(["http://127.0.0.1:5173/ 1280x800", "http://127.0.0.1:5173/a 1280x800"]);
    } finally {
      await api.close();
      await new Promise((r) => http.close(r));
    }
  });

  it("holds the pictures nobody asked for yet back while a design's app starts, never one that is asked for", async () => {
    const urls: string[] = [];
    let go!: () => void;
    let started: Promise<void> | undefined = new Promise<void>((r) => (go = r));
    const api = createCanvasShotApi({
      appUrl: "http://127.0.0.1:5173/",
      shoot: async (req) => (urls.push(new URL(req.url).pathname), PNG),
      fingerprint: async () => "fp",
      warm: async () => ["/", "/a"],
      hold: () => started,
    });
    try {
      await api.frames.take({ route: "/asked", width: 1280, height: 800, theme: null }, "fp");
      expect(urls).toEqual(["/asked"]);
      started = undefined;
      go();
      await vi.waitFor(() => expect(urls).toEqual(["/asked", "/", "/a"]));
    } finally {
      await api.close();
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
      const again = await at("route=%2Fa&w=1280&h=800&v=s-1");
      expect(again.status).toBe(200);
      expect(Buffer.from(await again.arrayBuffer()).equals(PNG)).toBe(true);
      expect(urls).toEqual(["/a"]);
      // A shot still being taken under s-0 is joined.
      slow = new Promise<void>((r) => (release = r));
      const first = at("route=%2Fc&w=1280&h=800&v=s-0");
      await vi.waitFor(() => expect(urls).toContain("/c"));
      const joined = at("route=%2Fc&w=1280&h=800&v=s-1");
      release();
      expect((await first).status).toBe(200);
      expect((await joined).status).toBe(200);
      expect(urls.filter((u) => u === "/c")).toHaveLength(1);
      // A full request under a new v of the same source: that picture too, with no new shot.
      expect((await at("route=%2Fa&w=1280&h=800&v=s-2")).status).toBe(200);
      expect(urls.filter((u) => u === "/a")).toHaveLength(1);
      // The source changed (an edit, then its hot reload): the old picture is never shown for it.
      source = "fp-2";
      expect((await at("route=%2Fa&w=1280&h=800&v=s-3")).status).toBe(200);
      expect(urls.filter((u) => u === "/a")).toHaveLength(2);
    } finally {
      await api.close();
      await new Promise((r) => http.close(r));
    }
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

describe("PAGE_READY", () => {
  function runPageReady(opts?: { text?: string; busy?: boolean }) {
    let now = 0;
    let onMutation: (() => void) | undefined;
    const disconnect = vi.fn();
    const observe = vi.fn();
    let text = opts?.text ?? "Hello";
    let busy = opts?.busy ?? false;
    const win: Record<string, unknown> = {};
    const doc = {
      body: {
        get innerText() {
          return text;
        },
        querySelector: () => null,
        querySelectorAll: () => (busy ? [{ checkVisibility: () => true }] : []),
      },
    };
    class FakeObserver {
      constructor(cb: () => void) {
        onMutation = cb;
      }
      observe = observe;
      disconnect = disconnect;
    }
    const check = new Function("window", "document", "performance", "MutationObserver", `return ${PAGE_READY}`) as (
      w: Record<string, unknown>,
      d: typeof doc,
      p: { now(): number },
      M: typeof FakeObserver,
    ) => boolean;
    return {
      poll: () => check(win, doc, { now: () => now }, FakeObserver),
      advance: (ms: number) => {
        now += ms;
      },
      mutate: () => onMutation?.(),
      setText: (next: string) => {
        text = next;
      },
      setBusy: (next: boolean) => {
        busy = next;
      },
      observe,
      disconnect,
    };
  }

  it("waits until mutations have settled for 300 ms, then disconnects", () => {
    const p = runPageReady();
    expect(p.poll()).toBe(false);
    expect(p.observe).toHaveBeenCalledTimes(1);
    p.advance(200);
    expect(p.poll()).toBe(false);
    p.mutate();
    p.advance(250);
    expect(p.poll()).toBe(false);
    p.advance(50);
    expect(p.poll()).toBe(true);
    expect(p.disconnect).toHaveBeenCalledTimes(1);
  });

  it("caps waiting for endless mutations at 1.5 s once content is drawn and not busy", () => {
    const p = runPageReady();
    expect(p.poll()).toBe(false);
    for (let i = 0; i < 14; i++) {
      p.advance(100);
      p.mutate();
      expect(p.poll()).toBe(false);
    }
    p.advance(100);
    p.mutate();
    expect(p.poll()).toBe(true);
    expect(p.disconnect).toHaveBeenCalledTimes(1);
  });

  it("does not start the settle cap while the page is blank or busy", () => {
    const p = runPageReady({ text: "", busy: false });
    expect(p.poll()).toBe(false);
    p.advance(2_000);
    expect(p.poll()).toBe(false);
    p.setText("Loaded");
    p.setBusy(true);
    p.advance(2_000);
    expect(p.poll()).toBe(false);
    p.setBusy(false);
    p.mutate();
    expect(p.poll()).toBe(false);
    p.advance(300);
    expect(p.poll()).toBe(true);
  });
});
