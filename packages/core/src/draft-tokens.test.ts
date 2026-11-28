/** Proposed tokens (#137): off-system values in a draft become named token proposals. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearTokenCache } from "./context.js";
import { isDraftFile, proposedTokens } from "./draft-tokens.js";
import * as core from "./index.js";

let root: string;

function write(rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const TOKENS = `:root {
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-lg: 16px;
  --space-1: 4px;
  --space-2: 8px;
  --space-4: 16px;
  --color-ink: #1c1b18;
  --color-accent: #4f46e5;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.08);
}
`;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-draft-tokens-"));
  write("package.json", "{}");
});

afterEach(() => {
  clearTokenCache(root);
  rmSync(root, { recursive: true, force: true });
});

describe("proposedTokens", () => {
  it("names a 20px radius beside --radius-lg: 16px as --radius-xl", () => {
    write("src/tokens.css", TOKENS);
    write("inspa/drafts/welcome/A.tsx", 'export const A = () => (\n  <div style={{ borderRadius: "20px" }} />\n);\n');
    expect(proposedTokens(root, "welcome")).toEqual([
      { take: "A", file: "inspa/drafts/welcome/A.tsx", line: 2, property: "radius", value: "20px", suggestedName: "--radius-xl" },
    ]);
  });

  it("gives nothing for values equal to a token, or that use one", () => {
    write("src/tokens.css", TOKENS);
    write(
      "inspa/drafts/welcome/A.tsx",
      [
        "export const A = () => (",
        '  <div style={{ borderRadius: "16px", padding: "8px", color: "#4F46E5" }}>',
        '    <p style={{ background: "var(--color-ink)", boxShadow: "var(--shadow-sm)" }} />',
        '    <p style={{ boxShadow: "0 1px 2px rgba(0, 0, 0, 0.08)" }} />',
        "  </div>",
        ");",
        "",
      ].join("\n"),
    );
    expect(proposedTokens(root, "welcome")).toEqual([]);
  });

  it("collapses one off-system colour in two takes to one proposal, from the first take", () => {
    write("src/tokens.css", TOKENS);
    write("inspa/drafts/welcome/A.tsx", 'export const A = () => <b style={{ color: "#ff3366" }} />;\n');
    write("inspa/drafts/welcome/B.tsx", '\nexport const B = () => <b style={{ background: "#FF3366" }} />;\n');
    expect(proposedTokens(root, "welcome")).toEqual([
      { take: "A", file: "inspa/drafts/welcome/A.tsx", line: 1, property: "color", value: "#ff3366", suggestedName: "--color-1" },
    ]);
  });

  it("still returns proposals in a project with no tokens", () => {
    write(
      "inspa/drafts/welcome/A.tsx",
      [
        "export const A = () => (",
        '  <div style={{ borderRadius: "20px", padding: "12px", color: "#ff3366" }}>',
        '    <p style={{ boxShadow: "0 2px 8px rgba(0, 0, 0, 0.12)", fontSize: "15px" }} />',
        "  </div>",
        ");",
        "",
      ].join("\n"),
    );
    const found = proposedTokens(root, "welcome").map(({ property, value, suggestedName, line }) => ({ property, value, suggestedName, line }));
    expect(found).toEqual([
      { property: "radius", value: "20px", suggestedName: "--radius-1", line: 2 },
      { property: "spacing", value: "12px", suggestedName: "--spacing-1", line: 2 },
      { property: "color", value: "#ff3366", suggestedName: "--color-1", line: 2 },
      { property: "shadow", value: "0 2px 8px rgba(0, 0, 0, 0.12)", suggestedName: "--shadow-1", line: 3 },
      { property: "font-size", value: "15px", suggestedName: "--font-size-1", line: 3 },
    ]);
  });

  it("keeps the other values on a shadow's line, even ones the shadow also has (QA repro, #193)", () => {
    write("src/tokens.css", ":root { --space-1: 4px; --color-ink: #111; }\n");
    write("inspa/drafts/w/A.tsx", 'export const A = () => <div style={{ boxShadow: "0 2px 8px #000", padding: "2px", color: "#000" }} />;\n');
    expect(proposedTokens(root, "w").map(({ property, value, suggestedName, line }) => ({ property, value, suggestedName, line }))).toEqual([
      { property: "shadow", value: "0 2px 8px #000", suggestedName: "--shadow-1", line: 1 },
      { property: "spacing", value: "2px", suggestedName: "--space-2", line: 1 },
      { property: "color", value: "#000", suggestedName: "--color-1", line: 1 },
    ]);
  });

  it("ends an unquoted JSX shadow at its comma: the rest of the line keeps its proposals (QA repro, #193)", () => {
    write("src/tokens.css", ":root { --space-1: 4px; --color-ink: #111; --radius-lg: 16px; --radius-md: 8px; }\n");
    write("inspa/drafts/w/A.tsx", 'const s = { boxShadow: theme.shadow.md, padding: "2px" };\n');
    write("inspa/drafts/w/B.tsx", "const s = { boxShadow: sh, borderRadius: 20 };\n");
    write("inspa/drafts/w/C.tsx", 'const s = { boxShadow: fn(a, "x"), margin: 3, color: "#123456" };\n');
    expect(proposedTokens(root, "w").map(({ take, property, value, suggestedName }) => ({ take, property, value, suggestedName }))).toEqual([
      { take: "A", property: "spacing", value: "2px", suggestedName: "--space-2" },
      { take: "B", property: "radius", value: "20px", suggestedName: "--radius-xl" },
      { take: "C", property: "spacing", value: "3px", suggestedName: "--space-3" },
      { take: "C", property: "color", value: "#123456", suggestedName: "--color-1" },
    ]);
  });

  it("proposes each literal shadow of a JSX expression, and ends a CSS shadow at ; not at its commas", () => {
    write("src/tokens.css", TOKENS);
    write("inspa/drafts/w/A.tsx", 'const s = { boxShadow: on ? "0 1px 3px #000" : "none", padding: "2px" };\n');
    write("inspa/drafts/w/B.css", ".b { box-shadow: 0 1px 2px #111, 0 4px 8px #222 !important; margin: 3px; color: #333; }\n");
    write("inspa/drafts/w/C.tsx", 'const C = () => <div style="box-shadow: 0 0 4px #444; padding: 5px" />;\n');
    expect(proposedTokens(root, "w").map((p) => [p.take, p.property, p.value])).toEqual([
      ["A", "shadow", "0 1px 3px #000"],
      ["A", "spacing", "2px"],
      ["B", "shadow", "0 1px 2px #111, 0 4px 8px #222"],
      ["B", "spacing", "3px"],
      ["B", "color", "#333"],
      ["C", "shadow", "0 0 4px #444"],
      ["C", "spacing", "5px"],
    ]);
  });

  it("proposes no shadow for an on-system shadow next to an off-system value", () => {
    write("src/tokens.css", TOKENS);
    write("inspa/drafts/w/A.tsx", 'export const A = () => <div style={{ boxShadow: "var(--shadow-sm)", padding: "12px" }} />;\n');
    write("inspa/drafts/w/B.css", ".b { box-shadow: 0 1px 2px var(--color-ink); margin: 3px; }\n");
    expect(proposedTokens(root, "w").map((p) => [p.property, p.value])).toEqual([
      ["spacing", "12px"],
      ["spacing", "3px"],
    ]);
  });

  it("proposes a unitless JSX length in px", () => {
    write("src/tokens.css", TOKENS);
    write("inspa/drafts/w/A.tsx", "export const A = () => <div style={{ borderRadius: 6, padding: 10 }} />;\n");
    expect(proposedTokens(root, "w").map((p) => [p.property, p.value])).toEqual([
      ["radius", "6px"],
      ["spacing", "10px"],
    ]);
  });

  it("extends a numbered scale and a scale downwards, and never suggests a taken name", () => {
    write("src/tokens.css", TOKENS);
    write(
      "inspa/drafts/welcome/A.css",
      [".a { padding: 24px; }", ".b { border-radius: 2px; }", ".c { border-radius: 1px; }", ".d { color: #00ff00; }", ".e { color: #0000ff; }", ""].join("\n"),
    );
    expect(proposedTokens(root, "welcome").map((p) => [p.value, p.suggestedName])).toEqual([
      ["24px", "--space-5"],
      ["2px", "--radius-xs"],
      ["1px", "--radius-1"],
      ["#00ff00", "--color-1"],
      ["#0000ff", "--color-2"],
    ]);
  });

  it("reads a proposal's component and nested files, but not shots/ or other drafts", () => {
    write("src/tokens.css", TOKENS);
    write("inspa/drafts/stat-card-dense/StatCardDense.tsx", 'export const S = () => <i style={{ color: "#123456" }} />;\n');
    write("inspa/drafts/stat-card-dense/parts/Label.tsx", 'export const L = () => <i style={{ color: "#654321" }} />;\n');
    write("inspa/drafts/stat-card-dense/shots/A.tsx", 'export const X = () => <i style={{ color: "#abcdef" }} />;\n');
    write("inspa/drafts/welcome/A.tsx", 'export const A = () => <i style={{ color: "#fedcba" }} />;\n');
    expect(proposedTokens(root, "stat-card-dense").map((p) => [p.take, p.file, p.value])).toEqual([
      ["StatCardDense", "inspa/drafts/stat-card-dense/StatCardDense.tsx", "#123456"],
      ["Label", "inspa/drafts/stat-card-dense/parts/Label.tsx", "#654321"],
    ]);
  });

  it("has none for a draft that does not exist, and refuses a bad name", () => {
    expect(proposedTokens(root, "welcome")).toEqual([]);
    expect(() => proposedTokens(root, "../src")).toThrow(/Not a draft name/);
  });

  it("is public from @inspa/core", () => {
    expect(core.proposedTokens).toBe(proposedTokens);
    expect(core.isDraftFile).toBe(isDraftFile);
  });
});

describe("isDraftFile", () => {
  it("is true only for files under inspa/drafts/", () => {
    expect(isDraftFile(root, "inspa/drafts/welcome/A.tsx")).toBe(true);
    expect(isDraftFile(root, path.join(root, "inspa", "drafts", "welcome", "A.tsx"))).toBe(true);
    expect(isDraftFile(root, "inspa/drafts")).toBe(false);
    expect(isDraftFile(root, "inspa/rules.md")).toBe(false);
    expect(isDraftFile(root, "src/inspa/drafts/A.tsx")).toBe(false);
    expect(isDraftFile(root, "inspa/drafts/../../src/App.tsx")).toBe(false);
    expect(isDraftFile(root, "../inspa/drafts/welcome/A.tsx")).toBe(false);
  });
});
