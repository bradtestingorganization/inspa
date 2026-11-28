import { describe, expect, it } from "vitest";
import type { Screen } from "./canvasModel.js";
import { canvasShotPath } from "./CanvasShot.js";
import { checkState, diffRatio, isMissingState, MISSING_THRESHOLD, type Pixels, PIXEL_TOLERANCE, stateShotUrls, verdictOf } from "./stateCheck.js";

/** A `w` × `h` picture of one grey, with `changed` pixels (from the start) of another. */
function picture(w: number, h: number, changed = 0, grey = 200, other = 20): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = i < changed ? other : grey;
    data.set([v, v, v, 255], i * 4);
  }
  return { width: w, height: h, data };
}

describe('the "missing" rule (#1375)', () => {
  it("measures the share of pixels that differ, ignoring differences under the tolerance", () => {
    expect(diffRatio(picture(10, 10), picture(10, 10))).toBe(0);
    expect(diffRatio(picture(10, 10), picture(10, 10, 25))).toBe(0.25);
    // Antialiasing noise: a few levels apart is the same pixel.
    expect(diffRatio(picture(10, 10), picture(10, 10, 100, 200, 200 - PIXEL_TOLERANCE))).toBe(0);
    expect(diffRatio(picture(10, 10), picture(10, 10, 100, 200, 200 - PIXEL_TOLERANCE - 1))).toBe(1);
    // Pictures of different sizes are different pictures.
    expect(diffRatio(picture(10, 10), picture(10, 12))).toBe(1);
    expect(diffRatio(picture(0, 0), picture(0, 0))).toBe(0);
  });

  it("a state under the threshold is missing; at or over it, it is shown", () => {
    expect(isMissingState(0)).toBe(true);
    expect(isMissingState(MISSING_THRESHOLD / 2)).toBe(true);
    expect(isMissingState(MISSING_THRESHOLD)).toBe(false);
    expect(isMissingState(0.4)).toBe(false);
    // 1000 × 1000: one changed pixel in a thousand is under 0.2%; three are over it.
    expect(verdictOf(picture(100, 100), picture(100, 100, 10))).toBe("missing");
    expect(verdictOf(picture(100, 100), picture(100, 100, 30))).toBe("shown");
  });

  it("is unknown, never missing, when a picture can't be read or there is nothing to compare", async () => {
    expect(verdictOf(null, picture(2, 2))).toBe("unknown");
    expect(verdictOf(picture(2, 2), null)).toBe("unknown");
    const load = async (url: string) => (url === "live" ? picture(20, 20) : url === "same" ? picture(20, 20) : url === "empty" ? picture(20, 20, 200) : null);
    expect(await checkState("live", "same", load)).toBe("missing");
    expect(await checkState("live", "empty", load)).toBe("shown");
    expect(await checkState("live", "broken", load)).toBe("unknown");
    // The same URL: the state isn't one this app has (yet).
    expect(await checkState("live", "live", load)).toBe("unknown");
  });

  it("compares the screen's live shot with the state's, at the screen's size and theme", () => {
    const s: Screen = { id: "a", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, theme: "dark", dataState: "error" };
    const decl = { query: "state", values: ["empty", "error"] };
    const shot = (q: Parameters<typeof canvasShotPath>[1]) => canvasShotPath("", q);
    const urls = stateShotUrls(shot, s, "empty", decl, 3);
    const live = new URL(urls.live, "http://x").searchParams;
    const state = new URL(urls.state, "http://x").searchParams;
    expect(live.get("route")).toBe("/invoices");
    expect(state.get("route")).toBe("/invoices?state=empty");
    expect([live.get("w"), live.get("h"), live.get("theme")]).toEqual(["1280", "800", "dark"]);
    expect(live.get("v")).toBe(state.get("v"));
    expect(live.get("v")).toMatch(/-3$/);
    expect(new URL(stateShotUrls(shot, s, "loading", decl, 3).state, "http://x").searchParams.get("route")).toContain("/invoices?");
  });
});
