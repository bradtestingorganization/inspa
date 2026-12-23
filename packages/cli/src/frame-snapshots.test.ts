import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventSocketFrameSchema, FrameSnapshotUpdatedEventSchema, type FrameSnapshotUpdatedEvent } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { CanvasShotRequest } from "./canvas-shot-api.js";
import { parseFrameQuery } from "./frame-snapshots.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let server: InspaServer | undefined;
const sockets: WebSocket[] = [];
const tmps: string[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  // close() waits for the shots being written under the project's .inspa/, so the folder can go after.
  await server?.close();
  server = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

/** A throwaway project with one source file; `touch(n)` changes its source fingerprint (a distinct mtime each time). */
function project() {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-frames-"));
  tmps.push(dir);
  mkdirSync(path.join(dir, "src"));
  const file = path.join(dir, "src", "App.tsx");
  writeFileSync(file, "export const App = () => null;\n");
  const base = Math.floor(Date.now() / 1000) - 10_000;
  utimesSync(file, base, base);
  return { dir, touch: (n: number) => utimesSync(file, base + n * 100, base + n * 100) };
}

/** A fake shooter (no browser): a distinct PNG-looking buffer per shot; `stop()` makes it fail like a stopped app. */
function shooter() {
  const calls: CanvasShotRequest[] = [];
  let stopped = false;
  const shoot = async (r: CanvasShotRequest) => {
    if (stopped) throw new Error("connect ECONNREFUSED");
    calls.push(r);
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, calls.length]);
  };
  return { shoot, calls, stop: () => (stopped = true) };
}

async function start(shoot: (r: CanvasShotRequest) => Promise<Buffer>, root: string) {
  // No project file watcher (#12): these tests send the hot reloads themselves, and its `file.changed` for `touch()`
  // would add a re-shoot at a time the counts below can't know.
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:5173/", port: 0, projectRoot: root, canvasShooter: shoot, fileWatch: false });
  return server;
}

/** The event socket's `frames.snapshot.updated` events, in order. */
async function listen(s: InspaServer) {
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/events`, { headers: { origin: `http://127.0.0.1:${s.port}` } });
  sockets.push(ws);
  const updates: FrameSnapshotUpdatedEvent[] = [];
  const marks = new Set<string>();
  const waiters: Array<() => void> = [];
  ws.on("message", (data) => {
    const frame = EventSocketFrameSchema.parse(JSON.parse(String(data)));
    if (frame.kind !== "event") return;
    if (frame.event.type === "frames.snapshot.updated") updates.push(FrameSnapshotUpdatedEventSchema.parse(frame.event));
    if (frame.event.type === "file.changed") marks.add(frame.event.files[0]!);
    for (const w of waiters.splice(0)) w();
  });
  await new Promise<void>((ok, fail) => {
    ws.once("open", () => ok());
    ws.once("error", fail);
  });
  let n = 0;
  return {
    updates,
    /** Waits until every event published so far has arrived: a marker sent after them comes back. */
    async flush() {
      const id = `mark-${++n}`;
      s.events.publish({ type: "file.changed", files: [id], by: "outside" });
      await new Promise<void>((ok, fail) => {
        const timer = setTimeout(() => fail(new Error(`no ${id}`)), 10_000);
        const check = () => {
          if (marks.has(id)) {
            clearTimeout(timer);
            ok();
          } else waiters.push(check);
        };
        check();
      });
    },
  };
}

