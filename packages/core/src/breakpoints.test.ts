// The element's rule and the fake agent's breakpoint edit stay in core: they need resolveSource and FakeAgent. The
// discovery and applyMediaRule tests moved to @inspa/agents with breakpoints.ts (#200, part 2).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classNamesOf, findElementRule, parseMediaStyles } from "./breakpoints.js";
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
  it("finds the rule for a template-literal className, as Ledgerly's StatusPill writes it (#285)", () => {
    const root = project({
      "src/components/StatusPill.tsx": [
        'import "./StatusPill.css";',
        "export function StatusPill({ status }: { status: string }) {",
        "  return <span className={`pill pill--${status.toLowerCase()}`}>{status}</span>;",
        "}",
        "",
      ].join("\n"),
      "src/components/StatusPill.css": ".pill { border-radius: 999px; }\n.pill--paid { color: green; }\n",
      "src/app.css": ".pill { color: red; }\n",
    });
    expect(findElementRule(root, resolveSource(root, "src/components/StatusPill.tsx:3:10"))).toEqual({
      selector: ".pill",
      file: "src/components/StatusPill.css",
    });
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
    const r = await new FakeAgent().run({ prompt, context: { target: { file: "src/H.tsx", line: 2 } } } as Parameters<FakeAgent["run"]>[0], { cwd: root });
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
        { prompt: "- @media (max-width: 390px) padding: var(--space-2)", context: { target: { file: "src/H.tsx", line: 1 } } } as Parameters<
          FakeAgent["run"]
        >[0],
        { cwd: root },
      ),
    ).rejects.toThrow("no CSS rule given for @media (max-width: 390px)");
  });
});
