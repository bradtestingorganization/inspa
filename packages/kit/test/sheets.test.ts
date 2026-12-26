// @inspa/kit/sheets.css: the sheets' small button and what Home, Settings and Agents are drawn with, on the inspa
// tokens only, with text at 4.5:1 in light and dark. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colour, contrast, dark, eDark, eNeutral, kit, light, over, read, tokenProblems } from "./css";

const css = read("sheets.css");
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

describe("@inspa/kit sheets (#636)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./sheets.css"]).toBe("./sheets.css");
    expect(pkg.files).toContain("sheets.css");
  });

  it("text reads at 4.5:1 in light, the dark block, .e-dark and Neutral light", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const ratios: Record<string, number> = {
        muted: contrast(c("--muted"), c("--paper")),
        mutedInDialog: contrast(c("--muted"), c("--float")),
        placeholder: contrast(c("--muted"), c("--fill")),
        button: contrast(c("--ink"), c("--fill")),
        buttonPress: contrast(c("--ink"), c("--fill-on")),
        primary: contrast(c("--on-ink"), c("--ink")),
        pill: contrast(c("--ok-text"), over(c("--ok-soft"), c("--float"))),
        problem: contrast(c("--danger"), c("--float")),
        mutedOnGround: contrast(c("--muted"), c("--ground")),
        problemOnGround: contrast(c("--danger"), c("--ground")),
        control: contrast(c("--ink"), c("--ctl")),
        placeholder: contrast(c("--muted"), c("--ctl")),
        controlPress: contrast(c("--ink"), c("--ctl-on")),
        switchChoice: contrast(c("--muted"), c("--ctl-track")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    // The scrim is the same in every theme.
    expect(tokenProblems(css, ["--st-sh", "--st-track"])).toEqual(["--scrim has no dark value"]);
  });
});
