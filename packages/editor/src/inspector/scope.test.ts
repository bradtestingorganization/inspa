// The scope chip (#545, master doc › E09 Inspector IN-3; Designer panel P1-5): the frame's breakpoint and theme, the
// menu's rows and the prefixes they write.
import { describe, expect, it } from "vitest";
import { createScrub, fieldText, type Token } from "./fieldModel.js";
import {
  BASE,
  defaultScope,
  deviceOnly,
  isTailwind,
  namedBreakpoints,
  scopeText,
  sizeAt,
  sizeOptions,
  TAILWIND_SCREENS,
  themeOptions,
  validScope,
} from "./scope.js";

describe("breakpoints", () => {
  it("a project that declares none gets Tailwind's default screens", () => {
    expect(namedBreakpoints([])).toEqual(TAILWIND_SCREENS);
    expect(namedBreakpoints(undefined)).toEqual(TAILWIND_SCREENS);
  });

  it("declared widths are named as Tailwind names them, else by the width; once each, narrowest first", () => {
    expect(namedBreakpoints([1024, 900, 768, 768, -1, Number.NaN])).toEqual([
      { name: "md", width: 768 },
      { name: "900", width: 900 },
      { name: "lg", width: 1024 },
    ]);
  });

  it("the size is the widest breakpoint at or under the frame's width; base under the narrowest", () => {
    const bps = namedBreakpoints([]);
    expect(sizeAt(1280, bps)).toEqual({ name: "xl", width: 1280, next: { name: "2xl", width: 1536 } });
    expect(sizeAt(1024, bps)).toMatchObject({ name: "lg", next: { name: "xl" } });
    expect(sizeAt(900, bps)).toMatchObject({ name: "md", next: { name: "lg" } });
    expect(sizeAt(1600, bps)).toMatchObject({ name: "2xl", next: null });
    expect(sizeAt(390, bps)).toEqual({ name: BASE, width: 0, next: { name: "sm", width: 640 } });
  });
});

describe("the menu (IN-3)", () => {
  const md = sizeAt(900, namedBreakpoints([]));

  it("All sizes, md and up, md only, with the Tailwind prefix each writes", () => {
    expect(sizeOptions(md)).toEqual([
      { id: "all", label: "All sizes", prefix: "" },
      { id: "up", label: "md and up", prefix: "md:" },
      { id: "only", label: "md only", prefix: "md:max-lg:" },
    ]);
  });

  it("without Tailwind, the media query's width", () => {
    expect(sizeOptions(md, false).map((o) => o.prefix)).toEqual(["", "min-width: 768px", "768 to 1023px"]);
  });

  it("under every breakpoint there is no 'and up'; at the widest there is no 'only'", () => {
    const base = sizeAt(390, namedBreakpoints([]));
    expect(sizeOptions(base).map((o) => [o.id, o.prefix])).toEqual([
      ["all", ""],
      ["only", "max-sm:"],
    ]);
    expect(sizeOptions(sizeAt(1600, namedBreakpoints([]))).map((o) => o.id)).toEqual(["all", "up"]);
  });

  it("a phone or tablet frame can keep a change to itself, named by the device only when the app's sizes fit it", () => {
    const only = (w: number, widths: number[] = []) => deviceOnly(w, sizeAt(w, namedBreakpoints(widths)));
    expect(only(390)).toBe("Phone only");
    expect(only(834)).toBe("Tablet only");
    expect(only(1280)).toBeNull();
    // Under 900 px a tablet changes too, so it isn't "Phone only".
    expect(only(390, [900])).toBe("Under 900 wide");
    expect(only(834, [600])).toBeNull();
  });

  it("Light only, Light and dark (dark:)", () => {
    expect(themeOptions("light")).toEqual([
      { id: "only", label: "Light only", prefix: "" },
      { id: "both", label: "Light and dark", prefix: "dark:" },
    ]);
    expect(themeOptions("dark").map((o) => [o.label, o.prefix])).toEqual([
      ["Dark only", "dark:"],
      ["Light and dark", ""],
    ]);
  });

  it("the default follows the frame: its size and up, its theme only; all sizes under every breakpoint", () => {
    expect(defaultScope(md)).toEqual({ size: "up", theme: "only" });
    expect(defaultScope(sizeAt(390, namedBreakpoints([])))).toEqual({ size: "all", theme: "only" });
  });

  it("a choice the frame's size can't take reads as its default", () => {
    const widest = sizeAt(1600, namedBreakpoints([]));
    expect(validScope({ size: "only", theme: "both" }, widest)).toEqual({ size: "up", theme: "both" });
    expect(validScope({ size: "only", theme: "only" }, md)).toEqual({ size: "only", theme: "only" });
  });

  it("the chip's words", () => {
    expect(scopeText(md, "light", { size: "up", theme: "only" })).toBe("md · light");
    expect(scopeText(md, "light", { size: "all", theme: "only" })).toBe("all sizes · light");
    expect(scopeText(md, "light", { size: "only", theme: "both" })).toBe("md only · light + dark");
  });

  it("Tailwind unless the Styling fact says otherwise", () => {
    expect(isTailwind("Tailwind CSS")).toBe(true);
    expect(isTailwind(null)).toBe(true);
    expect(isTailwind("CSS")).toBe(false);
  });
});

