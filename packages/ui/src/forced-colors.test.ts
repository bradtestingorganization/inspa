// Windows High Contrast (#1237): forced-colors.css restores focus, pressed/selected and disabled states with
// system colour keywords, inside one `@media (forced-colors: active)` block loaded from styles.css.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INK_AREAS, styleImports } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8");
const css = read("forced-colors.css").replace(/\/\*[\s\S]*?\*\//g, "");

describe("forced colors (#1237)", () => {
  it("styles.css loads forced-colors.css after pixel.css and after every sheet that was imported before it, so its overrides win over them", () => {
    const imports = styleImports();
    const at = imports.indexOf("forced-colors.css");
    expect(at).toBeGreaterThan(imports.indexOf("pixel.css"));
    // It was the last @import while styles.css still held rules of its own. Those rules came after it then, and the
    // area files they moved to (#1310) are imported after it now, in the same place: the split changed no order.
    // What must stay true is that nothing it used to follow has moved behind it.
    // ink.css was split by area where it was (#26): INK_AREAS, in order.
    expect(imports.slice(0, at)).toEqual(["tokens.css", "kit.css", "motion.css", "skeleton.css", "pixel.css", "native.css", "canvas-home.css", "notes.css", "tokens-panel.css", ...INK_AREAS, "popovers.css"]);
    expect(imports.filter((f) => f === "forced-colors.css")).toHaveLength(1);
  });

  it("everything sits inside one forced-colors media query", () => {
    const start = css.indexOf("@media (forced-colors: active)");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(css.slice(0, start).trim()).toBe("");
    expect(css.match(/@media/g)).toHaveLength(1);
  });

  it("gives focus a real Highlight outline and uses system colours for states", () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight/);
    expect(css).toMatch(/\[aria-pressed="true"\][\s\S]*?\{[^}]*background:\s*Highlight[^}]*color:\s*HighlightText/);
    expect(css).toMatch(/\.ip-layer--selected/);
    expect(css).toMatch(/:disabled[^{]*\{[^}]*GrayText/);
    expect(css).toMatch(/\.ip-panel--left\s*\{[^}]*1px solid CanvasText/);
    expect(css).toMatch(/forced-color-adjust:\s*none;\s*background-color:\s*ButtonText/);
  });

  it("uses no colour literals or palette tokens (system keywords only)", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|--ip-gray-/i);
  });
});
