import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Fixture, serializeFixturesFile } from "@inspa/core";
import { type DaemonEvent, DaemonEventSchema, FrameStatesSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "./event-bus.js";
import { createFrameStatesApi, type FrameStatesApi } from "./frame-states-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let root: string;
let server: InspaServer;
let api: FrameStatesApi;
let events: DaemonEvent[];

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
  process.env.INSPA_AGENT = "fake";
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
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root, events: bus, api: (req, res) => api(req, res) });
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
    expect(before.states.map((s) => s.id)).toEqual(["default", "no-invoices"]);

    const pinned = await post("pin", { frameId: "invoices", name: "New invoice", recipe });
    expect(pinned.status).toBe(200);
    const report = FrameStatesSchema.parse(await pinned.json());
    expect(report.states).toHaveLength(3);
    const pin = report.states[2]!;
    expect(pin).toMatchObject({ name: "New invoice", kind: "modal", source: { from: "pinned", base: "default", recipe } });
    expect(pin.reachable).toBeUndefined();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "frames.states.changed", frameId: "invoices" });
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);

    const saved = JSON.parse(readFileSync(path.join(root, ".inspa", "workspace.json"), "utf8"));
    expect(saved.screens[0].pinned).toEqual([{ id: pin.id, name: "New invoice", kind: "modal", route: "/invoices", recipe }]);
    expect((await api.pin(pin.id))?.pin.recipe).toEqual(recipe);

    const again = FrameStatesSchema.parse(await (await get("frameId=invoices")).json());
    expect(again.states).toHaveLength(3);

    // Show it, then unpin it: the frame goes back to the state it opened over.
    const shown = FrameStatesSchema.parse(await (await post("show", { frameId: "invoices", stateId: pin.id })).json());
    expect(shown.current).toBe(pin.id);
    expect(events).toHaveLength(1);
    const unpinned = FrameStatesSchema.parse(await (await post("unpin", { frameId: "invoices", stateId: pin.id })).json());
    expect(unpinned.states).toHaveLength(2);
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
});
