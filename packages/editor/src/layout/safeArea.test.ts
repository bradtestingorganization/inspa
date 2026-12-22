import { describe, expect, it } from "vitest";
import { isShort, sizeClass } from "./safeArea.js";

describe("T-TH-02: window sizes", () => {
  it("names the width: xl from 1440, lg from 1280, md below", () => {
    expect(sizeClass(1920)).toBe("xl");
    expect(sizeClass(1440)).toBe("xl");
    expect(sizeClass(1439)).toBe("lg");
    expect(sizeClass(1280)).toBe("lg");
    expect(sizeClass(1279)).toBe("md");
    expect(sizeClass(1024)).toBe("md");
  });

  it("is short under 760 px tall", () => {
    expect(isShort(900)).toBe(false);
    expect(isShort(760)).toBe(false);
    expect(isShort(759)).toBe(true);
    expect(isShort(640)).toBe(true);
  });
});
