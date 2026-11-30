import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { markInspaWrite } from "@inspa/core";
import type { DaemonEvent, EventFrame } from "@inspa/protocol";
import { EventSocketFrameSchema } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { EventBus } from "./event-bus.js";
import { createProjectWatcher, type ProjectWatcher } from "./file-watcher.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let dirs: string[] = [];
let watchers: ProjectWatcher[] = [];
let server: InspaServer | undefined;

afterEach(async () => {
  for (const w of watchers) w.close();
  watchers = [];
  await server?.close();
  server = undefined;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function project(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-watch-")));
  dirs.push(root);
  mkdirSync(path.join(root, "src"));
  mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  writeFileSync(path.join(root, "src", "App.tsx"), "export const a = 1;\n");
  return root;
}

/** A bus that records what is published and lets the test play the daemon's other events. */
function fakeBus() {
  const published: DaemonEvent[] = [];
  const listeners = new Set<(f: EventFrame) => void>();
  let seq = 0;
  const bus = {
    publish(event: DaemonEvent) {
      published.push(event);
      const frame = { kind: "event", seq: ++seq, at: new Date().toISOString(), event } as EventFrame;
      for (const l of listeners) l(frame);
      return frame;
    },
    subscribe(l: (f: EventFrame) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as unknown as EventBus;
  return { bus, published, changes: () => published.filter((e) => e.type === "file.changed") };
}

async function until<T>(read: () => T | undefined, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const settle = () => new Promise((r) => setTimeout(r, 250));

/** A write as the daemon makes it: marked (`@inspa/core`'s atomic writers mark before they rename; write-marks.test.ts), then landed. */
function daemonWrites(file: string, text: string): void {
  markInspaWrite(file);
  writeFileSync(file, text);
}

describe("project file watcher (file.changed, #12)", () => {
  it("reports an outside edit under src as one batched event, with POSIX paths relative to the root", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    watchers.push(createProjectWatcher({ root, events: bus, debounceMs: 30 }));
    await settle();
    writeFileSync(path.join(root, "src", "App.tsx"), "export const a = 2;\n");
    writeFileSync(path.join(root, "src", "b.ts"), "export {};\n");
    const got = await until(() => (changes().length ? changes() : undefined));
    await settle();
    expect(changes()).toEqual([{ type: "file.changed", files: ["src/App.tsx", "src/b.ts"], by: "outside" }]);
    expect(got[0]).toMatchObject({ by: "outside" });
  });

  it("ignores node_modules, editor swap files and atomic-write temp files", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    watchers.push(createProjectWatcher({ root, events: bus, debounceMs: 30 }));
    await settle();
    writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "x");
    writeFileSync(path.join(root, "src", ".App.tsx.swp"), "x");
    writeFileSync(path.join(root, "src", "App.tsx~"), "x");
    writeFileSync(path.join(root, "src", "App.tsx.inspa-123-1.tmp"), "x"); // core's atomic-write temp file
    await settle();
    expect(changes()).toEqual([]);
    writeFileSync(path.join(root, "package.json"), "{}");
    await until(() => (changes().length ? true : undefined));
    expect(changes()).toEqual([{ type: "file.changed", files: ["package.json"], by: "outside" }]);
  });

  it("picks up a top-level folder made after it started", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    watchers.push(createProjectWatcher({ root, events: bus, debounceMs: 30 }));
    await settle();
    mkdirSync(path.join(root, "app"));
    await settle();
    writeFileSync(path.join(root, "app", "page.tsx"), "x");
    await until(() => (changes().some((e) => e.type === "file.changed" && e.files.includes("app/page.tsx")) ? true : undefined));
    expect(changes().flatMap((e) => (e.type === "file.changed" ? e.files : []))).not.toContain("app");
  });

  it("calls a change next to an Inspa step `inspa`, and splits a step.moved batch by the files it named", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    watchers.push(createProjectWatcher({ root, events: bus, debounceMs: 30 }));
    await settle();
    // step.moved names the files it wrote: those are Inspa's, the other file in the same batch is not.
    bus.publish({ type: "step.moved", sessionId: "s1", cur: 2, files: ["src/App.tsx"] });
    writeFileSync(path.join(root, "src", "App.tsx"), "export const a = 3;\n");
    writeFileSync(path.join(root, "src", "mine.ts"), "x");
    await until(() => (changes().length >= 2 ? true : undefined));
    expect(changes()).toEqual([
      { type: "file.changed", files: ["src/App.tsx"], by: "inspa" },
      { type: "file.changed", files: ["src/mine.ts"], by: "outside" },
    ]);
  });

  it("calls a change `outside` once the window after an Inspa step has passed", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    let clock = 10_000;
    const w = createProjectWatcher({ root, events: bus, debounceMs: 30, attributeMs: 1000, now: () => clock });
    watchers.push(w);
    await settle();
    bus.publish({ type: "step.moved", sessionId: "s1", cur: 1, files: ["src/App.tsx"] });
    clock += 5000;
    writeFileSync(path.join(root, "src", "App.tsx"), "export const a = 4;\n");
    await until(() => (changes().length ? true : undefined));
    expect(changes()).toEqual([{ type: "file.changed", files: ["src/App.tsx"], by: "outside" }]);
  });

  it("calls a file Inspa wrote `inspa` with no History event, and splits it from an outside save in the same batch", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    watchers.push(createProjectWatcher({ root, events: bus, debounceMs: 60 }));
    await settle();
    // The daemon's own write marks its file (no step.added or run.* on the bus); a plain write beside it does not.
    daemonWrites(path.join(root, "src", "App.tsx"), "export const a = 6;\n");
    writeFileSync(path.join(root, "src", "theirs.ts"), "x");
    await until(() => (changes().length >= 2 ? true : undefined));
    expect(changes()).toEqual([
      { type: "file.changed", files: ["src/App.tsx"], by: "inspa" },
      { type: "file.changed", files: ["src/theirs.ts"], by: "outside" },
    ]);
  });

  it("calls the same file `outside` when someone else saves it after Inspa's mark has aged out", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    const file = path.join(root, "src", "App.tsx");
    let markedAt: number | undefined;
    const w = createProjectWatcher({ root, events: bus, debounceMs: 30, attributeMs: 1000, wroteAt: (abs) => (abs === file ? markedAt : undefined) });
    watchers.push(w);
    await settle();
    markedAt = Date.now() - 5000;
    writeFileSync(file, "export const a = 7;\n");
    await until(() => (changes().length ? true : undefined));
    expect(changes()).toEqual([{ type: "file.changed", files: ["src/App.tsx"], by: "outside" }]);
    await settle();
    markedAt = Date.now();
    daemonWrites(file, "export const a = 8;\n");
    await until(() => (changes().length >= 2 ? true : undefined));
    expect(changes()[1]).toEqual({ type: "file.changed", files: ["src/App.tsx"], by: "inspa" });
  });

  it("sends nothing after close", async () => {
    const root = project();
    const { bus, changes } = fakeBus();
    const w = createProjectWatcher({ root, events: bus, debounceMs: 30 });
    expect(w.watching()).toBe(true);
    w.close();
    expect(w.watching()).toBe(false);
    writeFileSync(path.join(root, "src", "App.tsx"), "x");
    await settle();
    expect(changes()).toEqual([]);
  });
});

