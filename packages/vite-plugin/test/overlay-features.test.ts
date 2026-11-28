// The overlay's message dispatch table (src/overlay/features.ts): one handler per message type,
// assembled from the features installOverlay() is made of.
import { describe, expect, it, vi } from "vitest";
import { createDispatch, type OverlayFeature } from "../src/overlay/features.js";
import * as registry from "../src/overlay/features/index.js";
import { PROTOCOL_VERSION } from "../src/overlay/protocol.js";

const event = (origin = "http://ui.test") => ({ origin }) as MessageEvent;

describe("overlay feature dispatch", () => {
  it("routes a message to the one feature that handles its type, with the event", () => {
    const grid = vi.fn();
    const clear = vi.fn();
    const dispatch = createDispatch([{ onMessage: { "inspa:grid": grid } }, { onMessage: { "inspa:clear": clear } }, {}]);
    const e = event();
    const msg = { type: "inspa:grid", version: PROTOCOL_VERSION, on: true } as const;
    expect(dispatch(msg, e)).toBe(true);
    expect(grid).toHaveBeenCalledTimes(1);
    expect(grid).toHaveBeenCalledWith(msg, e);
    expect(clear).not.toHaveBeenCalled();
  });

  it("ignores a type no feature handles", () => {
    const grid = vi.fn();
    const dispatch = createDispatch([{ onMessage: { "inspa:grid": grid } }]);
    expect(dispatch({ type: "inspa:from-the-future" }, event())).toBe(false);
    // Not a handler, even though every object has these.
    expect(dispatch({ type: "constructor" }, event())).toBe(false);
    expect(dispatch({ type: "__proto__" }, event())).toBe(false);
    expect(grid).not.toHaveBeenCalled();
  });

  it("throws at install when two features handle the same message type", () => {
    const a: OverlayFeature = { onMessage: { "inspa:grid": () => {}, "inspa:clear": () => {} } };
    const b: OverlayFeature = { onMessage: { "inspa:mode": () => {}, "inspa:grid": () => {} } };
    expect(() => createDispatch([a, b])).toThrow(/two features handle "inspa:grid"/);
    expect(() => createDispatch([a, { onMessage: { "inspa:mode": () => {} } }])).not.toThrow();
  });

  it("skips a type a feature lists without a handler", () => {
    const grid = vi.fn();
    const dispatch = createDispatch([{ onMessage: { "inspa:grid": undefined } }, { onMessage: { "inspa:grid": grid } }]);
    expect(dispatch({ type: "inspa:grid" }, event())).toBe(true);
    expect(grid).toHaveBeenCalledTimes(1);
  });
});

describe("overlay feature registry (features/index.ts)", () => {
  it("exports only installers", () => {
    const names = Object.keys(registry);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name).toMatch(/^install[A-Z]/);
      expect(typeof (registry as Record<string, unknown>)[name], name).toBe("function");
    }
  });
});
