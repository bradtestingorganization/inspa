import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Fixture, serializeFixturesFile } from "@inspa/core";
import { type DaemonEvent, DaemonEventSchema, FrameStatesSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CanvasShotRequest, StateReplayError } from "./canvas-shot-api.js";
import { createEventBus } from "./event-bus.js";
import { createFrameStatesApi, type FrameStatesApi } from "./frame-states-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let root: string;
let server: InspaServer;
let api: FrameStatesApi;
let events: DaemonEvent[];
let shots: CanvasShotRequest[];
let replayFails = false;

const fixture = (status: number, body: unknown): Fixture => ({
  method: "GET",
  urlPattern: "/api/invoices",
  status,
  headers: { "content-type": "application/json" },
  body,
  recordedAt: "2026-11-30T00:00:00.000Z",
  from: "http://localhost:5173",
});

const recipe = {
  route: "/invoices",
  state: "default",
  steps: [
    { action: "click", target: { selector: "[data-testid=new-invoice]", src: "src/App.tsx:12:4" } },
    { action: "key", key: "Tab", target: null },
  ],
};

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-frame-states-api-"));
  mkdirSync(path.join(root, ".inspa"));
  mkdirSync(path.join(root, "inspa", "fixtures"), { recursive: true });
  writeFileSync(path.join(root, "inspa", "fixtures", "default.json"), serializeFixturesFile("default", [fixture(200, [{ id: 1 }])]));
  writeFileSync(path.join(root, "inspa", "fixtures", "no-invoices.json"), serializeFixturesFile("no-invoices", [fixture(200, [])]));
  writeFileSync(
    path.join(root, ".inspa", "workspace.json"),
    JSON.stringify({ schemaVersion: 2, screens: [{ id: "invoices", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] }),
  );
  const bus = createEventBus();
  events = [];
  bus.subscribe((f) => events.push(f.event));
  api = createFrameStatesApi({ root, events: bus });
  shots = [];
  replayFails = false;
  const canvasShooter = async (r: CanvasShotRequest) => {
    shots.push(r);
    if (r.recipe && replayFails) throw new StateReplayError("unreachable", 1);
    return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  };
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:5173/",
    port: 0,
    projectRoot: root,
    events: bus,
    canvasShooter,
    shotReplay: (id, outcome) => void api.replayed(id, outcome),
    api: (req, res) => api(req, res),
  });
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const get = (q: string) => fetch(new URL(`/api/frames/states?${q}`, server.url).href);
const post = (p: string, body: unknown) =>
  fetch(new URL(`/api/frames/states/${p}`, server.url).href, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inspa-token": server.token },
    body: JSON.stringify(body),
  });