const snapshot = (s: InspaServer, id: string, qs = "") => fetch(`${s.url}api/frames/${id}/snapshot${qs ? `?${qs}` : ""}`);
const post = (s: InspaServer, what: string, body: unknown) =>
  fetch(`${s.url}api/frames/live/${what}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inspa-token": s.token },
    body: JSON.stringify(body),
  });
const hotReload = (s: InspaServer) => s.events.publish({ type: "hmr.applied", route: "/" });

describe("GET /api/frames/:frameId/snapshot (#439, SH-3)", () => {
  it("is 404 before the frame's first shot and its PNG after, and says so on the event socket", async () => {
    const { dir } = project();
    const shots = shooter();
    const s = await start(shots.shoot, dir);
    const events = await listen(s);

    const first = await snapshot(s, "f1", "route=/invoices&w=1280&h=800&theme=dark");
    expect(first.status).toBe(404);
    expect(first.headers.get("content-type")).toContain("application/json");

    await s.frames.idle();
    await events.flush();
    expect(events.updates).toEqual([
      { type: "frames.snapshot.updated", frameId: "f1", route: "/invoices", url: "/api/frames/f1/snapshot?v=1", version: 1, takenAt: expect.any(String) },
    ]);
    expect(shots.calls).toEqual([{ url: "http://127.0.0.1:5173/invoices", width: 1280, height: 800, theme: "dark", scheme: null, source: expect.any(String) }]);

    // The event's url is enough: the daemon kept what the frame shows.
    const after = await fetch(new URL(events.updates[0]!.url, s.url));
    expect(after.status).toBe(200);
    expect(after.headers.get("content-type")).toBe("image/png");
    expect(after.headers.get("x-inspa-snapshot-version")).toBe("1");
    expect(after.headers.get("x-inspa-snapshot-taken-at")).toBe(events.updates[0]!.takenAt);
    expect(Buffer.from(await after.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));

    const list = (await (await fetch(`${s.url}api/frames/snapshots`)).json()) as { snapshots: unknown[] };
    expect(list.snapshots).toEqual([
      {
        frameId: "f1",
        route: "/invoices",
        width: 1280,
        height: 800,
        theme: "dark",
        url: "/api/frames/f1/snapshot?v=1",
        version: 1,
        takenAt: events.updates[0]!.takenAt,
      },
    ]);
  });

  it("tells the check pass what each canvas frame shows, the most recently asked first (#444)", async () => {
    const { dir } = project();
    const s = await start(shooter().shoot, dir);
    expect(s.frames.frames()).toEqual([]);
    await snapshot(s, "wide", "route=/invoices&w=1280&h=800");
    await snapshot(s, "phone", "route=/invoices&w=390&h=844&scheme=dark");
    await snapshot(s, "other", "route=/clients&w=1280&h=800");
    await snapshot(s, "wide", "route=/invoices&w=1440&h=900");
    await s.frames.idle();
    expect(s.frames.frames()).toEqual([
      { route: "/invoices", width: 1440, height: 900, theme: null, scheme: null },
      { route: "/clients", width: 1280, height: 800, theme: null, scheme: null },
      { route: "/invoices", width: 390, height: 844, theme: null, scheme: "dark" },
    ]);
  });

  it("answers 404 for a frame it was never told about, and 400 for a bad id or query", async () => {
    const { dir } = project();
    const s = await start(shooter().shoot, dir);
    expect((await snapshot(s, "nope")).status).toBe(404);
    expect((await snapshot(s, "a%20b", "w=200&h=200")).status).toBe(400);
    expect((await snapshot(s, "f1", "w=10&h=200")).status).toBe(400);
    expect((await snapshot(s, "f1", "route=/x")).status).toBe(400);
  });

  it("re-shoots after a hot reload exactly the stale frames, once each, with the version bumped", async () => {
    const { dir, touch } = project();
    const shots = shooter();
    const s = await start(shots.shoot, dir);
    const events = await listen(s);
    for (const id of ["f1", "f2"]) expect((await snapshot(s, id, `route=/${id}&w=400&h=300`)).status).toBe(404);
    await s.frames.idle();

    // The source changes, and f3 is first shot after the change: only f1 and f2 are stale.
    touch(1);
    expect((await snapshot(s, "f3", "route=/f3&w=400&h=300")).status).toBe(404);
    await s.frames.idle();
    await events.flush();
    // f1 and f2 are shot in one pass, side by side (the shots' concurrency cap), so either can finish first.
    expect(events.updates.map((e) => [e.frameId, e.version]).sort()).toEqual([
      ["f1", 1],
      ["f2", 1],
      ["f3", 1],
    ]);
    events.updates.length = 0;

    // Two reloads inside the debounce are one re-shoot.
    hotReload(s);
    hotReload(s);
    await s.frames.idle();
    await events.flush();
    expect(events.updates.map((e) => [e.frameId, e.version, e.url]).sort()).toEqual([
      ["f1", 2, "/api/frames/f1/snapshot?v=2"],
      ["f2", 2, "/api/frames/f2/snapshot?v=2"],
    ]);
    expect(shots.calls).toHaveLength(5);
    const f1 = await snapshot(s, "f1");
    expect(f1.headers.get("x-inspa-snapshot-version")).toBe("2");

    // A reload with no source change re-shoots nothing.
    events.updates.length = 0;
    hotReload(s);
    await s.frames.idle();
    await events.flush();
    expect(events.updates).toEqual([]);
    expect(shots.calls).toHaveLength(5);
  });

  it("keeps serving the last snapshot, with its takenAt, while the app is stopped", async () => {
    const { dir, touch } = project();
    const shots = shooter();
    const s = await start(shots.shoot, dir);
    const events = await listen(s);
    await snapshot(s, "f1", "route=/&w=400&h=300");
    await s.frames.idle();
    const before = await snapshot(s, "f1");
    const takenAt = before.headers.get("x-inspa-snapshot-taken-at");

    shots.stop();
    touch(1);
    hotReload(s);
    await s.frames.idle();
    await events.flush();
    expect(events.updates.map((e) => e.version)).toEqual([1]);
    const still = await snapshot(s, "f1");
    expect(still.status).toBe(200);
    expect(still.headers.get("x-inspa-snapshot-version")).toBe("1");
    expect(still.headers.get("x-inspa-snapshot-taken-at")).toBe(takenAt);
  });

  it("serves a restarted daemon's frame from the shot kept on disk, without shooting", async () => {
    const { dir } = project();
    const first = shooter();
    let s = await start(first.shoot, dir);
    await snapshot(s, "f1", "route=/&w=400&h=300");
    await s.frames.idle();
    await s.close();

    const again = shooter();
    s = await start(again.shoot, dir);
    const res = await snapshot(s, "f1", "route=/&w=400&h=300");
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    expect(again.calls).toEqual([]);
  });
});

describe("POST /api/frames/live/* (#439, SH-3)", () => {
  it("leases 8 live frames, refuses the 9th with the live ids, and frees a slot on release", async () => {
    const { dir } = project();
    const s = await start(shooter().shoot, dir);
    const leases: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const r = await post(s, "acquire", { frameId: `f${i}`, holder: "window-1" });
      expect(r.status).toBe(200);
      const body = (await r.json()) as { ok: true; lease: { frameId: string; leaseId: string; expiresAt: string } };
      expect(body.lease.frameId).toBe(`f${i}`);
      expect(Date.parse(body.lease.expiresAt)).toBeGreaterThan(Date.now());
      leases.push(body.lease.leaseId);
    }
    const ninth = await post(s, "acquire", { frameId: "f9" });
    expect(ninth.status).toBe(409);
    expect(await ninth.json()).toMatchObject({ ok: false, reason: "budget", live: ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8"] });

    expect(await (await post(s, "release", { leaseId: leases[0] })).json()).toEqual({ ok: true, released: true });
    expect((await post(s, "acquire", { frameId: "f9" })).status).toBe(200);

    const renewed = await post(s, "renew", { leaseId: leases[1] });
    expect(renewed.status).toBe(200);
    expect(await renewed.json()).toMatchObject({ ok: true, lease: { frameId: "f2", leaseId: leases[1] } });
    const gone = await post(s, "renew", { leaseId: leases[0] });
    expect(gone.status).toBe(409);
    expect(await gone.json()).toMatchObject({ ok: false, reason: "expired" });

    expect((await post(s, "acquire", { frameId: "a/b" })).status).toBe(400);
    expect((await post(s, "renew", {})).status).toBe(400);
  });
});

describe("parseFrameQuery", () => {
  it("names nothing, a whole spec, or what is wrong", () => {
    expect(parseFrameQuery(new URLSearchParams("v=3"))).toBeUndefined();
    expect(parseFrameQuery(new URLSearchParams("w=390&h=844"))).toEqual({ route: "/", width: 390, height: 844, theme: null, scheme: null });
    expect(parseFrameQuery(new URLSearchParams("route=/a&w=390&h=844&theme=dark&scheme=dark"))).toEqual({
      route: "/a",
      width: 390,
      height: 844,
      theme: "dark",
      scheme: "dark",
    });
    expect(parseFrameQuery(new URLSearchParams("route=//evil&w=390&h=844"))).toEqual({ error: expect.stringContaining("route") });
    expect(parseFrameQuery(new URLSearchParams("theme=dark"))).toEqual({ error: expect.stringContaining('"w"') });
  });
});
