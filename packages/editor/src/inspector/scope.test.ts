// The scope chip (#545, master doc › E09 Inspector IN-3; Designer panel P1-5): the frame's breakpoint and theme, the
// menu's rows and the prefixes they write.
import { describe, expect, it } from "vitest";
import { BASE, defaultScope, isTailwind, namedBreakpoints, scopeText, sizeAt, sizeOptions, TAILWIND_SCREENS, themeOptions, validScope } from "./scope.js";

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
