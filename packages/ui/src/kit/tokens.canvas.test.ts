// Neutral light is the editor's light theme (#596, master doc › E14 System › SY-4 "Two themes"; Decisions › Themes,
// 29 Nov; it replaced #463's four choices and the canvas-only neutral tone of #216). The light :root of
// @inspa/kit/tokens.css holds the greys; tokens-neutral.css is only the `.e-neutral` subtree alias. Here: the editor's
// light canvas is E14's grey, nothing in packages/ui/src reads data-canvas any more, the Ink names that read the
// grounds follow the tokens, and theme-force.css pins Light with the neutral values. Parses the CSS itself: vitest
// stubs CSS imports. The cascade in a real browser is e2e/editor-theme.spec.ts.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cssFiles, KIT_TOKENS_IMPORT, readCss, rootTokens, SRC } from "../test/css.js";

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const ownTokens = strip(readFileSync(join(SRC, "tokens.css"), "utf8"));
const NEUTRAL_IMPORT = '@import "@inspa/kit/tokens-neutral.css";';
const neutralCss = strip(readFileSync(createRequire(join(SRC, "..", "package.json")).resolve("@inspa/kit/tokens-neutral.css"), "utf8"));

describe("Neutral light is the editor's light theme (#596)", () => {
  it("the light canvas and islands are E14's greys, #e6e6e4 and #fafafa; dark keeps #141311", () => {
    expect(rootTokens("light").get("--canvas")).toBe("#e6e6e4");
    expect(rootTokens("light").get("--paper")).toBe("#fafafa");
    expect(rootTokens("dark").get("--canvas")).toBe("#141311");
  });

  it("tokens.css imports the .e-neutral alias right after the kit's tokens, before any rule", () => {
    const kitAt = ownTokens.indexOf(KIT_TOKENS_IMPORT);
    const neutralAt = ownTokens.indexOf(NEUTRAL_IMPORT);
    expect(kitAt).toBeGreaterThanOrEqual(0);
    expect(neutralAt).toBeGreaterThan(kitAt);
    expect(ownTokens.indexOf("{")).toBeGreaterThan(neutralAt);
  });

  it("no stylesheet reads data-canvas any more: not packages/ui/src, not the kit's neutral alias", () => {
    const users = cssFiles().filter((f) => strip(readCss(f)).includes("data-canvas"));
    expect(users).toEqual([]);
    expect(neutralCss).not.toContain("data-canvas");
    expect(neutralCss.slice(0, neutralCss.indexOf("{")).trim()).toBe(".e-neutral");
  });

  it("the Ink names for the grounds are aliases of the inspa tokens, so they follow the theme on <html>", () => {
    const light = rootTokens("light");
    expect(light.get("--ip-canvas")).toBe("var(--canvas)");
    expect(light.get("--ip-bg")).toBe("var(--paper)");
  });

  it("theme-force.css pins Light with the neutral values and never mentions data-canvas", () => {
    const force = strip(readCss("theme-force.css"));
    expect(force).not.toContain("data-canvas");
    expect(force).toContain(':root[data-theme="light"] {');
    const pinned = force.slice(force.indexOf(':root[data-theme="light"] {'));
    expect(pinned.slice(0, pinned.indexOf("}"))).toMatch(/--canvas:\s*#e6e6e4/);
  });
});
