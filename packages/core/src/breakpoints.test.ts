import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyMediaRule,
  classNamesOf,
  discoverBreakpoints,
  findElementRule,
  maxWidthQuery,
  parseCssBreakpoints,
  parseMediaStyles,
} from "./breakpoints.js";
import { FakeAgent } from "./agent/fake.js";
import { resolveSource } from "./source-resolve.js";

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

describe("the element's rule", () => {
  it("reads class names from a literal or an expression", () => {
    expect(classNamesOf('<header className="page-header wide" id="x">')).toEqual(["page-header", "wide"]);
    expect(classNamesOf('<section className={["card", className].filter(Boolean).join(" ")} {...rest}>')).toEqual(["card"]);
    expect(classNamesOf("<div>")).toEqual([]);
  });

  it("finds the first class with a rule, in the stylesheet the file imports", () => {
    const root = project({
      "src/Header.tsx": 'import "./Header.css";\nexport const H = () => (\n  <header className="hdr page-header">\n    hi\n  </header>\n);\n',
      "src/Header.css": ".page-header { display: flex; }\n",
      "src/other.css": ".hdr-x { gap: 0 }\n",
    });
    expect(findElementRule(root, resolveSource(root, "src/Header.tsx:3:3"))).toEqual({ selector: ".page-header", file: "src/Header.css" });
    expect(findElementRule(root, resolveSource(root, "src/Header.tsx:1"))).toBeNull();
    // A location outside the project never gets this far: the resolver refuses it (#1593).
    expect(() => resolveSource(root, "../outside.tsx:1")).toThrow();
  });

  it("looks in the text the location was resolved against, and gives null for a file that is gone (#1593)", () => {
    const root = project({
      "src/Pair.tsx": 'export const P = () => (\n  <div>\n    <p className="hint">a</p>\n    <p className="lede">b</p>\n  </div>\n);\n',
      "src/styles.css": ".hint { color: gray; }\n.lede { font-size: 2rem; }\n",
    });
    const at = resolveSource(root, "src/Pair.tsx:4:5");
    expect(findElementRule(root, at)).toEqual({ selector: ".lede", file: "src/styles.css" });
    // Read once: a later change to the file does not move the answer to another element.
    writeFileSync(path.join(root, "src/Pair.tsx"), "// one more line\n" + readFileSync(path.join(root, "src/Pair.tsx"), "utf8"));
    expect(findElementRule(root, at)).toEqual({ selector: ".lede", file: "src/styles.css" });
    expect(findElementRule(root, resolveSource(root, "src/Gone.tsx:1:1"))).toBeNull();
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
    const out = applyMediaRule(css, q, ".card", [["padding", "var(--space-2)"], ["gap", "var(--space-1)"]]);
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

describe("the fake agent's breakpoint edit", () => {
  it("parses @media lines and their rule", () => {
    const prompt = [
      "<header> at src/H.tsx:3:",
      "- @media (max-width: 390px) padding: var(--space-2) (token --space-2)",
      "- @media (max-width: 390px) rule: .page-header in src/H.css",
      "- padding: 1px",
    ].join("\n");
    expect(parseMediaStyles(prompt)).toEqual([
      { query: "(max-width: 390px)", styles: [["padding", "var(--space-2)"]], rule: { selector: ".page-header", file: "src/H.css" } },
    ]);
  });

  it("writes the @media rule into the named stylesheet and leaves the JSX alone", async () => {
    const tsx = 'import "./H.css";\nexport const H = () => <header className="page-header">hi</header>;\n';
    const root = project({ "src/H.tsx": tsx, "src/H.css": ".page-header {\n  display: flex;\n}\n" });
    const prompt = [
      "Apply these visual changes.",
      "<header> at src/H.tsx:2:",
      "- @media (max-width: 390px) padding: var(--space-2) (token --space-2)",
      "- @media (max-width: 390px) rule: .page-header in src/H.css",
    ].join("\n");
    const r = await new FakeAgent().run(
      { prompt, context: { target: { file: "src/H.tsx", line: 2 } } } as Parameters<FakeAgent["run"]>[0],
      { cwd: root },
    );
    expect(r.changedFiles).toEqual(["src/H.css"]);
    expect(r.headline).toBe("Restyled the selected element at (max-width: 390px)");
    expect(readFileSync(path.join(root, "src/H.css"), "utf8")).toBe(
      ".page-header {\n  display: flex;\n}\n\n@media (max-width: 390px) {\n  .page-header {\n    padding: var(--space-2);\n  }\n}\n",
    );
    expect(readFileSync(path.join(root, "src/H.tsx"), "utf8")).toBe(tsx);
  });

  it("fails without a rule line", async () => {
    const root = project({ "src/H.tsx": "<header />\n" });
    await expect(
      new FakeAgent().run(
        { prompt: "- @media (max-width: 390px) padding: var(--space-2)", context: { target: { file: "src/H.tsx", line: 1 } } } as Parameters<FakeAgent["run"]>[0],
        { cwd: root },
      ),
    ).rejects.toThrow("no CSS rule given for @media (max-width: 390px)");
  });
});
