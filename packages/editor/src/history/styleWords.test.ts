import { describe, expect, it } from "vitest";
import { fileChanges } from "./diff.js";
import { lineDecls, propWords, styleChanges, valueWords } from "./styleWords.js";

const TOKENS = [
  { name: "--space-1", value: "4px" },
  { name: "--space-2", value: "8px" },
  { name: "--color-danger", value: "#DC2626" },
];

describe("styleWords (#880, V3-10 One change: tokens by name)", () => {
  it("names properties in words, never CSS", () => {
    expect(propWords("backgroundColor")).toBe("Background");
    expect(propWords("background-color")).toBe("Background");
    expect(propWords("borderRadius")).toBe("Corner radius");
    expect(propWords("padding-top")).toBe("Padding top");
    expect(propWords("gap")).toBe("Gap");
  });

  it("reads values by token name", () => {
    expect(valueWords("var(--space-2)")).toBe("space-2");
    expect(valueWords('"var(--inspa-fake-a, #fde68a)"', TOKENS)).toBe("inspa-fake-a");
    expect(valueWords("8px", TOKENS)).toBe("space-2");
    expect(valueWords("#dc2626", TOKENS)).toBe("color-danger");
    expect(valueWords("13px", TOKENS)).toBe("13px");
    expect(valueWords("'bold'")).toBe("bold");
  });

  it("splits a JSX style object on top-level commas only", () => {
    expect(lineDecls(`<td style={{ ...(base), backgroundColor: "var(--a, #fff)", padding: 4 }}>`, false)).toEqual([
      ["backgroundColor", '"var(--a, #fff)"'],
      ["padding", "4"],
    ]);
    expect(lineDecls(`  padding: var(--space-1);`, true)).toEqual([["padding", "var(--space-1)"]]);
    expect(lineDecls(`.row {`, true)).toEqual([]);
    expect(lineDecls(`.t { letter-spacing: 0.01em; color: var(--ink) }`, true)).toEqual([
      ["letter-spacing", "0.01em"],
      ["color", "var(--ink)"],
    ]);
    expect(lineDecls(`const a = { padding: 4 };`, false)).toEqual([]);
  });

  it("pairs a CSS property's before and after within a hunk", () => {
    const diff = [
      "# src/StatusPill.css",
      "@@ -5,4 +5,4 @@",
      " .pill {",
      "-  padding: var(--space-1);",
      "+  padding: var(--space-2);",
      "   color: var(--ink);",
      "-  border-radius: 6px;",
      " }",
    ].join("\n");
    expect(styleChanges(fileChanges(diff), TOKENS)).toEqual([
      { prop: "Padding", before: "space-1", after: "space-2" },
      { prop: "Corner radius", before: "6px", after: null },
    ]);
  });

  it("reads the fake agent's edit: an added style on the element's line", () => {
    const diff = [
      "# src/InvoiceTable.tsx",
      "@@ -40,3 +40,3 @@",
      "   return (",
      '-    <tr className="row">',
      '+    <tr className="row" data-inspa-edit="A" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }}>',
      "       <td>{i.customer}</td>",
    ].join("\n");
    const rows = styleChanges(fileChanges(diff));
    expect(rows).toEqual([{ prop: "Background", before: null, after: "inspa-fake-a" }]);
    expect(JSON.stringify(rows)).not.toMatch(/var\(|background-color|backgroundColor/);
  });

  it("drops unchanged values and ignores files it can't read (draft scene JSON, unknown files)", () => {
    const same = ["# a.tsx", "@@ -1,1 +1,1 @@", '-<p style={{ color: "red" }}>Hi</p>', '+<p style={{ color: "red" }}>Hello</p>'].join("\n");
    expect(styleChanges(fileChanges(same))).toEqual([]);
    const scene = ["# scene.json", "@@ -1,1 +1,1 @@", '-  "fill": "#fff",', '+  "fill": "#000",'].join("\n");
    expect(styleChanges(fileChanges(scene))).toEqual([]);
    expect(styleChanges(fileChanges(""))).toEqual([]);
  });

  it("says each change once when several elements change the same way", () => {
    const diff = ["# a.css", "@@ -1,6 +1,6 @@", " .a {", "-  gap: 4px;", "+  gap: 8px;", " }", " .b {", "-  gap: 4px;", "+  gap: 8px;"].join("\n");
    expect(styleChanges(fileChanges(diff), TOKENS)).toEqual([{ prop: "Gap", before: "space-1", after: "space-2" }]);
  });
});