describe("the daemon's event socket carries file.changed", () => {
  it("sends an outside edit under the project root to a connected editor", async () => {
    const root = project();
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root, fileWatch: { debounceMs: 30 } });
    const s = server;
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/events`, { headers: { origin: `http://127.0.0.1:${s.port}` } });
    const events: DaemonEvent[] = [];
    ws.on("message", (data) => {
      const frame = EventSocketFrameSchema.parse(JSON.parse(String(data)));
      if (frame.kind === "event") events.push(frame.event);
    });
    await new Promise((ok) => ws.on("open", ok));
    await settle();
    writeFileSync(path.join(root, "src", "App.tsx"), "export const a = 5;\n");
    const got = await until(() => events.find((e) => e.type === "file.changed"));
    expect(got).toEqual({ type: "file.changed", files: ["src/App.tsx"], by: "outside" });
    ws.close();
  });

  it("sends a file the daemon wrote as `inspa`", async () => {
    const root = project();
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root, fileWatch: { debounceMs: 30 } });
    const s = server;
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/events`, { headers: { origin: `http://127.0.0.1:${s.port}` } });
    const events: DaemonEvent[] = [];
    ws.on("message", (data) => {
      const frame = EventSocketFrameSchema.parse(JSON.parse(String(data)));
      if (frame.kind === "event") events.push(frame.event);
    });
    await new Promise((ok) => ws.on("open", ok));
    await settle();
    daemonWrites(path.join(root, "src", "App.tsx"), "export const a = 9;\n");
    const got = await until(() => events.find((e) => e.type === "file.changed"));
    expect(got).toEqual({ type: "file.changed", files: ["src/App.tsx"], by: "inspa" });
    ws.close();
  });
});
