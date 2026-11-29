// IN-3 (#547): the scope chip's choice as the classes and Tailwind variants a write sends, and the CSS media query.
import { describe, expect, it } from "vitest";
import { namedBreakpoints, sizeAt, type Scope } from "./scope.js";
import { cssScope, flattens, scopedClasses, sizePrefix, tailwindStates } from "./write.js";

const bps = namedBreakpoints(undefined);
const md = sizeAt(800, bps);
const base = sizeAt(400, bps);
const xxl = sizeAt(1600, bps);
const s = (size: Scope["size"], theme: Scope["theme"] = "only"): Scope => ({ size, theme });

describe("tailwindStates", () => {
  it("All sizes in light is the plain class", () => {
    expect(tailwindStates(s("all"), md, "light")).toEqual([""]);
  });
  it("md and up writes md:", () => {
    expect(sizePrefix(s("up"), md)).toBe("md:");
    expect(tailwindStates(s("up"), md, "light")).toEqual(["md"]);
    expect(scopedClasses("px-3", s("up"), md, "light")).toEqual(["md:px-3"]);
  });
  it("md only writes md:max-lg:", () => {
    expect(tailwindStates(s("only"), md, "light")).toEqual(["md:max-lg"]);
    expect(scopedClasses("px-3", s("only"), md, "light")).toEqual(["md:max-lg:px-3"]);
  });
  it("base only writes max-sm:", () => {
    expect(tailwindStates(s("only"), base, "light")).toEqual(["max-sm"]);
  });
  it("a dark frame writes dark:, and Light and dark writes both", () => {
    expect(tailwindStates(s("all"), md, "dark")).toEqual(["dark"]);
    expect(tailwindStates(s("up"), md, "dark")).toEqual(["md:dark"]);
    expect(tailwindStates(s("all", "both"), md, "light")).toEqual(["", "dark"]);
    expect(tailwindStates(s("up", "both"), md, "light")).toEqual(["md", "md:dark"]);
  });
  it("the widest size has no 'only' bound", () => {
    expect(tailwindStates(s("up"), xxl, "light")).toEqual(["2xl"]);
  });
  it("a width Tailwind has no screen for is written as an arbitrary min- / max- variant, never a bare 900:", () => {
    const own = namedBreakpoints([900, 1200]);
    const at900 = sizeAt(1000, own);
    expect(at900.name).toBe("900");
    expect(tailwindStates(s("up"), at900, "light")).toEqual(["min-[900px]"]);
    expect(tailwindStates(s("only"), at900, "light")).toEqual(["min-[900px]:max-[1200px]"]);
    expect(tailwindStates(s("only"), sizeAt(500, own), "light")).toEqual(["max-[900px]"]);
    // A screen next to a width: md stays md, the bound above it is arbitrary.
    const mixed = namedBreakpoints([768, 900]);
    expect(tailwindStates(s("only"), sizeAt(800, mixed), "light")).toEqual(["md:max-[900px]"]);
    expect(tailwindStates(s("only"), sizeAt(800, namedBreakpoints([768, 1024])), "light")).toEqual(["md:max-lg"]);
  });
});

describe("cssScope", () => {
  it("All sizes has no media query; md and up and md only do", () => {
    expect(cssScope(s("all"), md, "light")).toEqual({ media: null, themes: ["light"] });
    expect(cssScope(s("up"), md, "light")).toEqual({ media: "(min-width: 768px)", themes: ["light"] });
    expect(cssScope(s("only"), md, "light")).toEqual({ media: "(min-width: 768px) and (max-width: 1023px)", themes: ["light"] });
    expect(cssScope(s("all", "both"), md, "light").themes).toEqual(["light", "dark"]);
  });
});

describe("flattens", () => {
  it("an All-sizes write of a family the element sets per size asks first", () => {
    expect(flattens(["px-2", "md:px-4"], "px-", s("all"))).toBe(true);
    expect(flattens(["px-2", "hover:px-4"], "px-", s("all"))).toBe(false);
    expect(flattens(["px-2", "md:px-4"], "px-", s("up"))).toBe(false);
    expect(flattens(["px-2", "min-[900px]:px-4"], "px-", s("all"))).toBe(true);
  });
});
