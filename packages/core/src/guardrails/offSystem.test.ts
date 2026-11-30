import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discoverTokens } from "../context.js";
import { addedLines, checkDiff, parseColor } from "./offSystem.js";

// Same shape as examples/ledgerly/src/tokens.json (a plain name → value map).
const tokens = {
  "color-accent": "#2b59ff",
  "color-ink": "#0e0f12",
  "color-danger": "#b42318",
  "space-2": "8px",
  "space-3": "12px",
  "radius-lg": "12px",
};

const before = `export function Title() {
  return <h1 style={{ color: "var(--color-ink)" }}>Invoices</h1>;
}
`;

describe("checkDiff", () => {
  it("returns no findings for an on-token edit", () => {
    const after = before.replace(
      'color: "var(--color-ink)"',
      'color: "var(--color-accent)", padding: "var(--space-3)"',
    );
    expect(checkDiff({ before: { "src/T.tsx": before }, after: { "src/T.tsx": after }, tokens })).toEqual([]);
  });

  it("flags an off-palette hex and suggests the nearest colour token", () => {
    const after = before.replace('"var(--color-ink)"', '"#3a5bff"');
    expect(checkDiff({ before: { "src/T.tsx": before }, after: { "src/T.tsx": after }, tokens })).toEqual([
      { file: "src/T.tsx", line: 2, kind: "color", value: "#3a5bff", suggestion: "color-accent" },
    ]);
  });

  it("ignores var(--token) usage, including a fallback value", () => {
    const after = `.title { color: var(--color-ink); margin: var(--space-2, 8px); background: var(--color-accent, #fff); }\n`;
    expect(checkDiff({ before: {}, after: { "a.css": after }, tokens })).toEqual([]);
    // Without a token list we can't tell a token from any other variable: trust var().
    expect(checkDiff({ before: {}, after: { "a.css": ".a { color: var(--x, #fff); }" } })).toEqual([]);
  });

  it("checks the fallback of a var() that is not a project token (#117)", () => {
    const after = `.a { background: var(--x, #fff); padding: var(--pad, var(--space-2, 8px)); margin: var(--m, 6px); }\n`;
    expect(checkDiff({ before: {}, after: { "a.css": after }, tokens })).toEqual([
      { file: "a.css", line: 1, kind: "color", value: "#fff", suggestion: expect.any(String) },
      { file: "a.css", line: 1, kind: "spacing", value: "6px" },
    ]);
  });

  it("flags raw colours/px in inline JSX style={{...}} props (#117)", () => {
    // The shape the fake agent writes, and what #116 hit: a raw colour in a shared Button's inline style.
    const btn = `export function Button() {\n  return <button className="btn">Go</button>;\n}\n`;
    const edited = btn.replace(
      '<button className="btn">',
      '<button className="btn" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)", color: "#0e0f12", marginLeft: 12 }}>',
    );
    expect(checkDiff({ before: { "src/Button.tsx": btn }, after: { "src/Button.tsx": edited }, tokens })).toEqual([
      { file: "src/Button.tsx", line: 2, kind: "color", value: "#fde68a", suggestion: expect.any(String) },
      { file: "src/Button.tsx", line: 2, kind: "color", value: "#0e0f12", suggestion: "color-ink" },
      { file: "src/Button.tsx", line: 2, kind: "spacing", value: "12", suggestion: "space-3" },
    ]);
  });

  it("flags spacing props in an object literal assigned with '=' (#816)", () => {
    const after = `export const s = { padding: 5, marginTop: "12px" };\nconst t = {padding: 8};\n`;
    expect(checkDiff({ before: { "src/S.tsx": "" }, after: { "src/S.tsx": after }, tokens })).toEqual([
      { file: "src/S.tsx", line: 1, kind: "spacing", value: "5" },
      { file: "src/S.tsx", line: 1, kind: "spacing", value: "12px", suggestion: "space-3" },
      { file: "src/S.tsx", line: 2, kind: "spacing", value: "8", suggestion: "space-2" },
    ]);
  });

  it("ignores removed lines", () => {
    const old = `.a {\n  color: #123456;\n  padding: 7px;\n}\n`;
    const now = `.a {\n}\n`;
    expect(checkDiff({ before: { "a.css": old }, after: { "a.css": now }, tokens })).toEqual([]);
  });

  it("only reports added lines, with after-file line numbers", () => {
    const old = `.a {\n  color: #123456;\n}\n`;
    const now = `.a {\n  color: #123456;\n  padding: 12px 5px;\n}\n`;
    expect(checkDiff({ before: { "a.css": old }, after: { "a.css": now }, tokens })).toEqual([
      { file: "a.css", line: 3, kind: "spacing", value: "12px", suggestion: "space-3" },
      { file: "a.css", line: 3, kind: "spacing", value: "5px" },
    ]);
  });

  it("handles Windows CRLF input", () => {
    const old = before.replace(/\n/g, "\r\n");
    const now = old.replace('"var(--color-ink)"', '"rgb(180, 35, 24)", marginTop: 8');
    expect(checkDiff({ before: { "src/T.tsx": old }, after: { "src/T.tsx": now }, tokens })).toEqual([
      { file: "src/T.tsx", line: 2, kind: "color", value: "rgb(180, 35, 24)", suggestion: "color-danger" },
      { file: "src/T.tsx", line: 2, kind: "spacing", value: "8", suggestion: "space-2" },
    ]);
    // CRLF-only changes are not edits.
    expect(checkDiff({ before: { "a.css": ".a { padding: 3px; }\n" }, after: { "a.css": ".a { padding: 3px; }\r\n" } })).toEqual([]);
  });

  it("accepts DesignToken[] from the context builder", () => {
    const list = [{ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" }];
    const f = checkDiff({ before: {}, after: { "x.ts": `export const c = "hsl(226, 100%, 58%)";\n` }, tokens: list });
    expect(f).toEqual([{ file: "x.ts", line: 1, kind: "color", value: "hsl(226, 100%, 58%)", suggestion: "--color-accent" }]);
  });

  it("skips non-spacing px, token definitions, unchecked files and zero", () => {
    // No font-size tokens, and 12px is the only radius token: 14px / 12px are not findings.
    const css = `:root {\n  --space-9: 40px;\n  --brand: #ff0000;\n}\n.a { font-size: 14px; border-radius: 12px; margin: 0px; top: 0; }\n`;
    expect(checkDiff({ before: {}, after: { "a.css": css, "README.md": "padding: 9px #fff" }, tokens })).toEqual([]);
    const tsx = `<div style={{ fontSize: "14px", padding: "6px" }} />\n`;
    expect(checkDiff({ before: {}, after: { "a.tsx": tsx }, tokens })).toEqual([
      { file: "a.tsx", line: 1, kind: "spacing", value: "6px" },
    ]);
  });

  it("suggests only spacing tokens for spacing findings (real invoices tokens)", () => {
    const real = JSON.parse(
      readFileSync(new URL("../../../../examples/ledgerly/src/tokens.json", import.meta.url), "utf8"),
    ) as Record<string, string>;
    // 13px is font-size-sm and 12px is also radius-lg: neither may be suggested for spacing.
    const css = `.a {\n  padding: 13px;\n  margin: 12px 8px;\n}\n`;
    expect(checkDiff({ before: {}, after: { "a.css": css }, tokens: real })).toEqual([
      { file: "a.css", line: 2, kind: "spacing", value: "13px" },
      { file: "a.css", line: 3, kind: "spacing", value: "12px", suggestion: "space-3" },
      { file: "a.css", line: 3, kind: "spacing", value: "8px", suggestion: "space-2" },
    ]);
    expect(checkDiff({ before: {}, after: { "a.css": ".a { gap: 4px; }" }, tokens: { "radius-sm": "4px", "--spacing-xs": "4px" } }))
      .toEqual([{ file: "a.css", line: 1, kind: "spacing", value: "4px", suggestion: "--spacing-xs" }]);
  });

  it("accepts the context builder's discovered tokens (EditContext.tokens) for the invoices demo", () => {
    const root = fileURLToPath(new URL("../../../../examples/ledgerly/", import.meta.url));
    const discovered = discoverTokens(root).tokens; // e.g. { name: "--color-accent", value: "#2b59ff", file }
    expect(discovered.length).toBeGreaterThan(0);
    const tsx = `<td style={{ color: "#2c5afe", paddingLeft: "13px", gap: 8 }} />\n`;
    expect(checkDiff({ before: {}, after: { "src/Row.tsx": tsx }, tokens: discovered })).toEqual([
      { file: "src/Row.tsx", line: 1, kind: "color", value: "#2c5afe", suggestion: "--color-accent" },
      { file: "src/Row.tsx", line: 1, kind: "spacing", value: "13px" },
      { file: "src/Row.tsx", line: 1, kind: "spacing", value: "8", suggestion: "--space-2" },
    ]);
  });

  it("works with no tokens (no suggestions)", () => {
    expect(checkDiff({ before: {}, after: { "a.css": ".a { color: #abc; }" } })).toEqual([
      { file: "a.css", line: 1, kind: "color", value: "#abc" },
    ]);
  });
});

describe("addedLines", () => {
  it("finds inserted and changed lines", () => {
    expect(addedLines("a\nb\nc", "a\nx\nb\nc2")).toEqual([
      { line: 2, text: "x" },
      { line: 4, text: "c2" },
    ]);
  });
});

describe("parseColor", () => {
  it("parses hex, rgb and hsl", () => {
    expect(parseColor("#fff")).toEqual([255, 255, 255]);
    expect(parseColor("#2b59ff80")).toEqual([43, 89, 255]);
    expect(parseColor("rgba(1, 2, 3, 0.5)")).toEqual([1, 2, 3]);
    expect(parseColor("rgb(1 2 3 / 50%)")).toEqual([1, 2, 3]);
    expect(parseColor("hsl(0, 100%, 50%)")).toEqual([255, 0, 0]);
    expect(parseColor("red")).toBeUndefined();
  });
});

describe("property-aware colour suggestions (#193)", () => {
  // The demo's tokens (examples/ledgerly/src/tokens.css).
  const demo = {
    "--color-accent": "#2b59ff",
    "--color-ink": "#0e0f12",
    "--color-ink-muted": "#5b6070",
    "--color-surface": "#ffffff",
    "--color-surface-muted": "#f4f5f7",
    "--color-border": "#e3e5ea",
    "--color-danger": "#b42318",
    "--color-danger-bg": "#fdeceb",
  };
  const check = (css: string) => checkDiff({ before: {}, after: { "src/a.css": css }, tokens: demo });

  it("a header background prefers a bg/surface token over a closer border token", () => {
    expect(check(".header { background: #bfdbfe; }\n")).toEqual([
      { file: "src/a.css", line: 1, kind: "color", value: "#bfdbfe", suggestion: "--color-surface-muted" },
    ]);
    expect(check(".header { background-color: #bfdbfe; }\n")[0]?.suggestion).toBe("--color-surface-muted");
    const tsx = checkDiff({
      before: {},
      after: { "src/H.tsx": `<th style={{ backgroundColor: "#bfdbfe" }} />\n` },
      tokens: demo,
    });
    expect(tsx[0]?.suggestion).toBe("--color-surface-muted");
  });

  it("without a property preference, the nearest by value wins", () => {
    expect(check(".header { box-shadow: 0 0 0 #bfdbfe; }\n")[0]?.suggestion).toBe("--color-border");
  });

  it("border-color prefers border tokens, color prefers text tokens", () => {
    expect(check(".a { border-color: #f2f3f5; }\n")[0]?.suggestion).toBe("--color-border");
    expect(check(".a { border: 1px solid #f2f3f5; }\n")[0]?.suggestion).toBe("--color-border");
    expect(check(".a { background: #f2f3f5; }\n")[0]?.suggestion).toBe("--color-surface-muted");
    expect(check(".a { color: #33363f; }\n")[0]?.suggestion).toBe("--color-ink");
    expect(check(".a { color: #b42318; }\n")[0]?.suggestion).toBe("--color-danger");
  });

  it("falls back to the nearest by value when no token of the role is close", () => {
    // Bright red background: the bg tokens are all near-white, so the danger colour wins.
    expect(check(".a { background: #c0281c; }\n")[0]?.suggestion).toBe("--color-danger");
  });

  it("two colours on one line each get their own property", () => {
    const f = checkDiff({
      before: {},
      after: { "src/H.tsx": `<th style={{ background: "#bfdbfe", color: "#11131a" }} />\n` },
      tokens: demo,
    });
    expect(f.map((x) => x.suggestion)).toEqual(["--color-surface-muted", "--color-ink"]);
  });
});

describe("font sizes and radii (#752)", () => {
  // Real invoices tokens: font-size-sm 13px, -md 14px, -lg 18px, -xl 24px; radius-sm 4px, -md 8px, -lg 12px, -pill 999px.
  const real = JSON.parse(
    readFileSync(new URL("../../../../examples/ledgerly/src/tokens.json", import.meta.url), "utf8"),
  ) as Record<string, string>;
  const check = (file: string, text: string, t: Record<string, string> = real) =>
    checkDiff({ before: {}, after: { [file]: text }, tokens: t });

  it("flags off-scale font sizes in CSS and JSX, px and rem, with the nearest font-size token", () => {
    expect(check("a.css", ".a { font-size: 15px; }\n.b { font-size: 1.25rem; }\n")).toEqual([
      { file: "a.css", line: 1, kind: "font-size", value: "15px", suggestion: "font-size-md" },
      { file: "a.css", line: 2, kind: "font-size", value: "1.25rem", suggestion: "font-size-lg" },
    ]);
    expect(check("a.tsx", `<p style={{ fontSize: 11 }} />\n<p style={{ fontSize: "22px" }} />\n`)).toEqual([
      { file: "a.tsx", line: 1, kind: "font-size", value: "11", suggestion: "font-size-sm" },
      { file: "a.tsx", line: 2, kind: "font-size", value: "22px", suggestion: "font-size-xl" },
    ]);
  });

  it("flags off-scale radii, every corner property and multi-value shorthands", () => {
    expect(check("a.css", ".a { border-radius: 6px 12px; border-top-left-radius: 0.375rem; }\n")).toEqual([
      { file: "a.css", line: 1, kind: "radius", value: "6px", suggestion: "radius-sm" },
      { file: "a.css", line: 1, kind: "radius", value: "0.375rem", suggestion: "radius-sm" },
    ]);
    expect(check("a.tsx", `<div style={{ borderRadius: 6, borderBottomRightRadius: "10px" }} />\n`)).toEqual([
      { file: "a.tsx", line: 1, kind: "radius", value: "6", suggestion: "radius-sm" },
      { file: "a.tsx", line: 1, kind: "radius", value: "10px", suggestion: "radius-md" },
    ]);
  });

  it("on-scale values (px or the equal rem) are not findings", () => {
    expect(check("a.css", ".a { font-size: 13px; font-size: 0.875rem; border-radius: 8px; border-radius: 0.75rem; }\n")).toEqual([]);
    expect(check("a.tsx", `<div style={{ fontSize: 18, borderRadius: 999 }} />\n`)).toEqual([]);
    // A rem token matches the equal px value.
    expect(check("a.css", ".a { font-size: 14px; }", { "--font-size-body": "0.875rem" })).toEqual([]);
  });

  it("never flags 0, keywords, percentages, em, or var(--x)", () => {
    const css = [
      ".a { border-radius: 0; font-size: inherit; }",
      ".b { border-radius: 50%; font-size: 100%; }",
      ".c { border-radius: var(--radius-sm); font-size: var(--font-size-md, 15px); }",
      ".d { font-size: 1.1em; border-radius: 0px; }",
    ].join("\n");
    expect(check("a.css", css)).toEqual([]);
    expect(check("a.tsx", `<p style={{ fontSize: "inherit", borderRadius: "50%" }} />`)).toEqual([]);
  });

  it("ignores values inside comments", () => {
    const css = [
      "/* font-size: 15px; border-radius: 6px; padding: 7px; */",
      " * border-radius: 6px",
      ".a { font-size: 13px; } /* was font-size: 15px */",
      "const s = { fontSize: 14 }; // not 15: fontSize: 15",
      "* { border-radius: 6px; }",
    ].join("\n");
    expect(check("a.css", css)).toEqual([
      { file: "a.css", line: 5, kind: "radius", value: "6px", suggestion: "radius-sm" },
    ]);
  });

  it("matches tokens by kind: a spacing token never satisfies a radius or font size", () => {
    const t = { "space-1": "6px", "radius-sm": "4px", "radius-lg": "12px", "font-size-sm": "12px", "text-lg": "20px" };
    expect(check("a.css", ".a { border-radius: 6px; font-size: 6px; padding: 6px; }", t)).toEqual([
      { file: "a.css", line: 1, kind: "radius", value: "6px", suggestion: "radius-sm" },
      { file: "a.css", line: 1, kind: "font-size", value: "6px", suggestion: "font-size-sm" },
      { file: "a.css", line: 1, kind: "spacing", value: "6px", suggestion: "space-1" },
    ]);
    // A 12px font-size token does not make a 12px radius on-scale, and vice versa.
    expect(check("a.css", ".a { border-radius: 20px; font-size: 4px; }", t)).toEqual([
      { file: "a.css", line: 1, kind: "radius", value: "20px", suggestion: "radius-lg" },
      { file: "a.css", line: 1, kind: "font-size", value: "4px", suggestion: "font-size-sm" },
    ]);
  });

  it("does not check a kind the project has no tokens for", () => {
    expect(check("a.css", ".a { font-size: 15px; border-radius: 6px; }", { "space-2": "8px" })).toEqual([]);
    expect(checkDiff({ before: {}, after: { "a.css": ".a { font-size: 15px; }" } })).toEqual([]);
  });
});

describe("Tailwind arbitrary values (#444)", () => {
  const t = { "space-3": "12px", "space-4": "16px", "text-sm": "13px", "text-base": "16px", "radius-md": "6px" };
  const check = (line: string) => checkDiff({ before: {}, after: { "a.tsx": `${line}\n` }, tokens: t });

  it("flags an arbitrary px or rem length as its utility's kind, with the token to use", () => {
    expect(check(`<div className="p-[13px] mt-[1rem] text-[15px] rounded-[4px]" />`)).toEqual([
      { file: "a.tsx", line: 1, kind: "spacing", value: "13px" },
      { file: "a.tsx", line: 1, kind: "spacing", value: "1rem", suggestion: "space-4" },
      { file: "a.tsx", line: 1, kind: "font-size", value: "15px", suggestion: "text-base" },
      { file: "a.tsx", line: 1, kind: "radius", value: "4px", suggestion: "radius-md" },
    ]);
  });

  it("reads variants, negatives, important and class helpers, and suggests an exact spacing token", () => {
    expect(check("const c = cn(\"md:hover:-mx-[12px]\", `!gap-x-[0.75rem] py-[16px]!`);")).toEqual([
      { file: "a.tsx", line: 1, kind: "spacing", value: "12px", suggestion: "space-3" },
      { file: "a.tsx", line: 1, kind: "spacing", value: "0.75rem", suggestion: "space-3" },
      { file: "a.tsx", line: 1, kind: "spacing", value: "16px", suggestion: "space-4" },
    ]);
  });

  it("leaves on-scale sizes, tokens, zero and utilities with no theme scale alone", () => {
    const classes =
      "text-[13px] text-[0.8125rem] rounded-[6px] p-[0px] p-[var(--space-3)] w-[calc(100%-2rem)] top-[50%] grid-cols-[1fr_2fr] w-[13px] leading-[18px]";
    expect(check(`<div className="${classes}" />`)).toEqual([]);
  });

  it("finds a raw-colour arbitrary value once, as a colour", () => {
    expect(check(`<div className="bg-[#d92d20] p-4" />`)).toEqual([{ file: "a.tsx", line: 1, kind: "color", value: "#d92d20" }]);
  });
});
