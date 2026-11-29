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
  });
});
