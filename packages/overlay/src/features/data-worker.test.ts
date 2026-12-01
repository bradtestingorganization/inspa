import { DATA_GAP_EVENT, DATA_GAPS_MAX, DataGapsMessageSchema } from "@inspa/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OverlayContext } from "../context.js";
import { GAP_EVENT, GAPS_MAX, installDataWorker } from "./data-worker.js";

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
  const gap = (key: string, extra = {}) => handlers.forEach((h) => h({ data: { type: GAP_EVENT, gap: { key, method: "GET", path: "/api/x", list: true, ...extra } } }));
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
