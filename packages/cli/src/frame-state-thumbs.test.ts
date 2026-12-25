import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Fixture, serializeFixturesFile } from "@inspa/core";
import { type DaemonEvent, FRAME_STATE_THUMB_HEIGHT, FRAME_STATE_THUMB_WIDTH, FrameStatesSchema, SessionStepSchema } from "@inspa/protocol";
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CanvasShotRequest, type PageFacts, thumbViewport } from "./canvas-shot-api.js";
import { createEventBus, type EventBus } from "./event-bus.js";
import { createStateThumbs, type StateThumbs } from "./frame-state-thumbs.js";
import { createFrameStatesApi, type FrameStatesApi } from "./frame-states-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let root: string;
let server: InspaServer;
let api: FrameStatesApi;
let thumbs: StateThumbs;
let bus: EventBus;
let events: DaemonEvent[];
let shots: CanvasShotRequest[];
let running = 0;
let maxRunning = 0;
let slowMs = 30;
/** What the fake app declares in each page (`window.__INSPA__.dataStates`, #291); undefined: the shooter says nothing. */
let declares: unknown;

/** Ledgerly's invoices fixtures: a data answer and an empty one. */
const fixture = (body: unknown): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status: 200,
  headers: { "content-type": "application/json" },
  body,
  recordedAt: "2026-12-11T00:00:00.000Z",
  from: "http://localhost:5173",
});

/** A real PNG of the size the shot asked for (the scaled size for a thumbnail), like the headless browser's. */
function png(width: number, height: number): Buffer {
  const img = new PNG({ width, height });
  img.data.fill(0xee);
  return PNG.sync.write(img);
}

/** A PNG's size, from its IHDR chunk. */
const sizeOf = (b: Buffer) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) });

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-state-thumbs-"));
  mkdirSync(path.join(root, ".inspa"));
  mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
  writeFileSync(path.join(root, "inspa", "fixtures", "default.json"), serializeFixturesFile("default", [fixture([{ id: 1 }])]));
  writeFileSync(path.join(root, "inspa", "fixtures", "no-invoices.json"), serializeFixturesFile("no-invoices", [fixture([])]));
  writeFileSync(
    path.join(root, ".inspa", "workspace.json"),
    JSON.stringify({ schemaVersion: 2, screens: [{ id: "invoices", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] }),
  );
  bus = createEventBus();
  events = [];
  bus.subscribe((f) => events.push(f.event));
  shots = [];
  running = 0;
  maxRunning = 0;
  slowMs = 30;
  declares = undefined;
  const late: { server?: InspaServer } = {};
  thumbs = createStateThumbs({ shots: () => late.server?.shots, events: bus, onReady: (id) => void api.thumbsReady(id), readyDebounceMs: 20 });
  api = createFrameStatesApi({ root, events: bus, thumbs });
  const canvasShooter = async (r: CanvasShotRequest, onPage?: PageFacts) => {
    shots.push(r);
    if (declares !== undefined) onPage?.(r.url, { dataStates: declares });
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((res) => setTimeout(res, r.scaleTo ? slowMs : 30));
    running--;
    return r.scaleTo ? png(r.scaleTo.width, r.scaleTo.height) : png(r.width, r.height);
  };
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:5173/",
    port: 0,
    projectRoot: root,
    events: bus,
    canvasShooter,
    fileWatch: false,
    api: (req, res) => api(req, res),
  });
  late.server = server;
});

afterEach(async () => {
  thumbs.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const states = async () => FrameStatesSchema.parse(await (await fetch(new URL("/api/frames/states?frameId=invoices", server.url).href)).json());

/** GETs the report until every state has a thumbnail; fails past `ms`. */
async function untilThumbs(ms: number) {
  const start = Date.now();
  for (;;) {
    const r = await states();
    if (r.states.every((s) => s.thumbnail)) return { report: r, ms: Date.now() - start };
    if (Date.now() - start > ms) throw new Error(`no thumbnails after ${ms} ms: ${JSON.stringify(r.states)}`);
    await new Promise((res) => setTimeout(res, 50));
  }
}

/**
 * Resolves with the first event of `type` (already heard, or heard from now on); fails past `ms`. The report is sent
 * again only after the renders' debounce (`readyDebounceMs`), so a GET can show the thumbnails before it is.
 */
function untilEvent<T extends DaemonEvent["type"]>(type: T, ms: number): Promise<Extract<DaemonEvent, { type: T }>> {
  const seen = events.find((e) => e.type === type);
  if (seen) return Promise.resolve(seen as Extract<DaemonEvent, { type: T }>);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`no ${type} after ${ms} ms`));
    }, ms);
    const off = bus.subscribe((f) => {
      const e = f.event as DaemonEvent;
      if (e.type !== type) return;
      clearTimeout(timer);
      off();
      resolve(e as Extract<DaemonEvent, { type: T }>);
    });
  });
}

