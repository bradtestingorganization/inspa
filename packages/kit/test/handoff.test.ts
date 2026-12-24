// Create PR's pop-up (@inspa/kit/handoff.css): the design's size and place, on the inspa tokens only, with its text at
// 4.5:1 in every theme. Parses the stylesheet: vitest stubs CSS.
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, decl, eDark, eNeutral, light, read, ruleOf, tokenProblems } from "./css";

const css = read("handoff.css");
const rule = ruleOf(css);

describe("@inspa/kit handoff", () => {
  it("is 360 px wide under the Create PR button, over the right panel", () => {
    const pop = rule(".v-pr");
    expect(decl(pop, "width")).toBe("360px");
    expect(decl(pop, "top")).toBe("64px");
    expect(decl(pop, "right")).toBe("12px");
    expect(decl(pop, "border-radius")).toBe("var(--r-5)");
  });

  it("uses only the inspa tokens", () => {
    expect(tokenProblems(css, [])).toEqual([]);
  });

  it("reads at 4.5:1 in every theme, and the marks in the step circles at 3:1", () => {
    for (const [name, t] of Object.entries({ light, dark, eDark, eNeutral })) {
      const ground = colour(t, "--float");
      for (const ink of ["--ink", "--muted", "--danger"]) expect(contrast(colour(t, ink), ground), `${name} ${ink}`).toBeGreaterThanOrEqual(4.5);
      for (const fill of ["--ok", "--danger"]) expect(contrast(colour(t, "--paper"), colour(t, fill)), `${name} ${fill}`).toBeGreaterThanOrEqual(3);
    }
  });
});
