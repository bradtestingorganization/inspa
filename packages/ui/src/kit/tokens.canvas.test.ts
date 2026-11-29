// Neutral light in the editor's stylesheets (#463, master doc › E14 System › SY-4; it replaces the canvas-only neutral
// tone of #216). The token set is @inspa/kit/tokens-neutral.css (packages/kit/test/tokens-neutral.test.ts checks its
// values); here: tokens.css loads it, nothing in packages/ui/src still re-points only the canvas, the Ink names that
// read the grounds follow it, and theme-force.css (which pins Light for Neutral light too) never needs to know about
// it. Parses the CSS itself: vitest stubs CSS imports. The cascade in a real browser is e2e/editor-theme.spec.ts.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cssFiles, KIT_TOKENS_IMPORT, readCss, rootTokens, SRC } from "../test/css.js";

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const ownTokens = strip(readFileSync(join(SRC, "tokens.css"), "utf8"));
const NEUTRAL_IMPORT = '@import "@inspa/kit/tokens-neutral.css";';
const neutralCss = strip(readFileSync(createRequire(join(SRC, "..", "package.json")).resolve("@inspa/kit/tokens-neutral.css"), "utf8"));

describe("Neutral light in the editor (#463)", () => {
  it("leaves the warm canvas alone: #e9e7e0 light, #141311 dark", () => {
    expect(rootTokens("light").get("--canvas")).toBe("#e9e7e0");
    expect(rootTokens("dark").get("--canvas")).toBe("#141311");
  });

  it("tokens.css imports the neutral set right after the kit's tokens, before any rule", () => {
    const kitAt = ownTokens.indexOf(KIT_TOKENS_IMPORT);
    const neutralAt = ownTokens.indexOf(NEUTRAL_IMPORT);
    expect(kitAt).toBeGreaterThanOrEqual(0);
    expect(neutralAt).toBeGreaterThan(kitAt);
    expect(ownTokens.indexOf("{")).toBeGreaterThan(neutralAt);
  });

  it("no stylesheet in packages/ui/src re-points the canvas alone any more: data-canvas is only the kit's neutral set", () => {
    const users = cssFiles().filter((f) => strip(readCss(f)).includes("data-canvas"));
    expect(users).toEqual([]);
    expect(neutralCss).toContain(':root[data-theme="light"][data-canvas="neutral"]');
  });

  it("the Ink names for the grounds are aliases of the inspa tokens, so they follow Neutral light on <html>", () => {
    const light = rootTokens("light");
    expect(light.get("--ip-canvas")).toBe("var(--canvas)");
    expect(light.get("--ip-bg")).toBe("var(--paper)");
  });

  it("theme-force.css pins Light for it as for Warm light, and is outranked by it on <html> (0,3,0 against 0,2,0)", () => {
    const force = strip(readCss("theme-force.css"));
    expect(force).not.toContain("data-canvas");
    expect(force).toContain(':root[data-theme="light"] {');
    const selector = neutralCss.slice(0, neutralCss.indexOf("{")).split(",")[0]!.trim();
    expect(selector).toBe(':root[data-theme="light"][data-canvas="neutral"]');
    expect(selector.match(/\[|:root/g)).toHaveLength(3);
  });
});
