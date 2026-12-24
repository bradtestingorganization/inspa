import { describe, expect, it } from "vitest";
import { DEFAULT_VIEWPORTS, type AppViewports } from "./facts.js";
import {
  canvasSizes as sizesOn,
  makeRoom,
  noteTyped,
  parseSide,
  canvasSizes,
  currentRow,
  deviceName,
  sizeChipLine,
  forcedTheme,
  hasThemeChip,
  parseCustomWidth,
  sizeLabel,
  sizeRows,
  spreadSizeWidths,
  themeLabel,
} from "./sizes.js";

const V: AppViewports = {
  breakpoints: [
    { name: "lg", width: 1024, source: "tailwind-theme", file: "src/index.css" },
    { name: "sm", width: 640, source: "tailwind-theme", file: "src/index.css" },
    { width: 900, source: "css-media", file: "src/app.css" },
    { name: "md", width: 768, source: "tailwind-theme", file: "src/index.css" },
  ],
  presets: DEFAULT_VIEWPORTS.presets,
  darkMode: { has: true, mechanism: "attribute", selector: "data-theme" },
};

describe("a page on another device", () => {
  const page = (id: string, x: number, y: number, w = 1280, h = 800) => ({ id, x, y, w, h });
  const grid = [page("a", 0, 0), page("b", 1400, 0), page("c", 0, 948)];
  const row = (p: ReturnType<typeof page>, frames: ReturnType<typeof page>[], label: string) =>
    sizeRows(V, true, p.h, canvasSizes(p, frames)).find((r) => r.label === label);

  it("goes back to the desktop size it had, or the other pages have, not to 1440", () => {
    expect(row({ ...grid[0]!, w: 390, h: 844 }, grid, "Desktop")).toMatchObject({ width: 1280, height: 800 });
    const wide = page("wide", 0, 5000, 1600, 900);
    canvasSizes(wide, grid);
    expect(row({ ...wide, w: 390, h: 844 }, grid, "Desktop")).toMatchObject({ width: 1600, height: 900 });
    expect(row(page("only", 0, 0, 390, 844), [], "Desktop")).toMatchObject({ width: 1440, height: 900 });
  });

  it("never runs into the page below it", () => {
    expect(row(grid[0]!, grid, "Tablet")).toMatchObject({ width: 834, height: 888 });
    expect(row(grid[2]!, grid, "Tablet")).toMatchObject({ width: 834, height: 1112 });
  });
});

describe("a size typed for a page", () => {
  const box = (id: string, x: number, y: number, w = 1280, h = 800) => ({ id, x, y, w, h });
  it("is held to the range, and nothing but a number is taken", () => {
    expect([parseSide("1920"), parseSide(" 800px "), parseSide("9"), parseSide("99999"), parseSide("wide"), parseSide("")]).toEqual([
      1920,
      800,
      240,
      3840,
      null,
      null,
    ]);
  });
  it("moves the pages beside and below out of the way, and only when they would be covered", () => {
    const all = [box("a", 0, 0), box("b", 1400, 0), box("c", 0, 1000), box("d", 1400, 1000)];
    expect(makeRoom(all[0]!, 390, 844, all)).toEqual([
      { id: "c", x: 0, y: 1044 },
      { id: "d", x: 1400, y: 1044 },
    ]);
    expect(makeRoom(all[0]!, 1920, 800, all)).toEqual([{ id: "b", x: 2040, y: 0 }]);
    expect(makeRoom(all[0]!, 834, 800, all)).toEqual([]);
  });
  it("is not what Desktop goes back to", () => {
    sizesOn(box("t", 0, 0), []);
    noteTyped("t", 1920, 1080);
    expect(sizesOn(box("t", 0, 0, 1920, 1080), []).desktop).toEqual({ w: 1280, h: 800 });
  });
});

