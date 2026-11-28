import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { auditSystem, importSpecs, maskVars, rawInLine, resolveImport, tokenUsesInLine } from "./system-audit.js";
import { applySystemFix, parseSystemFix, planSystemFix, snapLine, SystemFixError } from "./edit/system-fix.js";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
function project(files: Record<string, string>): string {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-system-audit-"));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const read = (f: string) => readFileSync(path.join(dir, f), "utf8");

const TOKENS = `:root {
  --color-ink: #111827;
  --color-ink-2: #1e293b;
  --color-text: var(--color-ink);
  --space-2: 8px;
  --space-3: 12px;
  --unused: 3px;
}
[data-theme="dark"] {
  --color-ink-2: #f8fafc;
}
`;

describe("raw values", () => {
  it("reads colours and lengths from CSS declarations, not from var() or custom properties", () => {
    expect(rawInLine("  padding: 13px 8px;", true)).toEqual([
      { kind: "spacing", value: "13px", prop: "padding" },
      { kind: "spacing", value: "8px", prop: "padding" },
    ]);
    expect(rawInLine(".a { color: #1F2937; border: 1px solid rgb(0 0 0 / 0.1) }", true)).toEqual([
      { kind: "color", value: "#1F2937", prop: "color" },
      { kind: "color", value: "rgb(0 0 0 / 0.1)", prop: "border" },
    ]);
    expect(rawInLine("  color: var(--ink, #000);", true)).toEqual([]);
    expect(rawInLine("  --space-9: 36px;", true)).toEqual([]);
    expect(rawInLine("  margin: 0;", true)).toEqual([]);
    expect(rawInLine("a:hover {", true)).toEqual([]);
    expect(rawInLine("  width: 13px;", true)).toEqual([]);
    expect(rawInLine("  color: #fff; /* inspa-ignore */", true)).toEqual([]);
  });
  it("reads JS style objects by their camelCase property", () => {
    expect(rawInLine(`<div style={{ backgroundColor: "#fafafa", borderRadius: '6px', padding: 12 }} />`, false)).toEqual([
      { kind: "color", value: "#fafafa", prop: "background-color" },
      { kind: "radius", value: "6px", prop: "border-radius" },
    ]);
  });
  it("blanks nested var()", () => {
    expect(maskVars("var(--a, var(--b, #fff)) #000").trim()).toBe("#000");
  });
});

describe("token uses", () => {
  it("counts uses, not declarations", () => {
    expect(tokenUsesInLine("  --color-text: var(--color-ink);")).toEqual(["--color-ink"]);
    expect(tokenUsesInLine(`  "--a": "1px",`)).toEqual([]);
  });
});

describe("imports", () => {
  it("finds local imports in TS, CSS and HTML and resolves them", () => {
    expect(importSpecs(`import { A } from "./A";\nimport "./a.css";\nimport x from "react";`, "src/x.tsx")).toEqual(["./A", "./a.css"]);
    expect(importSpecs(`@import "./tokens.css";`, "src/a.css")).toEqual(["./tokens.css"]);
    expect(importSpecs(`<link rel="stylesheet" href="tokens.css"><script src="https://x/y.js"></script>`, "index.html")).toEqual(["tokens.css"]);
    const known = new Set(["src/A.tsx", "src/a.css", "tokens.css", "src/c/index.ts"]);
    expect(resolveImport("src/x.tsx", "./A", known)).toBe("src/A.tsx");
    expect(resolveImport("src/x.tsx", "./c", known)).toBe("src/c/index.ts");
    expect(resolveImport("index.html", "tokens.css", known)).toBe("tokens.css");
    expect(resolveImport("src/x.tsx", "./nope", known)).toBeNull();
    expect(resolveImport("src/x.tsx", "./A.js", known)).toBe("src/A.tsx");
  });
});

describe("auditSystem", () => {
  it("reads uses, raw values and imports in one pass (a plain tokens.css project too)", () => {
    const root = project({
      "tokens.css": TOKENS,
      "index.html": `<link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="site.css">`,
      "site.css": `.card { padding: var(--space-3); color: var(--color-text); }\n.x { padding: 13px; color: #1f2937; }\n`,
    });
    const a = auditSystem(root, ["--color-ink", "--color-ink-2", "--color-text", "--space-2", "--space-3", "--unused", "flat"]);
    expect(a.uses["--color-ink"]).toEqual({ n: 1, files: ["tokens.css"] });
    expect(a.uses["--space-3"]).toEqual({ n: 1, files: ["site.css"] });
    expect(a.uses["--unused"]!.n).toBe(0);
    expect(a.uses.flat).toBeUndefined();
    expect(a.raw).toEqual([
      { kind: "spacing", value: "13px", prop: "padding", file: "site.css", line: 2 },
      { kind: "color", value: "#1f2937", prop: "color", file: "site.css", line: 2 },
    ]);
    expect(a.imports["index.html"]).toEqual(["tokens.css", "site.css"]);
  });
});

describe("system fixes", () => {
  it("snaps a value on its line, never inside var()", () => {
    expect(snapLine("  padding: 13px 13px;", "13px", "--space-3")).toBe("  padding: var(--space-3) var(--space-3);");
    expect(snapLine("  color: #1F2937;", "#1f2937", "--ink")).toBe("  color: var(--ink);");
    expect(snapLine("  color: var(--x, #1f2937);", "#1f2937", "--ink")).toBeNull();
    expect(snapLine("  padding: 113px;", "13px", "--s")).toBeNull();
  });

  it("validates fixes", () => {
    expect(() => parseSystemFix({ kind: "nope" })).toThrow(SystemFixError);
    expect(() => parseSystemFix({ kind: "merge", from: "--a", into: "--a" })).toThrow(/itself/);
    expect(() => parseSystemFix({ kind: "snap", items: [{ file: "a.css", line: 1, value: "1px", token: "nope" }] })).toThrow(/not a token/);
  });

  it("plans and applies a snap as one write, and reports stale lines", async () => {
    const root = project({ "tokens.css": TOKENS, "a.css": `.x {\n  padding: 13px;\n  color: #1f2937;\n}\n` });
    const fix = parseSystemFix({
      kind: "snap",
      items: [
        { file: "a.css", line: 2, value: "13px", token: "--space-3" },
        { file: "a.css", line: 3, value: "#1f2937", token: "--color-ink-2" },
        { file: "a.css", line: 1, value: "9px", token: "--space-2" },
      ],
    });
    const plan = planSystemFix(root, fix);
    expect(plan.changes).toEqual([
      { file: "a.css", line: 2, before: "padding: 13px;", after: "padding: var(--space-3);" },
      { file: "a.css", line: 3, before: "color: #1f2937;", after: "color: var(--color-ink-2);" },
    ]);
    expect(plan.stale).toBe(1);
    expect(read("a.css")).toContain("13px");
    await applySystemFix(root, fix);
    expect(read("a.css")).toBe(`.x {\n  padding: var(--space-3);\n  color: var(--color-ink-2);\n}\n`);
  });

  it("merges a near-duplicate: uses follow, every declaration of it goes", async () => {
    const root = project({ "tokens.css": TOKENS, "a.css": `.x { color: var(--color-ink-2); }\n` });
    const plan = await applySystemFix(root, parseSystemFix({ kind: "merge", from: "--color-ink-2", into: "--color-ink" }));
    expect(plan.summary).toBe("Design system: merged --color-ink-2 into --color-ink (1 use)");
    expect(read("a.css")).toBe(`.x { color: var(--color-ink); }\n`);
    expect(read("tokens.css")).not.toContain("--color-ink-2");
    expect(read("tokens.css")).toContain("--color-ink: #111827;");
  });

  it("refuses a merge into a token defined from the one merged", () => {
    const root = project({ "tokens.css": TOKENS });
    expect(() => planSystemFix(root, { kind: "merge", from: "--color-ink", into: "--color-text" })).toThrow(/defined from/);
  });

  it("removes an unused token, refuses a used one", async () => {
    const root = project({ "tokens.css": TOKENS, "a.css": `.x { padding: var(--space-2); }\n` });
    expect(() => planSystemFix(root, { kind: "remove", name: "--space-2" })).toThrow(/still used/);
    await applySystemFix(root, { kind: "remove", name: "--unused" });
    expect(read("tokens.css")).not.toContain("--unused");
  });

  it("makes a token from a repeated value and uses it", async () => {
    const root = project({ "tokens.css": TOKENS, "a.css": `.x { padding: 20px; }\n.y { margin: 20px; }\n` });
    const fix = parseSystemFix({ kind: "make-token", name: "--space-5", value: "20px", tokenKind: "spacing", items: [{ file: "a.css", line: 1, value: "20px" }, { file: "a.css", line: 2, value: "20px" }] });
    const plan = planSystemFix(root, fix);
    expect(plan.changes[plan.changes.length - 1]).toEqual({ file: "tokens.css", line: 0, before: "", after: "--space-5: 20px;" });
    await applySystemFix(root, fix);
    expect(read("a.css")).toBe(`.x { padding: var(--space-5); }\n.y { margin: var(--space-5); }\n`);
    expect(read("tokens.css")).toMatch(/--space-5: 20px;/);
  });
});