const landed = (route?: string) =>
  bus.publish({
    type: "step.added",
    sessionId: "s1",
    step: SessionStepSchema.parse({ n: 1, kind: "prompt", summary: "Bigger title", ...(route ? { route } : {}), at: "2026-12-11T20:00:00.000Z" }),
  });

describe("state thumbnails (FR-3, #1456)", () => {
  it("the first answer has none (never made up); within 3 s each fixture state has a 264 × 180 PNG", async () => {
    const first = await states();
    expect(first.states.map((s) => s.id)).toEqual(["default", "no-invoices", "loading", "request-error"]);
    expect(first.states.every((s) => s.thumbnail === undefined)).toBe(true);

    const { report, ms } = await untilThumbs(3000);
    expect(ms).toBeLessThan(3000);
    for (const s of report.states) {
      expect(s.thumbnail).toMatch(new RegExp(`^/api/frames/invoices/states/${s.id}/thumb\\.png\\?v=[0-9a-f]{16}$`));
      const res = await fetch(new URL(s.thumbnail!, server.url).href);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(sizeOf(Buffer.from(await res.arrayBuffer()))).toEqual({ width: FRAME_STATE_THUMB_WIDTH, height: FRAME_STATE_THUMB_HEIGHT });
    }
    // Laid out at the screen's width (not a phone's), in that state, then scaled down; one render per state.
    expect(shots).toHaveLength(4);
    for (const r of shots) {
      expect({ width: r.width, height: r.height }).toEqual(thumbViewport(1280));
      expect(r.scaleTo).toEqual({ width: 264, height: 180 });
    }
    expect(
      shots
        .map((r) => new URL(r.url).searchParams.get("__inspa_state"))
        .filter(Boolean)
        .sort(),
    ).toEqual(["default", "no-invoices"]);
    // The held states (#1873) load as the editor's rows do, with the request hold, once the first page has answered.
    // Thumbnails render side by side, so either can be first.
    expect(
      shots
        .map((r) => new URL(r.url).searchParams.get("__inspa_requests"))
        .filter(Boolean)
        .sort(),
    ).toEqual(["error", "loading"]);
    // The editor hears it: the report is sent again with the thumbnails (after the debounce, so wait for it).
    const changed = await untilEvent("frames.states.changed", 3000);
    expect(changed.frameId).toBe("invoices");
    expect(changed.report.states.some((s) => s.thumbnail)).toBe(true);
  });

  it("the app's declared states are listed under their values and pictured on the app's own query (#1873)", async () => {
    declares = { query: "state", values: ["empty", "error"] };
    // Unknown until the first page has loaded: only the fixtures files and the held states.
    expect((await states()).states.map((s) => s.id)).toEqual(["default", "no-invoices", "loading", "request-error"]);
    const changed = await untilEvent("frames.states.changed", 3000);
    expect(changed.report.states.map((s) => s.id)).toEqual(["default", "no-invoices", "empty", "loading", "error", "request-error"]);
    const { report, ms } = await untilThumbs(3000);
    expect(ms).toBeLessThan(3000);
    expect(report.states.find((s) => s.id === "empty")?.source).toEqual({ from: "declared", query: "state", value: "empty" });
    const urls = shots.map((r) => new URL(r.url));
    // Each declared state is pictured on the route the editor's row loads: `?state=<value>`, never `__inspa_state`.
    for (const v of ["empty", "error"]) {
      const shot = urls.filter((u) => u.searchParams.get("state") === v);
      expect(shot).toHaveLength(1);
      expect(shot[0]!.pathname).toBe("/invoices");
      expect(shot[0]!.searchParams.get("__inspa_state")).toBeNull();
    }
    // Each picture is the state's own PNG, served by its thumbnail route.
    for (const id of ["empty", "error", "loading", "request-error"]) {
      const s = report.states.find((x) => x.id === id)!;
      const res = await fetch(new URL(s.thumbnail!, server.url).href);
      expect(res.status).toBe(200);
      expect(sizeOf(Buffer.from(await res.arrayBuffer()))).toEqual({ width: FRAME_STATE_THUMB_WIDTH, height: FRAME_STATE_THUMB_HEIGHT });
    }
  });

  it("a landed edit on the page changes the thumbnail URL; a hot reload doesn't", async () => {
    const before = (await untilThumbs(3000)).report;
    bus.publish({ type: "hmr.applied", route: "/invoices", files: ["src/pages/Invoices.tsx"] });
    const afterHmr = await states();
    expect(afterHmr.states.map((s) => s.thumbnail)).toEqual(before.states.map((s) => s.thumbnail));
    expect(shots).toHaveLength(4);

    landed("/invoices?tab=all");
    const after = (await untilThumbs(3000)).report;
    for (const [i, s] of after.states.entries()) expect(s.thumbnail).not.toBe(before.states[i]!.thumbnail);
    expect(shots).toHaveLength(8);

    // An edit on another page leaves this one's pictures alone.
    landed("/customers");
    const still = await states();
    expect(still.states.map((s) => s.thumbnail)).toEqual(after.states.map((s) => s.thumbnail));
  });

  it("a pinned state gets its own picture, replayed over its base state", async () => {
    const recipe = { route: "/invoices", state: "default", steps: [{ action: "click", target: { selector: "[data-testid=new-invoice]", src: null } }] };
    const pinned = await fetch(new URL("/api/frames/states/pin", server.url).href, {
      method: "POST",
      headers: { "content-type": "application/json", "x-inspa-token": server.token },
      body: JSON.stringify({ frameId: "invoices", name: "New invoice", recipe }),
    });
    expect(pinned.status).toBe(200);
    const { report } = await untilThumbs(3000);
    const pin = report.states.find((s) => s.kind === "modal")!;
    expect(pin.thumbnail).toMatch(/^\/api\/frames\/invoices\/states\/pin-[^/]+\/thumb\.png\?v=/);
    const shot = shots.find((r) => r.recipe);
    expect(shot?.recipe?.steps).toHaveLength(1);
    expect(new URL(shot!.url).searchParams.get("__inspa_state")).toBe("default");
  });

  it("a report never waits for a render that is running", async () => {
    slowMs = 800;
    await states();
    const t0 = Date.now();
    const second = await states();
    expect(Date.now() - t0).toBeLessThan(200);
    expect(second.states.every((s) => s.thumbnail === undefined)).toBe(true);
    await untilThumbs(3000);
  });

  it("at most 8 renders at a time; an unknown state is a 404", async () => {
    for (const name of ["error", "server-error", "loading", "overdue"])
      writeFileSync(path.join(root, "inspa", "fixtures", `${name}.json`), serializeFixturesFile(name, [fixture([{ id: 2 }])]));
    await untilThumbs(3000);
    // Six files and Request error; the file named `loading` is the editor's Loading row, so it is pictured held.
    expect(shots.length).toBe(7);
    expect(shots.filter((r) => new URL(r.url).searchParams.get("__inspa_requests") === "loading")).toHaveLength(1);
    expect(maxRunning).toBeLessThanOrEqual(8);
    const res = await fetch(new URL("/api/frames/invoices/states/nope/thumb.png", server.url).href);
    expect(res.status).toBe(404);
  });

  it("reads the project's files once for all the states of a page", async () => {
    let reads = 0;
    const shot = { fingerprint: async () => `v${++reads}`, dataStates: () => null, onDataStates: () => () => {}, peekThumb: async () => png(1, 1) };
    const own = createStateThumbs({ shots: () => shot as unknown as InspaServer["shots"], events: bus });
    const page = { id: "a", route: "/a" };
    await Promise.all(["live", "loading", "request-error", "empty"].map((s) => own.url(page, s)));
    expect(reads).toBe(1);
    own.close();
  });
});