describe("FR-7 Spread sizes", () => {
  it("fans out to every breakpoint, narrowest first; with none, or in Simple, to the devices", () => {
    expect(spreadSizeWidths(sizeRows(V, false))).toEqual([640, 768, 900, 1024]);
    expect(spreadSizeWidths(sizeRows(V, true))).toEqual(DEFAULT_VIEWPORTS.presets.map((p) => p.width).sort((a, b) => a - b));
    expect(spreadSizeWidths(sizeRows({ ...V, breakpoints: [] }, false))).toEqual(DEFAULT_VIEWPORTS.presets.map((p) => p.width).sort((a, b) => a - b));
  });
});

describe("FR-5 size label", () => {
  it("names a width by the breakpoint it is in, then the width", () => {
    expect(sizeLabel(1280, V, false)).toBe("lg · 1280");
    expect(sizeLabel(800, V, false)).toBe("md · 800");
  });
  it("labels a width under an unnamed breakpoint, or under every breakpoint, by the width alone", () => {
    expect(sizeLabel(920, V, false)).toBe("920");
    expect(sizeLabel(500, V, false)).toBe("500");
  });
  it("names a preset width by its device", () => {
    expect(sizeLabel(390, V, false)).toBe("Phone");
    expect(sizeLabel(1440, V, false)).toBe("Desktop");
  });
  it("uses device names only in Simple", () => {
    expect(sizeLabel(1280, V, true)).toBe("Desktop");
    expect(sizeLabel(768, V, true)).toBe("Tablet");
    expect(deviceName(390)).toBe("Phone");
  });
  it("labels by the width when the app has no breakpoints", () => {
    expect(sizeLabel(1280, DEFAULT_VIEWPORTS, false)).toBe("1280");
  });
});

describe("FR-5 size menu rows", () => {
  it("lists the breakpoints by width, an unnamed one by its width, then the presets", () => {
    const rows = sizeRows(V, false);
    expect(rows.map((r) => r.label)).toEqual(["sm", "md", "900", "lg", "Phone", "Tablet", "Desktop"]);
    // Each row says its size as width × height: a preset its own height, a breakpoint the frame's.
    expect(rows.map((r) => r.hint)).toEqual(["640 × 800", "768 × 800", "900 × 800", "1024 × 800", "390 × 844", "834 × 1112", "1440 × 900"]);
    expect(rows.slice(0, 4).every((r) => r.group === "breakpoints")).toBe(true);
  });
  it("has Phone, Tablet and Desktop only in Simple", () => {
    expect(sizeRows(V, true).map((r) => r.label)).toEqual(["Phone", "Tablet", "Desktop"]);
  });
  it("marks the row the frame is on, or none for a custom width", () => {
    const rows = sizeRows(V, false);
    expect(currentRow(rows, 768)).toBe("bp:md");
    expect(currentRow(rows, 900)).toBe("bp:900");
    expect(currentRow(rows, 1280)).toBeNull();
  });
  it("takes a Custom width in range only", () => {
    expect(parseCustomWidth("1180")).toBe(1180);
    expect(parseCustomWidth(" 375px ")).toBe(375);
    expect(parseCustomWidth("100")).toBeNull();
    expect(parseCustomWidth("5000")).toBeNull();
    expect(parseCustomWidth("12.5")).toBeNull();
    expect(parseCustomWidth("")).toBeNull();
  });
});

describe("FR-6 theme chip", () => {
  it("shows only when the app has a dark mode", () => {
    expect(hasThemeChip(V)).toBe(true);
    expect(hasThemeChip(DEFAULT_VIEWPORTS)).toBe(false);
  });
  it("says the word, and forces a theme name or null for System", () => {
    expect(themeLabel("dark")).toBe("Dark");
    expect(themeLabel("system")).toBe("System");
    expect(forcedTheme("light")).toBe("light");
    expect(forcedTheme("system")).toBeNull();
  });
});

describe("size chip words (AU-4 #1193)", () => {
  it("reads the device and the width, never W × H or a breakpoint code", () => {
    expect(sizeChipLine(1280, false)).toBe("Desktop · 1280");
    expect(sizeChipLine(1440, false)).toBe("Desktop · 1440");
    expect(sizeChipLine(834, false)).toBe("Tablet · 834");
    expect(sizeChipLine(390, false)).toBe("Phone · 390");
    expect(sizeChipLine(1280, true)).toBe("Desktop");
  });
});
