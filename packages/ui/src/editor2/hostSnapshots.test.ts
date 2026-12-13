// #1874: the frames' shots load through a small pool, so 24 screens never hold every connection to the daemon.
import { createDocStore, type Frame } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOOT_MS, createDaemonSnapshots, MAX_SHOTS, RELOAD_TILE_DELAY_MS, type ShotLoader } from "./hostSnapshots.js";

const frame = (i: number): Frame => ({ id: `f${i}`, name: `S${i}`, route: `/s${i}`, x: 0, y: 0, w: 640, h: 400, src: `http://localhost:5173/s${i}` });

function fakeLoader() {
  const open = new Map<string, (ok: boolean) => void>();
  const cancelled: string[] = [];
  const asked: string[] = [];
  const load: ShotLoader = (url, done) => {
    asked.push(url);
    open.set(url, done);
    return () => {
      open.delete(url);
      cancelled.push(url);
    };
  };
  const finish = (url: string, ok = true) => {
    const d = open.get(url);
    open.delete(url);
    d?.(ok);
  };
  return { load, open, cancelled, asked, finish };
}

const flush = () => new Promise<void>((r) => queueMicrotask(r));

afterEach(() => vi.useRealTimers());

describe("createDaemonSnapshots shot pool (#1874)", () => {
  it("keeps at most MAX_SHOTS shots in flight for 24 screens and hands a tile out only once it loaded", async () => {
    const doc = createDocStore({ frames: Array.from({ length: 24 }, (_, i) => frame(i)), loaded: true });
    const l = fakeLoader();
    const src = createDaemonSnapshots(doc, undefined, "", l.load);
    const seen: string[] = [];
    src.subscribe((id) => seen.push(id));
    for (let i = 0; i < 24; i++) expect(src.get(`f${i}`)).toBeNull();
    await flush();
    expect(l.open.size).toBe(MAX_SHOTS);
    const first = [...l.open.keys()][0]!;
    expect(first).toContain("/api/canvas/shot?route=%2Fs0");
    l.finish(first);
    expect(seen).toEqual(["f0"]);
    expect(src.get("f0")).toBe(first);
    await flush();
    // The freed slot went to the next screen, never above the cap.
    expect(l.open.size).toBe(MAX_SHOTS);
    expect(l.asked).toHaveLength(MAX_SHOTS + 1);
    src.dispose();
  });

  it("cancels a superseded shot after a hot reload and keeps the last tile until the new one loads", async () => {
    vi.useFakeTimers();
    const doc = createDocStore({ frames: [frame(0)], loaded: true });
    const l = fakeLoader();
    const src = createDaemonSnapshots(doc, undefined, "", l.load);
    src.get("f0");
    await vi.advanceTimersByTimeAsync(0);
    const kept = [...l.open.keys()][0]!;
    expect(kept).toContain("cache=only");
    l.finish(kept);
    expect(src.get("f0")).toBe(kept);
    await vi.advanceTimersByTimeAsync(BOOT_MS);
    // Booted: a fresh shot is asked for; the kept one still shows meanwhile.
    expect(src.get("f0")).toBe(kept);
    await vi.advanceTimersByTimeAsync(0);
    const fresh = [...l.open.keys()][0]!;
    expect(fresh).not.toContain("cache=only");
    expect(fresh).toContain("v=s-0");
    // A hot reload bumps v before that shot answers: the old request is cancelled, not left holding a connection.
    globalThis.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready" } }));
    await vi.advanceTimersByTimeAsync(RELOAD_TILE_DELAY_MS);
    src.get("f0");
    await vi.advanceTimersByTimeAsync(0);
    expect(l.cancelled).toContain(fresh);
    expect([...l.open.keys()]).toHaveLength(1);
    expect([...l.open.keys()][0]).toContain("v=s-1");
    src.dispose();
    expect(l.open.size).toBe(0);
  });

  it("does not ask again for a shot that failed", async () => {
    const doc = createDocStore({ frames: [frame(0)], loaded: true });
    const l = fakeLoader();
    const src = createDaemonSnapshots(doc, undefined, "", l.load);
    src.get("f0");
    await flush();
    l.finish(l.asked[0]!, false);
    expect(src.get("f0")).toBeNull();
    await flush();
    expect(l.asked).toHaveLength(1);
    src.dispose();
  });
});
