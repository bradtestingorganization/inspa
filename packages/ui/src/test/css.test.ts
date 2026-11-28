// The helpers the CSS guards share (#1310): finding the stylesheets, and reading the `allow-*` comments that excuse
// a rule from a guard next to the rule itself.
import { describe, expect, it } from "vitest";
import { ALLOW_KINDS, allowParts, allows, cascadeCss, cssFiles, guardedCss, readCss, styleImports } from "./css.js";

describe("finding the stylesheets", () => {
  it("lists every packages/ui/src/*.css, sorted", () => {
    const files = cssFiles();
    expect(files).toEqual(expect.arrayContaining(["styles.css", "tokens.css", "kit.css", "board.css", "diffviewer.css"]));
    expect(files).toEqual([...files].sort());
    for (const f of files) expect(f).toMatch(/^[\w.-]+\.css$/);
  });

  it("guardedCss drops only the files it is given, and fails on a name that no longer exists", () => {
    expect(guardedCss()).toEqual(cssFiles());
    expect(guardedCss({ "kit.css": "why" })).toEqual(cssFiles().filter((f) => f !== "kit.css"));
    expect(() => guardedCss({ "gone.css": "why" })).toThrow(/gone\.css/);
  });

  it("reads styles.css's imports in order, and the whole sheet in that order", () => {
    const imports = styleImports();
    expect(imports.slice(0, 2)).toEqual(["tokens.css", "kit.css"]);
    for (const f of imports) expect(cssFiles(), f).toContain(f);
    const sheet = cascadeCss();
    expect(sheet.indexOf(readCss("tokens.css"))).toBe(0);
    expect(sheet.indexOf(readCss("kit.css"))).toBeGreaterThan(0);
  });
});

describe("allow-* comments", () => {
  const css = [
    "/* a header */ /* allow-accent: 3 -- file level */",
    ".ip-a { color: #fff; /* allow-literal: #fff -- stands in for the user's app */ }",
    ".ip-b,\n  .ip-c {\n  gap: 6px; /* allow-off-grid: 1 */\n  font-family: var(--ip-mono); /* allow-mono: path */\n}",
    "@media (forced-colors: active) {\n  :focus-visible { outline: 2px solid Highlight; /* allow-focus: a real outline under forced colours */ }\n}",
    ".ip-d { /* not an allow comment: allow-literal is described here */ color: red; }",
  ].join("\n");
  const found = allows("fake.css", css);

  it("reads the kind, the text, the line and the rule each comment sits in", () => {
    expect(found.map((a) => [a.kind, a.selector, a.line])).toEqual([
      ["accent", "", 1],
      ["literal", ".ip-a", 2],
      ["off-grid", ".ip-b, .ip-c", 5],
      ["mono", ".ip-b, .ip-c", 6],
      ["focus", ":focus-visible", 9],
    ]);
    expect(found[1]!.text).toBe("#fff -- stands in for the user's app");
  });

  it("splits `<what> -- <reason>`", () => {
    expect(allowParts("#fff, #000 -- two reasons: this -- and that")).toEqual({ what: "#fff, #000", reason: "two reasons: this -- and that" });
    expect(allowParts("2")).toEqual({ what: "2", reason: "" });
  });

  it("every allow-* comment in the stylesheets is a kind some guard reads (a typo would excuse nothing)", () => {
    const unknown = cssFiles()
      .flatMap((f) => allows(f, readCss(f)))
      .filter((a) => !(a.kind in ALLOW_KINDS))
      .map((a) => `${a.file}:${a.line} allow-${a.kind}: is not one of ${Object.keys(ALLOW_KINDS).map((k) => `allow-${k}`).join(", ")}`);
    expect(unknown).toEqual([]);
  });
});
