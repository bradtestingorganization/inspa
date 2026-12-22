// The dark editor (#313): @inspa/kit/tokens-dark.css's `.e-dark` is the Design system › Dark theme for one subtree. It
// must be the tokens.css dark block key for key (so it cannot drift, and a new dark token cannot skip it), declare
// again the :root aliases built on changed tokens, and hold every value of the master doc's editor.css `.e-dark`.
// Parses the stylesheets: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(readFileSync(join(kit, "tokens-dark.css"), "utf8"));
const tokens = strip(readFileSync(join(kit, "tokens.css"), "utf8"));

/** The body of the first block that opens right after `head`, matched by brace depth. */
function block(src: string, head: string): string {
  const start = src.indexOf(head);
  if (start < 0) throw new Error(`no block ${head}`);
  const open = src.indexOf("{", start + head.length - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error(`unbalanced braces after ${head}`);
}
/** Top-level rules (selector -> declarations), outside every at-rule. */
function rules(src: string): Map<string, string> {
  const out = new Map<string, string>();
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{" && depth++ === 0) open = i;
    else if (src[i] === "}" && --depth === 0) {
      const head = src.slice(start, open).trim();
      if (!head.startsWith("@")) out.set(head.replace(/\s+/g, " "), src.slice(open + 1, i));
      start = i + 1;
    } else if (src[i] === ";" && depth === 0) start = i + 1;
  }
  return out;
}
/** Custom properties declared in `body`, values with whitespace normalised. */
function props(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], norm(m[2]));
  return out;
}
const norm = (v: string) =>
  v
    .trim()
    .replace(/\s*,\s*/g, ", ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+/g, " ")
    .toLowerCase();
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();

const top = rules(css);
const dark = top.get(".e-dark") ?? "";
const darkProps = props(dark);
const tokensRoot = props(rules(tokens).get(":root") ?? "");
const tokensDark = props(block(block(tokens, "@media (prefers-color-scheme: dark) {"), ":root {"));
const ALIASES = ["--focus-ring", "--focus-ring-inset"];

// The master doc's project/editor.css `.e-dark` (Canvas screens › E00 Editor overhaul), as published 28 Nov. Its
// dot-grid background-image is left out on purpose (see tokens-dark.css).
const DOC_E_DARK =
  "--paper:#211f1c;--raised:#292724;--canvas:#141311;--line:#36342f;--line-strong:#4a4740;--fill:#393631;--fill-hover:#423f39;--fill-on:#524e47;--ink:#f2f0ea;--ink-2:#cdc9be;--muted:#b0ab9e;--on-ink:#1c1b18;--sel:#5b7dff;--sel-soft:rgba(91,125,255,0.18);--sel-text:#9db0ff;--spark-1:#a78bfa;--spark-2:#22d3ee;--spark-3:#f472b6;--live:#34d399;--note:#fb923c;--warn:#e8a93f;--warn-soft:rgba(232,169,63,0.14);--ok:#5fcf8f;--ok-soft:rgba(95,207,143,0.14);--sh-1:0 0 0 1px rgba(0,0,0,0.35);--sh-2:0 0 0 1px #36342f,0 8px 24px rgba(0,0,0,0.45);--sh-3:0 0 0 1px #36342f,0 24px 64px rgba(0,0,0,0.6);";

describe("@inspa/kit dark editor, .e-dark (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./tokens-dark.css"]).toBe("./tokens-dark.css");
    expect(pkg.files).toContain("tokens-dark.css");
  });

  it("declares exactly the tokens.css dark block, key for key and value for value, plus the re-resolved aliases", () => {
    expect(tokensDark.size).toBeGreaterThan(30);
    const expected = new Map(tokensDark);
    for (const a of ALIASES) expected.set(a, tokensRoot.get(a) ?? "");
    // Same keys both ways: a dark token added to tokens.css and missing here fails, and so does an extra one here.
    expect([...darkProps.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [k, v] of expected) expect(darkProps.get(k), k).toBe(v);
  });

  it("re-declares every :root alias that reads a token dark changes, with the :root text", () => {
    const changed = new Set(tokensDark.keys());
    const readsChanged = [...tokensRoot].filter(([k, v]) => !changed.has(k) && [...v.matchAll(/var\((--[\w-]+)/g)].some((m) => changed.has(m[1])));
    expect(readsChanged.map(([k]) => k).sort()).toEqual([...ALIASES].sort());
    for (const a of ALIASES) expect(darkProps.get(a)).toBe(tokensRoot.get(a));
  });

  it("holds every value of the master doc's editor.css .e-dark", () => {
    const doc = props(DOC_E_DARK);
    expect(doc.size).toBe(27);
    for (const [k, v] of doc) expect(darkProps.get(k), k).toBe(v);
  });

  it("sets the colour scheme and the text colour for the subtree, and no background (the surface under it decides)", () => {
    expect(decl(dark, "color-scheme")).toBe("dark");
    expect(decl(dark, "color")).toBe("var(--ink)");
    expect(decl(dark, "background")).toBeUndefined();
    expect(decl(dark, "background-color")).toBeUndefined();
    expect(decl(dark, "background-image")).toBeUndefined();
  });

  it("your selection chip's name goes deep blue on the lifted --sel; a teammate's chip keeps its colours", () => {
    expect(decl(top.get(".e-dark .k-selchip:not([data-person])") ?? "", "color")).toBe("var(--on-sel)");
    expect(tokensDark.get("--on-sel")).toBe("#0c1238");
    expect([...top.keys()].sort()).toEqual([".e-dark", ".e-dark .k-selchip:not([data-person])"]);
  });

  it("moves nothing", () => {
    expect(css).not.toMatch(/transition|animation|@keyframes/);
  });
});
