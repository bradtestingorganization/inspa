// T-TH-02 (master doc › Canvas screens › V3-12 Dark, sizes and density): the safe area from the window's size and the
// open panels; the fold order at 1440, 1280, 1279 and 1024 and heights 900, 759 and 640; the canvas never under 600 px.
import { describe, expect, it } from "vitest";
import { isShort, layoutFor, MIN_CANVAS, safeArea, sizeClass, widthsFor } from "./safeArea.js";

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

  it("gives the inspector 296 at xl and 280 below; Share and the zoom go into ⋯ only at md", () => {
    expect(widthsFor("xl")).toMatchObject({ inspector: 296, shareInMenu: false });
    expect(widthsFor("lg")).toMatchObject({ inspector: 280, shareInMenu: false });
    expect(widthsFor("md")).toMatchObject({ inspector: 280, shareInMenu: true });
  });
});

describe("T-TH-02: the safe area", () => {
  it("is the window between the side island + 16 and the inspector − 16, from 64 down to the composer − 16", () => {
    const s = safeArea({ width: 1440, height: 900 }, { panel: 248, inspector: 296, composerTop: 820 });
    // Side island: 12 + 44 + 1 + 248 = 305, + 16.
    expect(s.left).toBe(321);
    // Inspector: 1440 − 12 − 296 = 1132, − 16.
    expect(s.right).toBe(1116);
    expect(s.top).toBe(64);
    expect(s.bottom).toBe(804);
    expect(s.width).toBe(1116 - 321);
    expect(s.height).toBe(804 - 64);
  });

  it("with nothing open runs from the rail's edge to the window's", () => {
    const s = safeArea({ width: 1440, height: 900 }, { panel: null, inspector: null, composerTop: 820 });
    expect(s.left).toBe(12 + 44 + 16);
    expect(s.right).toBe(1440 - 12 - 16);
  });
});

describe("T-TH-02: the fold order", () => {
  const both = { panel: true, inspector: true, last: "inspector" as const };

  it("keeps both panels open at 1440 and 1280", () => {
    for (const width of [1440, 1280]) {
      const l = layoutFor({ width, height: 900 }, both);
      expect(l.panel, `${width}`).toBe(true);
      expect(l.inspector, `${width}`).toBe(true);
      expect(l.folded, `${width}`).toBe(null);
    }
  });

  it("shows one side panel at a time from 1279 down: the one opened last wins", () => {
    for (const width of [1279, 1024]) {
      const a = layoutFor({ width, height: 900 }, both);
      expect(a).toMatchObject({ size: "md", panel: false, inspector: true, folded: "panel" });
      const b = layoutFor({ width, height: 900 }, { ...both, last: "panel" });
      expect(b).toMatchObject({ size: "md", panel: true, inspector: false, folded: "inspector" });
    }
  });

  it("marks short heights: 900 is not, 759 and 640 are", () => {
    expect(layoutFor({ width: 1280, height: 900 }, both).short).toBe(false);
    expect(layoutFor({ width: 1280, height: 759 }, both).short).toBe(true);
    expect(layoutFor({ width: 1024, height: 640 }, both).short).toBe(true);
  });

  it("never leaves the canvas under 600 px wide, at any width from 1024 and any mix of panels", () => {
    for (const width of [1024, 1100, 1279, 1280, 1350, 1439, 1440, 1920]) {
      for (const height of [900, 759, 640]) {
        for (const panel of [false, true]) {
          for (const inspector of [false, true]) {
            for (const last of ["panel", "inspector"] as const) {
              const l = layoutFor({ width, height }, { panel, inspector, last });
              expect(l.safe.width, `${width}×${height} panel ${panel} inspector ${inspector} last ${last}`).toBeGreaterThanOrEqual(MIN_CANVAS);
            }
          }
        }
      }
    }
  });

  it("folds the rail panel at lg when a wide panel and the inspector would squeeze the canvas under 600", () => {
    const l = layoutFor({ width: 1280, height: 900 }, { ...both, panelWidth: 360, inspectorWidth: 420 });
    expect(l.folded).toBe("panel");
    expect(l.safe.width).toBeGreaterThanOrEqual(MIN_CANVAS);
  });
});
