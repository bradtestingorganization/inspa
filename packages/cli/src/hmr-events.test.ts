import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EventFrame } from "@inspa/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEventBus } from "./event-bus.js";
import { createHmrEvents, HMR_WRITE_WINDOW_MS, hmrUpdateOf } from "./hmr-events.js";
import type { AppSignal, HmrKind } from "./proxy/app-signals.js";

let root = "";

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-hmr-events-"));
  mkdirSync(path.join(root, "src", "billing"), { recursive: true });
  writeFileSync(path.join(root, "src", "App.tsx"), "export default 1;\n");
  writeFileSync(path.join(root, "src", "billing", "InvoiceTable.tsx"), "export default 1;\n");
  writeFileSync(path.join(root, "src", "index.css"), "body{}\n");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const hmr = (via: HmrKind, message: unknown): AppSignal => ({ kind: "hmr", via, message });

/** A real bus (so the schema checks every event) and the module on it, with a hand-moved clock. */
function setup(wroteAt: (abs: string) => number | undefined = () => undefined) {
  const bus = createEventBus({ boot: "test" });
  const frames: EventFrame[] = [];
  bus.subscribe((f) => frames.push(f));
  const errors: unknown[] = [];
  let t = 1_000_000;
  const hmrEvents = createHmrEvents({ events: bus, root, now: () => t, wroteAt, onError: (e) => errors.push(e) });
  return {
    signal: hmrEvents.signal,
    events: () => frames.map((f) => f.event),
    errors,
    tick: (ms: number) => (t += ms),
  };
}

describe("hmrUpdateOf", () => {
  it("reads a Vite update's project files from its updates' paths", () => {
    const message = {
      type: "update",
      updates: [
        { type: "js-update", path: "/src/billing/InvoiceTable.tsx", acceptedPath: "/src/billing/InvoiceTable.tsx", timestamp: 1 },
        { type: "css-update", path: "/src/index.css?direct", acceptedPath: "/src/index.css", timestamp: 1 },
        { type: "js-update", path: "/@id/__x00__virtual", acceptedPath: "/node_modules/.vite/deps/react.js", timestamp: 1 },
      ],
    };
    expect(hmrUpdateOf("vite", message, root)).toEqual({ files: ["src/billing/InvoiceTable.tsx", "src/index.css"] });
  });

  it("reads Vite's full reload, but not its fallback one or its other messages", () => {
    expect(hmrUpdateOf("vite", { type: "full-reload", path: "/src/App.tsx" }, root)).toEqual({ files: ["src/App.tsx"] });
    expect(hmrUpdateOf("vite", { type: "full-reload", path: "*" }, root)).toEqual({ files: [] });
    expect(hmrUpdateOf("vite", { type: "full-reload" }, root)).toEqual({ files: [] });
    expect(hmrUpdateOf("vite", { type: "full-reload", ifFallback: true }, root)).toBeNull();
    expect(hmrUpdateOf("vite", { type: "connected" }, root)).toBeNull();
    expect(hmrUpdateOf("vite", { type: "error", err: { message: "x" } }, root)).toBeNull();
    expect(hmrUpdateOf("vite", { type: "custom", event: "x" }, root)).toBeNull();
    expect(hmrUpdateOf("vite", { type: "prune", paths: [] }, root)).toBeNull();
    expect(hmrUpdateOf("vite", "update", root)).toBeNull();
  });

  it("reads Next's clean build and server component changes, not a broken build, its greeting or building", () => {
    expect(hmrUpdateOf("next", { action: "built", hash: "a", errors: [], warnings: [] }, root)).toEqual({ files: [] });
    expect(hmrUpdateOf("next", { action: "serverComponentChanges" }, root)).toEqual({ files: [] });
    expect(hmrUpdateOf("next", { action: "built", hash: "a", errors: ["boom"] }, root)).toBeNull();
    expect(hmrUpdateOf("next", { action: "sync", hash: "a", errors: [] }, root)).toBeNull();
    expect(hmrUpdateOf("next", { action: "building" }, root)).toBeNull();
  });

  it("reads webpack-dev-server's ok and warnings, not still-ok or errors", () => {
    expect(hmrUpdateOf("webpack", { type: "ok" }, root)).toEqual({ files: [] });
    expect(hmrUpdateOf("webpack", { type: "warnings", data: [] }, root)).toEqual({ files: [] });
    expect(hmrUpdateOf("webpack", { type: "still-ok" }, root)).toBeNull();
    expect(hmrUpdateOf("webpack", { type: "errors", data: ["x"] }, root)).toBeNull();
    expect(hmrUpdateOf("webpack", { type: "hash", data: "abc" }, root)).toBeNull();
  });
});

