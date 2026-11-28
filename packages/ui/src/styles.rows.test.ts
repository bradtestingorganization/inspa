/**
 * Row guard (#1151): every left-panel list row (Layers, Pages, Components, Tokens, Library detail, History) is one
 * `var(--ip-row)` (28px) tall with its text centred, and panel bodies inset by the panel-pad tokens.
 * Reads tokens.css and the editor's whole sheet (every file styles.css imports, in import order, so the files are
 * found, not listed) as text, like styles.tokens.test.ts, so a px literal height fails here.
 */
import { describe, expect, it } from "vitest";
import { cascadeCss, readCss } from "./test/css.js";

const tokens = readCss("tokens.css");
const styles = cascadeCss().replace(/\/\*[\s\S]*?\*\//g, "");

/** Declarations of every rule whose selector list is exactly `selector`, merged in source order. */
function decls(selector: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]!.trim() !== selector) continue;
    for (const d of m[2]!.split(";")) {
      const i = d.indexOf(":");
      if (i > 0) out.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
  }
  return out;
}

/**
 * Row selector for each left-panel list. Components reuses the Tokens row (.ip-token), as does the Library
 * detail view's token list. The Library index is a grid of thumbnail cards (.ip-lib-grid), not a list of rows,
 * so it keeps its card size and is not on the 28px row grid.
 */
const ROWS: Record<string, string> = {
  Layers: ".ip-layer",
  Pages: ".ip-page",
  "Tokens, Components, Library detail": ".ip-token",
  History: ".ip-history-head",
};

const BODIES = [".ip-tokens", ".ip-comps", ".ip-history"];

describe("list-row and panel-padding tokens (#1151)", () => {
  it("tokens.css defines --ip-row, --ip-panel-pad-x and --ip-panel-pad-y after the Controls block", () => {
    const controls = tokens.indexOf("--ip-control-lg");
    for (const [name, value] of [["--ip-row", "28px"], ["--ip-panel-pad-x", "12px"], ["--ip-panel-pad-y", "8px"]]) {
      const at = tokens.indexOf(`${name}: ${value};`);
      expect(at, `${name}: ${value}`).toBeGreaterThan(controls);
    }
  });

  it.each(Object.entries(ROWS))("%s rows (%s) are var(--ip-row) tall with text centred", (_, sel) => {
    const d = decls(sel);
    expect(d.get("height")).toBe("var(--ip-row)");
    expect(d.get("align-items")).toBe("center");
    for (const prop of ["min-height", "max-height"]) expect(d.has(prop), `${sel} ${prop}`).toBe(false);
    // Vertical padding would push the text off centre or the row past 28px.
    expect(d.get("padding") ?? "0", `${sel} padding`).toMatch(/^0(\s|$)/);
  });

  it("no list-row rule anywhere in the sheet sets a px height", () => {
    const sels = new Set(Object.values(ROWS));
    for (const m of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const hit = m[1]!.split(",").some((s) => sels.has(s.trim().replace(/:.*$/, "")));
      if (hit) expect(m[2], m[1]!.trim()).not.toMatch(/(^|;)\s*(min-|max-)?height:\s*\d+px/);
    }
  });

  it.each(BODIES)("panel body %s pads with the panel-pad tokens", (sel) => {
    expect(decls(sel).get("padding")).toBe("var(--ip-panel-pad-y) var(--ip-panel-pad-x)");
  });
});
