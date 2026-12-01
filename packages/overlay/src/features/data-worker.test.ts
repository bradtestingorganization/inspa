import { DATA_GAP_EVENT, DATA_GAPS_MAX, DATA_WRITE_EVENT, DataDirtyMessageSchema, DataGapsMessageSchema } from "@inspa/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OverlayContext } from "../context.js";
import { GAP_EVENT, GAPS_MAX, installDataWorker, RESET_EVENT, SLOW_EVENT, WRITE_EVENT } from "./data-worker.js";

function setup(parentOrigin: string | null) {
  const handlers: Array<(e: unknown) => void> = [];
  const posted: Array<{ msg: unknown; origin?: string }> = [];
  const sw = {
    register: () => new Promise<never>(() => {}),
    controller: {},
    addEventListener: (_t: string, l: (e: unknown) => void) => void handlers.push(l),
    removeEventListener: () => {},
  };
  const win = { __INSPA__: { dataWorker: "/__inspa/data/sw.js?t=x" }, navigator: { serviceWorker: sw }, parent: {} } as unknown as Window;
  const ctx = { win, post: (msg: unknown, origin?: string) => void posted.push({ msg, origin }), parentOrigin } as unknown as OverlayContext;
  const feature = installDataWorker(ctx);
  const gap = (key: string, extra = {}) =>
    handlers.forEach((h) => h({ data: { type: GAP_EVENT, gap: { key, method: "GET", path: "/api/x", list: true, ...extra } } }));
  return { gap, posted, feature, ctx };
}

afterEach(() => vi.useRealTimers());

describe("data gaps relay (DA-6)", () => {
  it("shares its message name and cap with the protocol", () => {
    expect(GAP_EVENT).toBe(DATA_GAP_EVENT);
    expect(GAPS_MAX).toBe(DATA_GAPS_MAX);
  });

  it("posts the page's whole gap list to the editor's origin, once per new call", async () => {
    vi.useFakeTimers();
    const s = setup("http://editor.test");
    s.gap("GET api.invoices");
    s.gap("GET api.invoices");
    s.gap("GET api.orders", { needsLive: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(s.posted).toHaveLength(1);
    expect(s.posted[0]?.origin).toBe("http://editor.test");
    const parsed = DataGapsMessageSchema.parse(s.posted[0]?.msg);
    expect(parsed.gaps.map((g) => g.key)).toEqual(["GET api.invoices", "GET api.orders"]);
    s.gap("GET api.more");
    await vi.advanceTimersByTimeAsync(10);
    expect((s.posted[1]?.msg as { gaps: unknown[] }).gaps).toHaveLength(3);
  });

  it("waits for the editor's hello before posting", async () => {
    vi.useFakeTimers();
    const s = setup(null);
    s.gap("GET api.invoices");
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.posted).toHaveLength(0);
    (s.ctx as { parentOrigin: string | null }).parentOrigin = "http://editor.test";
    await vi.advanceTimersByTimeAsync(300);
    expect(s.posted).toHaveLength(1);
  });
});

describe("edited data, Reset and Slow relay (DA-7)", () => {
  function wire() {
    const handlers: Array<(e: unknown) => void> = [];
    const told: unknown[] = [];
    const posted: unknown[] = [];
    const kept = new Map<string, string>();
    const sw = {
      register: () => new Promise<never>(() => {}),
      controller: { postMessage: (m: unknown) => void told.push(m) },
      addEventListener: (_t: string, l: (e: unknown) => void) => void handlers.push(l),
      removeEventListener: () => {},
    };
    const sessionStorage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    };
    const win = { __INSPA__: { dataWorker: "/x" }, navigator: { serviceWorker: sw }, parent: {}, sessionStorage } as unknown as Window;
    const make = () => installDataWorker({ win, post: (m: unknown) => void posted.push(m), parentOrigin: "http://editor.test" } as unknown as OverlayContext);
    return { handlers, told, posted, make, kept };
  }

  it("shares its message names with the protocol and the worker", () => {
    expect([WRITE_EVENT, RESET_EVENT, SLOW_EVENT]).toEqual([DATA_WRITE_EVENT, "inspa:data-reset", "inspa:data-slow"]);
  });

  it("relays a write as inspa:data-dirty, passes Reset and Slow to the worker and keeps Slow across a load", () => {
    const w = wire();
    const f = w.make();
    w.handlers.forEach((h) => h({ data: { type: WRITE_EVENT, count: 2, files: [{ key: "GET api.invoices", body: [{ id: 1 }] }] } }));
    expect(DataDirtyMessageSchema.parse(w.posted[0])).toMatchObject({ count: 2, files: [{ key: "GET api.invoices" }] });
    (f.onMessage?.["inspa:data-reset"] as (m: unknown) => void)({ type: "inspa:data-reset" });
    (f.onMessage?.["inspa:data-slow"] as (m: unknown) => void)({ type: "inspa:data-slow", on: true });
    expect(w.told).toEqual([{ type: RESET_EVENT }, { type: SLOW_EVENT, on: true }]);
    w.told.length = 0;
    w.make();
    expect(w.told).toEqual([{ type: SLOW_EVENT, on: true }]);
  });
});
