import { describe, expect, it } from "vitest";
import { checkDiff } from "./offSystem.js";
import { applyRules, ignoredKindsAt, isIgnored, parseIgnoreKinds, parseIgnores } from "./rules.js";

const TOKENS = { "--space-3": "12px", "--color-accent": "#4f46e5" };

describe("inline exceptions: parseIgnores (#754 via #1376)", () => {
  it("reads next-line and line comments in //, /* */ and JSX comment form", () => {
    const code = [
      "// inspa-ignore-next-line", // 1
      "const a = { padding: 13 };", // 2
      "/* inspa-ignore-next-line spacing */", // 3
      "const b = { padding: 13 };", // 4
      "<div>", // 5
      "  {/* inspa-ignore-next-line color, radius */}", // 6
      '  <b style={{ color: "#123456" }} />', // 7
      "</div>", // 8
      ".x { padding: 13px; /* inspa-ignore-line */ }", // 9
      "const c = 5; // inspa-ignore-line font-size: optical size", // 10
    ].join("\n");
    expect(parseIgnores(code)).toEqual([
      { line: 1, form: "next-line", kinds: null, from: 2, to: 2 },
      { line: 3, form: "next-line", kinds: ["spacing"], from: 4, to: 4 },
      { line: 6, form: "next-line", kinds: ["color", "radius"], from: 7, to: 7 },
      { line: 9, form: "line", kinds: null, from: 9, to: 9 },
      { line: 10, form: "line", kinds: ["font-size"], from: 10, to: 10 },
    ]);
  });

  it("takes the words after the kinds as a note, and an unknown first word as no kinds at all", () => {
    expect(parseIgnoreKinds(" spacing: optical alignment with the logo")).toEqual(["spacing"]);
    expect(parseIgnoreKinds(" spacing color */}")).toEqual(["spacing", "color"]);
    expect(parseIgnoreKinds(" because the brand team said so")).toBeNull();
    expect(parseIgnoreKinds("")).toBeNull();
  });

  it("covers a whole JSX opening tag that runs over several lines", () => {
    const code = [
      "return (", // 1
      "  // inspa-ignore-next-line spacing", // 2
      "  <h1", // 3
      '    className="title"', // 4
      "    style={{ padding: 13, margin: cond > 2 ? 5 : 7 }}", // 5
      "  >", // 6
      "    Invoices", // 7
      "  </h1>", // 8
      ");", // 9
    ].join("\n");
    const [d] = parseIgnores(code);
    expect(d).toMatchObject({ from: 3, to: 6 });
    expect(isIgnored([d!], 5, "spacing")).toBe(true);
    expect(isIgnored([d!], 5, "color")).toBe(false);
    expect(isIgnored([d!], 7, "spacing")).toBe(false);
  });

  it("does not match a longer word or text outside a comment", () => {
    expect(parseIgnores('const s = "inspa-ignore-next-line";')).toEqual([]);
    expect(parseIgnores("// inspa-ignore-next-lines")).toEqual([]);
    expect(parseIgnores("// nothing here")).toEqual([]);
  });

  it("lists the kinds ignored at a line", () => {
    const d = parseIgnores(["// inspa-ignore-next-line spacing", "x", "// inspa-ignore-next-line", "y"].join("\n"));
    expect(ignoredKindsAt(d, 2)).toEqual(["spacing"]);
    expect(ignoredKindsAt(d, 4)).toEqual(["*"]);
    expect(ignoredKindsAt(d, 1)).toEqual([]);
  });
});

describe("applyRules", () => {
  it("moves findings an inline comment covers to `intentional`, by kind", () => {
    const after = {
      "src/App.tsx": [
        "// inspa-ignore-next-line spacing",
        'const a = { padding: 13, color: "#ff0000" };',
        "const b = { padding: 13 };",
      ].join("\n"),
      "src/app.css": [".x { margin: 7px; /* inspa-ignore-line */ }", ".y { margin: 7px; }"].join("\n"),
    };
    const all = checkDiff({ before: {}, after, tokens: TOKENS });
    expect(all.map((f) => `${f.file}:${f.line} ${f.kind}`)).toEqual([
      "src/App.tsx:2 spacing",
      "src/App.tsx:2 color",
      "src/App.tsx:3 spacing",
      "src/app.css:1 spacing",
      "src/app.css:2 spacing",
    ]);
    const { findings, intentional } = applyRules(all, { contents: after });
    expect(findings.map((f) => `${f.file}:${f.line} ${f.kind}`)).toEqual(["src/App.tsx:2 color", "src/App.tsx:3 spacing", "src/app.css:2 spacing"]);
    expect(intentional.map((f) => `${f.file}:${f.line} ${f.kind}`)).toEqual(["src/App.tsx:2 spacing", "src/app.css:1 spacing"]);
  });

  it("keeps every finding of a file it has no contents for", () => {
    const f = { file: "src/Gone.tsx", line: 1, kind: "color" };
    expect(applyRules([f], { contents: {} })).toMatchObject({ findings: [f], intentional: [] });
  });
});
