import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyMediaRule, classNamesOf, discoverBreakpoints, maxWidthQuery, parseCssBreakpoints } from "./breakpoints.js";

let dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-bp-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("breakpoint discovery (#395)", () => {
  it("reads max-width / min-width media queries and breakpoint tokens, in px", () => {
    const css = `
/* @media (max-width: 9999px) in a comment is ignored */
@media (max-width: 640px) { .a { padding: 0; } }
@media screen and (min-width: 48em) and (max-width: 1024px) { .b { gap: 0; } }
@media (prefers-reduced-motion: reduce) { .c { animation: none; } }
:root { --breakpoint-md: 768px; }`;
    expect(parseCssBreakpoints(css, "src/x.css")).toEqual([
      { width: 640, query: "max-width", file: "src/x.css" },
      { width: 768, query: "min-width", file: "src/x.css" },
      { width: 1024, query: "max-width", file: "src/x.css" },
      { width: 768, query: "token", file: "src/x.css" },
    ]);
  });

  it("walks the project's stylesheets, skipping node_modules, one entry per width and kind, sorted", () => {
    const root = project({
      "src/a.css": "@media (max-width: 1024px) { .a { gap: 0 } }",
      "src/b/b.css": "@media (max-width: 640px) { .b { gap: 0 } } @media (max-width: 1024px) { .c { gap: 0 } }",
      "node_modules/lib/x.css": "@media (max-width: 500px) { .x { gap: 0 } }",
    });
    expect(discoverBreakpoints(root)).toEqual([
      { width: 640, query: "max-width", file: "src/b/b.css" },
      { width: 1024, query: "max-width", file: "src/a.css" },
    ]);
  });

  it("finds no breakpoints in a project without any", () => {
    expect(discoverBreakpoints(project({ "src/a.css": ".a { gap: 0 }" }))).toEqual([]);
  });
});

describe("applyMediaRule", () => {
  const q = maxWidthQuery(640);

  it("appends a new @media block with the rule, keeping tokens", () => {
    const css = ".card {\n  padding: var(--space-4);\n}\n";
    expect(applyMediaRule(css, q, ".card", [["padding", "var(--space-2)"]])).toBe(
      ".card {\n  padding: var(--space-4);\n}\n\n@media (max-width: 640px) {\n  .card {\n    padding: var(--space-2);\n  }\n}\n",
    );
  });

  it("reuses an existing block for that breakpoint: updates its rule for the selector", () => {
    const css = ".card { padding: var(--space-4); }\n\n@media (max-width:640px) {\n  .card {\n    padding: 4px;\n    color: red;\n  }\n}\n";
    const out = applyMediaRule(css, q, ".card", [
      ["padding", "var(--space-2)"],
      ["gap", "var(--space-1)"],
    ]);
    expect(out).toBe(
      ".card { padding: var(--space-4); }\n\n@media (max-width:640px) {\n  .card {\n    padding: var(--space-2);\n    color: red;\n    gap: var(--space-1);\n  }\n}\n",
    );
    expect(out.match(/@media/g)).toHaveLength(1);
  });

  it("reuses an existing block for that breakpoint: adds the rule to it", () => {
    const css = "@media (max-width: 640px) {\n  .other {\n    gap: 0;\n  }\n}\n\n@media (max-width: 1024px) {\n  .card { gap: 0; }\n}\n";
    const out = applyMediaRule(css, q, ".card", [["padding", "var(--space-2)"]]);
    expect(out).toBe(
      "@media (max-width: 640px) {\n  .other {\n    gap: 0;\n  }\n\n  .card {\n    padding: var(--space-2);\n  }\n}\n\n@media (max-width: 1024px) {\n  .card { gap: 0; }\n}\n",
    );
  });
});

describe("classNamesOf: template-literal classNames (#285)", () => {
  it("keeps a template literal's whole static words and drops a word touching ${…}", () => {
    // The Ledgerly StatusPill shape.
    expect(classNamesOf("<span className={`pill pill--${status.toLowerCase()}`}>")).toEqual(["pill"]);
    expect(classNamesOf("<div className={`${base}-x card ${size}`}>")).toEqual(["card"]);
    expect(classNamesOf("<div className={`card${big ? \"--big\" : \"\"}`}>")).toEqual([]);
  });

  it("reads plain strings inside ${…}, across lines, and ignores braces inside strings", () => {
    expect(classNamesOf('<li className={`row ${active ? "row-on" : "row-off"}`}>')).toEqual(["row-on", "row-off", "row"]);
    expect(classNamesOf("<div className={`\n  card\n  card--${tone}\n  wide`}>")).toEqual(["card", "wide"]);
    expect(classNamesOf('<b className={x ? "a}" : "b"} id="c">')).toEqual(["b"]);
  });

  it("still reads string literals and plain expressions", () => {
    expect(classNamesOf('<header className="page-header wide" id="x">')).toEqual(["page-header", "wide"]);
    expect(classNamesOf('<section className={["card", className].filter(Boolean).join(" ")} {...rest}>')).toEqual(["card"]);
    expect(classNamesOf("<p className={`lede`}>")).toEqual(["lede"]);
    expect(classNamesOf("<div>")).toEqual([]);
  });
});
