import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type DaemonEvent, DaemonEventSchema, FramesStatusSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "./event-bus.js";
import { createFrameStatus, type FrameStatusTracker } from "./frame-status.js";
import { createFrameStatusApi } from "./frame-status-api.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { BAD_JSON_MESSAGE } from "./http.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let root: string;
let tracker: FrameStatusTracker;
let server: InspaServer;
let events: DaemonEvent[];

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-frame-status-api-"));
  mkdirSync(path.join(root, ".inspa"));
  mkdirSync(path.join(root, "src", "billing"), { recursive: true });
  writeFileSync(path.join(root, "src", "billing", "InvoiceTable.tsx"), "export {};\n");
  writeFileSync(
    path.join(root, ".inspa", "workspace.json"),
    JSON.stringify({
      schemaVersion: 2,
      screens: [
        { id: "settings", route: "/settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "invoices", route: "/invoices", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
      ],
    }),
  );
  const bus = createEventBus();
  events = [];
  bus.subscribe((f) => events.push(f.event));
  tracker = createFrameStatus({ events: bus, root });
  const api = createFrameStatusApi(tracker);
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root, events: bus, api: (req, res) => api(req, res) });
});

afterEach(async () => {
  tracker.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const url = () => new URL("/api/frames/status", server.url).href;
const report = (body: unknown, headers: Record<string, string> = { "x-inspa-token": server.token }) =>
  fetch(url(), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const CRASH = {
  kind: "crashed",
  message: "TypeError: items is undefined",
  source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 13 },
  stack: "TypeError: items is undefined\n    at onClick (http://localhost:5173/src/billing/InvoiceTable.tsx?t=1:42:13)",
} as const;

describe("POST /api/frames/status (FR-8, #442)", () => {
  it("relays the overlay's crash as one frames.status.changed crashed, and GET answers it", async () => {
    const res = await report({ frameId: "invoices", status: CRASH });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, frameId: "invoices", status: CRASH });
    // The same crash again (another frame of the editor relaying it twice) changes nothing.
    expect((await report({ frameId: "invoices", status: CRASH })).status).toBe(200);
    expect(events).toEqual([{ type: "frames.status.changed", frameId: "invoices", status: CRASH }]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);

    const got = await fetch(url(), { headers: { "x-inspa-token": server.token } });
    expect(got.status).toBe(200);
    const body = FramesStatusSchema.parse(await got.json());
    expect(body).toEqual({ frames: [{ frameId: "invoices", status: CRASH }], build: { ok: true } });
  });

  it("sets a state frame's status (a spread state of a screen) and doesn't 404 (#951)", async () => {
    const res = await report({ frameId: "invoices~state-empty", status: CRASH });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, frameId: "invoices~state-empty", status: CRASH });
    expect(events).toEqual([{ type: "frames.status.changed", frameId: "invoices~state-empty", status: CRASH }]);
    const got = FramesStatusSchema.parse(await (await fetch(url(), { headers: { "x-inspa-token": server.token } })).json());
    expect(got.frames).toEqual([{ frameId: "invoices~state-empty", status: CRASH }]);
    expect((await report({ frameId: "nope~state-empty", status: CRASH })).status).toBe(404);
  });

  it("a client-side move to /login is a sign-in for that frame; a full URL is no route (#951)", async () => {
    const res = await report({ frameId: "invoices", status: { kind: "navigated", from: "/invoices", to: "/login" } });
    expect(res.status).toBe(200);
    const signIn = { kind: "sign-in", from: "/invoices", to: "/login" };
    expect(await res.json()).toEqual({ ok: true, frameId: "invoices", status: signIn });
    expect(events).toEqual([{ type: "frames.status.changed", frameId: "invoices", status: signIn }]);
    const offsite = await report({ frameId: "invoices", status: { kind: "navigated", from: "/invoices", to: "https://id.example.com/login" } });
    expect(offsite.status).toBe(400);
  });

  it("a live report clears the crash", async () => {
    await report({ frameId: "invoices", status: CRASH });
    const res = await report({ frameId: "invoices", status: { kind: "live" } });
    expect(await res.json()).toEqual({ ok: true, frameId: "invoices", status: { kind: "live" } });
    expect(events.at(-1)).toEqual({ type: "frames.status.changed", frameId: "invoices", status: { kind: "live" } });
    expect(tracker.all()).toEqual([]);
  });

  it("refuses the daemon's own kinds, a crash without a message, an unknown frame, and a request without the token", async () => {
    for (const status of [
      { kind: "sign-in", from: "/settings", to: "/login" },
      { kind: "snapshot", reason: "app-stopped" },
      { kind: "loading" },
      { kind: "crashed" },
    ]) {
      const res = await report({ frameId: "invoices", status });
      expect(res.status, JSON.stringify(status)).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, reason: "invalid-request" });
    }
    const unknown = await report({ frameId: "nope", status: CRASH });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ ok: false, reason: "unknown-frame" });
    expect((await report({ frameId: "invoices", status: CRASH }, {})).status).toBe(403);
    const bad = await fetch(url(), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": server.token }, body: "{" });
    expect(bad.status).toBe(400);
    expect(events).toEqual([]);
  });

  it("never answers with a piece of the body (#1572)", async () => {
    const marker = ["QA", "PASTED", "771a"].join("_");
    for (const body of [`{"frameId":${marker}}`, `{"frameId":"${marker}`]) {
      const res = await fetch(url(), { method: "POST", headers: { "content-type": "application/json", "x-inspa-token": server.token }, body });
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text).error).toBe(BAD_JSON_MESSAGE);
      expect(text).not.toContain(marker.slice(0, 6));
    }
    const unknown = await report({ frameId: marker, status: CRASH });
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).not.toContain(marker);
  });
});