describe("frame states over the local API (FR-3, FR-10, #440)", () => {
  it("two fixtures files and one pin answer 3 states; the pin sends one frames.states.changed and is kept", async () => {
    const before = FrameStatesSchema.parse(await (await get("frameId=invoices")).json());
    // The held request states (#307, #1873) follow the fixtures files.
    expect(before.states.map((s) => s.id)).toEqual(["default", "no-invoices", "loading", "request-error"]);

    const pinned = await post("pin", { frameId: "invoices", name: "New invoice", recipe });
    expect(pinned.status).toBe(200);
    const report = FrameStatesSchema.parse(await pinned.json());
    expect(report.states).toHaveLength(5);
    const pin = report.states[4]!;
    expect(pin).toMatchObject({ name: "New invoice", kind: "modal", source: { from: "pinned", base: "default", recipe } });
    expect(pin.reachable).toBeUndefined();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "frames.states.changed", frameId: "invoices" });
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);

    const saved = JSON.parse(readFileSync(path.join(root, ".inspa", "workspace.json"), "utf8"));
    expect(saved.screens[0].pinned).toEqual([{ id: pin.id, name: "New invoice", kind: "modal", route: "/invoices", recipe }]);
    expect((await api.pin(pin.id))?.pin.recipe).toEqual(recipe);

    const again = FrameStatesSchema.parse(await (await get("frameId=invoices")).json());
    expect(again.states).toHaveLength(5);

    // Show it, then unpin it: the frame goes back to the state it opened over.
    const shown = FrameStatesSchema.parse(await (await post("show", { frameId: "invoices", stateId: pin.id })).json());
    expect(shown.current).toBe(pin.id);
    expect(events).toHaveLength(1);
    const unpinned = FrameStatesSchema.parse(await (await post("unpin", { frameId: "invoices", stateId: pin.id })).json());
    expect(unpinned.states).toHaveLength(4);
    expect(unpinned.current).toBe("default");
    expect(events).toHaveLength(2);
  });

  it("a pin over a fixtures file that is gone stays, as unreachable (missing-base)", async () => {
    await post("pin", { frameId: "invoices", name: "Empty modal", recipe: { ...recipe, state: "no-invoices" } });
    rmSync(path.join(root, "inspa", "fixtures", "no-invoices.json"));
    const report = FrameStatesSchema.parse(await (await get("frameId=invoices")).json());
    expect(report.states.at(-1)).toMatchObject({ name: "Empty modal", reachable: false, reason: "missing-base" });
  });

  it("refuses unknown frames and states, bad requests, and a ninth pin", async () => {
    expect((await get("frameId=nope")).status).toBe(404);
    expect((await get("")).status).toBe(400);
    expect((await post("show", { frameId: "invoices", stateId: "nope" })).status).toBe(404);
    expect((await post("unpin", { frameId: "invoices", stateId: "default" })).status).toBe(404);
    expect((await post("pin", { frameId: "invoices", name: "No steps", recipe: { ...recipe, steps: [] } })).status).toBe(400);
    for (let i = 0; i < 8; i++) expect((await post("pin", { frameId: "invoices", name: `Pin ${i}`, recipe })).status).toBe(200);
    const ninth = await post("pin", { frameId: "invoices", name: "Pin 9", recipe });
    expect(ninth.status).toBe(409);
    expect(await ninth.json()).toMatchObject({ ok: false, reason: "full" });
  });

  it("a state's thumbnail: state=<pinId> shoots the pin's route over its base and hands the shooter its recipe", async () => {
    const pin = FrameStatesSchema.parse(await (await post("pin", { frameId: "invoices", name: "New invoice", recipe })).json()).states.at(-1)!;
    const shot = (q: string) => fetch(new URL(`/api/canvas/shot?route=/invoices&w=1280&h=800&${q}`, server.url).href);
    const res = await shot(`state=${pin.id}`);
    expect(res.status).toBe(200);
    expect(shots).toHaveLength(1);
    expect(shots[0]!.recipe).toEqual(recipe);
    expect(new URL(shots[0]!.url).searchParams.get("__inspa_state")).toBe("default");

    // A fixture state goes on the URL, with no recipe.
    expect((await shot("state=no-invoices")).status).toBe(200);
    expect(shots[1]!.recipe).toBeUndefined();
    expect(new URL(shots[1]!.url).searchParams.get("__inspa_state")).toBe("no-invoices");

    // A replay that fails answers 409 with the reason and the step.
    replayFails = true;
    await post("pin", { frameId: "invoices", name: "Gone", recipe: { ...recipe, route: "/invoices/new" } });
    const gone = FrameStatesSchema.parse(await (await get("frameId=invoices")).json()).states.at(-1)!;
    const failed = await shot(`state=${gone.id}`);
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ reason: "unreachable", step: 1 });

    // ...and the frame's report now says "Couldn't reach this state" for that pin, with the step, and says so on the socket.
    await expect
      .poll(async () => FrameStatesSchema.parse(await (await get("frameId=invoices")).json()).states.at(-1))
      .toMatchObject({
        id: gone.id,
        reachable: false,
        reason: "unreachable",
        step: 1,
      });
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "frames.states.changed", frameId: "invoices" });
    expect(DaemonEventSchema.safeParse(last).success).toBe(true);
    // A replay that works again clears it.
    await api.replayed(gone.id, { ok: true });
    const cleared = FrameStatesSchema.parse(await (await get("frameId=invoices")).json()).states.at(-1)!;
    expect(cleared.reachable).toBeUndefined();

    expect((await shot("state=Not%20an%20id")).status).toBe(400);
  });
});
