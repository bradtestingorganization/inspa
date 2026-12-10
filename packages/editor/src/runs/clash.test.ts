// RN-7 (master doc › E11 Runs, Merge card: "Yours · Maya's · Keep yours · Keep Maya's · Combine").
import { describe, expect, it } from "vitest";
import { clashLabels } from "./clash.js";

const m = (who: string) => ({ element: "<h1>", ours: { who: "your run", source: "a" }, theirs: { who, source: "b" } });

describe("clashLabels", () => {
  it("names a teammate's change by whose it is", () => {
    expect(clashLabels(m("Maya"))).toEqual({ ours: "Yours", theirs: "Maya's", keepOurs: "Keep yours", keepTheirs: "Keep Maya's" });
  });

  it("a change nobody is named for (a hand edit saved to the file) is the other change", () => {
    for (const who of ["the change on the page", "another change", "", "your earlier edit"])
      expect(clashLabels(m(who))).toEqual({ ours: "Yours", theirs: "On the page now", keepOurs: "Keep yours", keepTheirs: "Keep the other change" });
  });

  it("never uses a git word", () => {
    for (const who of ["Maya", "the change on the page"]) expect(Object.values(clashLabels(m(who))).join(" ")).not.toMatch(/\b(merge|branch|commit|ref)\b/i);
  });
});