// T-INS-04 (master doc › V3-07 Inspector › Scrub): drag a number field horizontally, 1 token step per 12 px; ⌥ drags
// raw px, 1 px a step; Esc puts back the value the drag started from.
describe("T-INS-04 scrub", () => {
  const SPACE: Token[] = [
    { name: "--space-1", value: "4px" },
    { name: "--space-2", value: "8px" },
    { name: "--space-3", value: "12px" },
    { name: "--space-4", value: "16px" },
    { name: "--space-5", value: "24px" },
  ];
  const start = { token: SPACE[1]! };

  it("12 px of drag is one token step", () => {
    const s = createScrub(start, SPACE);
    expect(fieldText(s.move(11))).toBe("--space-2");
    expect(fieldText(s.move(12))).toBe("--space-3");
    expect(fieldText(s.move(24))).toBe("--space-4");
    expect(fieldText(s.move(-12))).toBe("--space-1");
    expect(fieldText(s.move(-60))).toBe("--space-1");
    expect(fieldText(s.move(200))).toBe("--space-5");
    expect(s.step(24)).toBe(2);
  });

  it("⌥ switches to raw px, 1 px a step", () => {
    const s = createScrub(start, SPACE);
    expect(s.move(4, true)).toEqual({ raw: "10px" });
    expect(s.move(-6, true)).toEqual({ raw: "5px" });
  });

  it("Esc gives back the start value", () => {
    const s = createScrub(start, SPACE);
    s.move(36);
    expect(s.cancel()).toEqual(start);
  });

  it("a field with no scale scrubs px", () => {
    const s = createScrub({ raw: "10px" }, []);
    expect(s.move(12)).toEqual({ raw: "16px" });
  });
});

describe("the project's own screens (RS-2)", () => {
  const app = [
    { name: "desk", width: 1200, source: "tailwind-theme" as const, file: "a.css" },
    { name: "tablet", width: 900, source: "tailwind-theme" as const, file: "a.css" },
    { width: 700, source: "css-media" as const, file: "a.css" },
  ];
  it("write their own names, whatever widths the CSS has", () => {
    const at = sizeAt(1000, namedBreakpoints([700, 900], app));
    expect(at).toMatchObject({ name: "tablet", next: { name: "desk" } });
    expect(sizeOptions(at, true).map((o) => o.prefix)).toEqual(["", "tablet:", "tablet:max-desk:"]);
  });
  it("are not guessed from a CSS app's queries", () => {
    expect(namedBreakpoints([700], app.slice(2))).toEqual([{ name: "700", width: 700 }]);
  });
});
