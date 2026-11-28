import { describe, expect, it } from "vitest";
import { hexText, hsvToRgb, parseCss, parseHexInput, parseHsva, pushRecent, readRecent, rgbToHsv, sliderKey, toCss, writeRecent, RECENT_KEY } from "./colorPickerModel.js";

describe("colour picker model", () => {
  it("reads hex (3/4/6/8 digits) and rgb()/rgba() in comma and space syntax", () => {
    expect(parseCss("#abc")).toEqual({ r: 170, g: 187, b: 204, a: 1 });
    expect(parseCss("#ff000080")).toEqual({ r: 255, g: 0, b: 0, a: 0.502 });
    expect(parseCss("rgba(1, 2, 3, 0.5)")).toEqual({ r: 1, g: 2, b: 3, a: 0.5 });
    expect(parseCss("rgb(10 20 30 / 25%)")).toEqual({ r: 10, g: 20, b: 30, a: 0.25 });
    expect(parseCss("var(--x)")).toBeNull();
  });

  it("round-trips RGB through HSV", () => {
    for (const hex of ["#000000", "#ffffff", "#ff0010", "#123456", "#7f7f7f", "#00ff80"]) {
      expect(toCss(parseHsva(hex)!)).toBe(hex);
    }
    expect(rgbToHsv({ r: 255, g: 0, b: 0, a: 1 })).toEqual({ h: 0, s: 1, v: 1, a: 1 });
    expect(hsvToRgb({ h: 120, s: 1, v: 1, a: 1 })).toEqual({ r: 0, g: 255, b: 0, a: 1 });
  });

  it("writes #rrggbb when opaque and rgba() when not; the hex field shows #rrggbbaa", () => {
    expect(toCss({ h: 0, s: 1, v: 1, a: 0.5 })).toBe("rgba(255, 0, 0, 0.5)");
    expect(hexText({ h: 0, s: 1, v: 1, a: 0.5 })).toBe("#ff000080");
    expect(parseHexInput("12AB34")).not.toBeNull();
    expect(parseHexInput("#12ab3")).toBeNull();
  });

  it("slider keys step by 1, Shift by 10, clamp, and jump with Home/End", () => {
    expect(sliderKey("ArrowRight", false, 5, 0, 100)).toBe(6);
    expect(sliderKey("ArrowDown", true, 5, 0, 100)).toBe(0);
    expect(sliderKey("End", false, 5, 0, 360)).toBe(360);
    expect(sliderKey("a", false, 5, 0, 100)).toBeNull();
  });

  it("keeps the recent colours newest first, unique, at most 8, and survives bad storage", () => {
    let list: string[] = [];
    for (let i = 0; i < 10; i++) list = pushRecent(list, `#00000${i}`);
    expect(list).toHaveLength(8);
    expect(pushRecent(list, "#000009".toUpperCase())[0]).toBe("#000009".toUpperCase());
    expect(pushRecent(list, "#000009".toUpperCase())).toHaveLength(8);
    const store = new Map<string, string>();
    writeRecent({ setItem: (k, v) => store.set(k, v) }, ["#fff"]);
    expect(readRecent({ getItem: (k) => store.get(k) ?? null })).toEqual(["#fff"]);
    expect(readRecent({ getItem: () => "{oops" })).toEqual([]);
    expect(
      readRecent({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toEqual([]);
    expect(RECENT_KEY).toBe("inspa:recent-colours");
  });
});
