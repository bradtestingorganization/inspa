import { describe, expect, it } from "vitest";
import { createHostMeasure } from "./hostMeasure.js";

const tokens = [
  { name: "--space-2", value: "8px" },
  { name: "--space-3", value: "0.75rem" },
  { name: "--color-ink", value: "#111" },
];
const api = { getTokens: async () => ({ files: ["tokens.css"], tokens }) };

const pill = { left: 8, top: 10, width: 60, height: 20 };

describe("createHostMeasure", () => {
  it("measures a gap between two elements and names the spacing token it equals", async () => {
    const m = createHostMeasure(api as never);
    await m.load();
    const lines = m.measure(pill, { left: 80, top: 10, width: 60, height: 20 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ side: "right", px: 12, token: "--space-3", offScale: false, x1: 68, x2: 80, y1: 20, y2: 20 });
  });

  it("measures insets to the parent's edges, one per side that doesn't line up", async () => {
    const m = createHostMeasure(api as never);
    await m.load();
    const lines = m.measure(pill, { left: 0, top: 0, width: 300, height: 40 });
    expect(lines.map((l) => [l.side, l.px, l.token])).toEqual([
      ["top", 10, undefined],
      ["right", 232, undefined],
      ["bottom", 10, undefined],
      ["left", 8, "--space-2"],
    ]);
  });

  it("flags an off-scale value, with the nearest token", async () => {
    const m = createHostMeasure(api as never);
    await m.load();
    const [l] = m.measure(pill, { left: 81, top: 10, width: 60, height: 20 });
    expect(l).toMatchObject({ px: 13, offScale: true, nearest: "--space-3" });
    expect(l!.token).toBeUndefined();
  });

  it("measures in px with no tokens, and when the server has none", async () => {
    const none = createHostMeasure({});
    await none.load();
    expect(none.measure(pill, { left: 80, top: 10, width: 60, height: 20 })[0]?.token).toBeUndefined();
    const failing = createHostMeasure({ getTokens: () => Promise.reject(new Error("no config")) });
    await failing.load();
    expect(failing.measure(pill, { left: 80, top: 10, width: 60, height: 20 })[0]).toMatchObject({ px: 12 });
  });
});