describe("createHmrEvents", () => {
  it("publishes one hmr.applied with the files of a Vite update, which the bus's schema takes", () => {
    const s = setup();
    s.signal(hmr("vite", { type: "connected" }));
    s.signal(hmr("vite", { type: "update", updates: [{ type: "js-update", path: "/src/App.tsx", acceptedPath: "/src/App.tsx", timestamp: 5 }] }));
    expect(s.events()).toEqual([{ type: "hmr.applied", files: ["src/App.tsx"] }]);
    expect(s.errors).toEqual([]);
  });

  it("says how long from Inspa's newest write of the update's files (ms), and nothing for files it didn't write lately", () => {
    const marks = new Map([
      [path.join(root, "src", "App.tsx"), 1_000_000 - 400],
      [path.join(root, "src", "index.css"), 1_000_000 - 120],
      [path.join(root, "src", "billing", "InvoiceTable.tsx"), 1_000_000 - HMR_WRITE_WINDOW_MS - 1],
    ]);
    const s = setup((abs) => marks.get(abs));
    const js = (file: string) => ({ type: "js-update", path: `/${file}`, acceptedPath: `/${file}`, timestamp: 1 });
    s.signal(hmr("vite", { type: "update", updates: [js("src/App.tsx"), js("src/index.css")] }));
    // Written too long ago to be this update's write.
    s.signal(hmr("vite", { type: "update", updates: [{ ...js("src/billing/InvoiceTable.tsx"), timestamp: 2 }] }));
    // An update that names no files has no ms, whatever Inspa wrote lately.
    s.signal(hmr("next", { action: "built", hash: "h9", errors: [] }));
    expect(s.events()).toEqual([
      { type: "hmr.applied", files: ["src/App.tsx", "src/index.css"], ms: 120 },
      { type: "hmr.applied", files: ["src/billing/InvoiceTable.tsx"] },
      { type: "hmr.applied" },
    ]);
    expect(s.errors).toEqual([]);
  });

  it("leaves files out when the update names none of the project's", () => {
    const s = setup();
    s.signal(hmr("vite", { type: "full-reload", path: "*" }));
    s.signal(hmr("next", { action: "built", hash: "h1", errors: [] }));
    expect(s.events()).toEqual([{ type: "hmr.applied" }, { type: "hmr.applied" }]);
    expect(s.errors).toEqual([]);
  });

  it("says an update once however many frames' sockets hear it, and a later one again", () => {
    const s = setup();
    const update = (timestamp: number) => ({
      type: "update",
      updates: [{ type: "js-update", path: "/src/App.tsx", acceptedPath: "/src/App.tsx", timestamp }],
    });
    s.signal(hmr("vite", update(1)));
    s.signal(hmr("vite", update(1)));
    s.signal(hmr("vite", update(1)));
    expect(s.events()).toHaveLength(1);
    // Another save: a new timestamp, even within the window.
    s.tick(100);
    s.signal(hmr("vite", update(2)));
    s.signal(hmr("vite", update(2)));
    expect(s.events()).toHaveLength(2);
    // A frame's socket held back past the window: the same update (its timestamp says so) is still one...
    s.tick(5_000);
    s.signal(hmr("vite", update(2)));
    expect(s.events()).toHaveLength(2);
    // ...and a later save's update (a new timestamp) is another.
    s.signal(hmr("vite", update(3)));
    expect(s.events()).toHaveLength(3);
    // The same message long after is a new update (a full reload carries no timestamp).
    s.signal(hmr("vite", { type: "full-reload", path: "*" }));
    s.tick(5_000);
    s.signal(hmr("vite", { type: "full-reload", path: "*" }));
    expect(s.events()).toHaveLength(5);
  });

  it("dedupes Next builds by their message (the hash), per dev server kind", () => {
    const s = setup();
    s.signal(hmr("next", { action: "built", hash: "h1", errors: [] }));
    s.signal(hmr("next", { action: "built", hash: "h1", errors: [] }));
    s.signal(hmr("next", { action: "built", hash: "h2", errors: [] }));
    expect(s.events()).toHaveLength(2);
  });

  it("takes webpack-dev-server's ok only after an invalid, once for all sockets", () => {
    const s = setup();
    // Two sockets greet: hot, liveReload, hash, ok. No rebuild happened.
    for (let i = 0; i < 2; i++) for (const type of ["hot", "liveReload", "hash", "ok"]) s.signal(hmr("webpack", { type }));
    expect(s.events()).toEqual([]);
    // A rebuild: both sockets hear invalid, hash, ok.
    for (let i = 0; i < 2; i++) s.signal(hmr("webpack", { type: "invalid" }));
    for (let i = 0; i < 2; i++) {
      s.signal(hmr("webpack", { type: "hash", data: "b" }));
      s.signal(hmr("webpack", { type: "ok" }));
    }
    expect(s.events()).toEqual([{ type: "hmr.applied" }]);
    // A rebuild that changed nothing is still-ok: no update.
    s.signal(hmr("webpack", { type: "invalid" }));
    s.signal(hmr("webpack", { type: "still-ok" }));
    expect(s.events()).toHaveLength(1);
    // A broken rebuild is no update; the fix after it is.
    s.signal(hmr("webpack", { type: "invalid" }));
    s.signal(hmr("webpack", { type: "errors", data: ["x"] }));
    expect(s.events()).toHaveLength(1);
    s.signal(hmr("webpack", { type: "invalid" }));
    s.signal(hmr("webpack", { type: "warnings", data: [] }));
    expect(s.events()).toHaveLength(2);
  });

  it("ignores every other signal and never throws", () => {
    const s = setup();
    s.signal({ kind: "reachable" });
    s.signal({ kind: "page", route: "/", status: 200 });
    s.signal({ kind: "relay-lost", via: "vite" });
    s.signal(hmr("vite", null));
    s.signal(hmr("vite", { type: "update", updates: "nope" }));
    const cyclic: Record<string, unknown> = { type: "update", updates: [] };
    cyclic.self = cyclic;
    expect(() => s.signal(hmr("vite", cyclic))).not.toThrow();
    expect(s.events()).toEqual([{ type: "hmr.applied" }]);
    expect(s.errors).toHaveLength(1);
  });

  it("caps files at the schema's limit", () => {
    const s = setup();
    const many = Array.from({ length: 1200 }, (_, i) => ({ type: "js-update", path: `/src/x${i}.tsx`, acceptedPath: `/src/x${i}.tsx`, timestamp: 1 }));
    for (let i = 0; i < 1200; i++) writeFileSync(path.join(root, "src", `x${i}.tsx`), "");
    s.signal(hmr("vite", { type: "update", updates: many }));
    const [event] = s.events();
    expect(event?.type).toBe("hmr.applied");
    expect(event && "files" in event ? event.files?.length : 0).toBe(1000);
    expect(s.errors).toEqual([]);
  });
});
