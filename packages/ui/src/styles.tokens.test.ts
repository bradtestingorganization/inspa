/**
 * Token guard (#462): component CSS takes every colour, font size and radius from tokens.css (#457).
 * Reads every packages/ui/src/*.css except tokens.css and fails on
 *   - hex / rgb() / hsl() colour literals,
 *   - a font-size that is not var(--ip-fs-*),
 *   - a border-radius that is not var(--ip-radius-*) (0, 50% and 999px are allowed),
 *   - a z-index above 2 (or below -1) that is not var(--ip-z-*) (#1236),
 * unless the rule carries an `allow-literal` comment naming that literal, with its reason:
 *
 *   .ip-frame { background: #fff; /* allow-literal: #fff -- the frame stands in for the user's app *\/ }
 *
 * The comment sits inside the rule's braces, in your own stylesheet: no list in this file to edit. It names the exact
 * literal(s), so another literal in the same rule, or the same literal in another rule, still fails.
 * Each failure names file:line, the selector, and the nearest token so it can be fixed in one step.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { allowParts, allows, type Allow, cascadeCss } from "./test/css.js";
import { PANEL_LEFT, PANEL_RIGHT } from "./Workspace.js";

const SRC = dirname(fileURLToPath(import.meta.url));

/** The literals one `allow-literal: <literal>[, <literal>] -- <reason>` comment names (commas inside `rgb()` do not split). */
export const literalsOf = (a: Allow): string[] =>
  allowParts(a.text)
    .what.split(/,(?![^(]*\))/)
    .map((v) => v.trim())
    .filter(Boolean);

interface Decl {
  file: string;
  line: number;
  selector: string;
  prop: string;
  value: string;
}

/** Splits CSS into declarations with their line and innermost selector. Comments are blanked (newlines kept). */
export function declarations(file: string, css: string): Decl[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const out: Decl[] = [];
  const stack: string[] = [];
  let buf = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{" || ch === "}" || ch === ";") {
      const raw = buf;
      const lead = raw.length - raw.trimStart().length;
      const line = text.slice(0, start + lead).split("\n").length;
      const body = raw.trim();
      if (ch === "{") stack.push(body.replace(/\s+/g, " "));
      else {
        const colon = body.indexOf(":");
        if (stack.length && colon > 0) {
          out.push({
            file,
            line,
            selector: stack[stack.length - 1] ?? "",
            prop: body.slice(0, colon).trim().toLowerCase(),
            value: body.slice(colon + 1).trim(),
          });
        }
        if (ch === "}") stack.pop();
      }
      buf = "";
      start = i + 1;
    } else buf += ch;
  }
  return out;
}

/** r, g, b (0–255) and alpha (0–1). */
type Rgba = [number, number, number, number];

function parseColour(lit: string): Rgba | null {
  const s = lit.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    let h = hex[1] ?? "";
    if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((c) => c + c).join("");
    if (h.length < 6) return null;
    return [...[0, 2, 4].map((o) => parseInt(h.slice(o, o + 2), 16)), 1] as Rgba;
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(s);
  if (rgb) {
    const parts = (rgb[1] ?? "").split(/[\s,/]+/).filter(Boolean);
    const n = parts.slice(0, 3).map(Number);
    const a = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : Number(parts[3]);
    return n.length === 3 && [...n, a].every((x) => !Number.isNaN(x)) ? ([...n, a] as Rgba) : null;
  }
  return null;
}

/** The light-theme :root custom properties from tokens.css (the inspa tokens and the Ink names), as name -> value. */
function rootTokens(): Map<string, string> {
  const css = readFileSync(join(SRC, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  const map = new Map<string, string>();
  for (const m of root.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map.set(m[1] ?? "", (m[2] ?? "").trim());
  return map;
}

/** Every token, and the Ink names (--ip-*) the guard suggests until components move to the inspa names (#21). */
const ALL_TOKENS = rootTokens();
const TOKENS = new Map([...ALL_TOKENS].filter(([name]) => name.startsWith("--ip-")));

/** A token's value with `var(--*)` aliases followed (Ink names alias inspa tokens, #21, or scale steps, #897). */
function resolved(value: string, depth = 0): string {
  const m = /^var\((--[\w-]+)\)$/.exec(value);
  return m && depth < 10 ? resolved(ALL_TOKENS.get(m[1] ?? "") ?? value, depth + 1) : value;
}

/** The stacking scale (#1236): every --ip-z-* token in tokens.css, as name -> numeric value. */
function zTokens(): Map<string, number> {
  const css = readFileSync(join(SRC, "tokens.css"), "utf8");
  const map = new Map<string, number>();
  for (const m of css.matchAll(/(--ip-z-[\w-]+)\s*:\s*(-?\d+)\s*;/g)) map.set(m[1] ?? "", Number(m[2]));
  return map;
}

const Z_TOKENS = zTokens();

function nearestZ(n: number): string {
  let best = "";
  let dist = Infinity;
  for (const [name, v] of Z_TOKENS) {
    const d = Math.abs(v - n);
    if (d < dist) [best, dist] = [name, d];
  }
  return best ? `var(${best}) (${Z_TOKENS.get(best)})` : "a var(--ip-z-*) token";
}

function nearestColour(lit: string): string {
  const c = parseColour(lit);
  if (!c) return "a var(--ip-*) colour token";
  let best = "";
  let dist = Infinity;
  let bestAlias = false;
  for (const [name, v] of TOKENS) {
    const value = resolved(v);
    const t = parseColour(value);
    if (!t) continue;
    const d = (t[0] - c[0]) ** 2 + (t[1] - c[1]) ** 2 + (t[2] - c[2]) ** 2 + ((t[3] - c[3]) * 255) ** 2;
    // On a tie, suggest the semantic name (an alias) over the raw scale step it points at.
    const alias = value !== v;
    if (d < dist || (d === dist && alias && !bestAlias)) [best, dist, bestAlias] = [name, d, alias];
  }
  return best ? `var(${best}) (${resolved(TOKENS.get(best) ?? "")})` : "a var(--ip-*) colour token";
}

function nearestPx(lit: string, prefix: string): string {
  const px = parseFloat(lit);
  let best = "";
  let dist = Infinity;
  for (const [name, v] of TOKENS) {
    const value = resolved(v);
    if (!name.startsWith(prefix) || !/^[\d.]+px$/.test(value)) continue;
    const d = Math.abs(parseFloat(value) - px);
    if (d < dist) [best, dist] = [name, d];
  }
  return best ? `var(${best}) (${resolved(TOKENS.get(best) ?? "")})` : `a var(${prefix}*) token`;
}

const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/g;
const LENGTH = /-?\d*\.?\d+(?:px|rem|em|pt|%)/g;
const RADIUS_OK = new Set(["0", "0px", "50%", "999px"]);
const FS_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "smaller", "larger"]);

const squash = (v: string) => v.replace(/\s/g, "");

export function violations(decls: Decl[], allow: Allow[] = ALLOW): string[] {
  const out: string[] = [];
  // A comment names one literal in the rule, or the rule's whole value (e.g. a four-corner radius).
  const allowed = (d: Decl, lit: string) =>
    allow.some((a) => a.file === d.file && a.selector === d.selector && literalsOf(a).some((v) => [squash(lit), squash(d.value)].includes(squash(v))));
  const report = (d: Decl, lit: string, fix: string) =>
    out.push(`${d.file}:${d.line}  ${d.selector} { ${d.prop}: ${d.value} }  "${lit}" is a literal; use ${fix}`);

  for (const d of decls) {
    if (d.prop.startsWith("--")) continue; // custom properties are defined in tokens.css; elsewhere they only alias
    for (const m of d.value.matchAll(COLOUR)) if (!allowed(d, m[0])) report(d, m[0], nearestColour(m[0]));

    if (d.prop === "font-size") {
      const v = d.value.replace(/\s*!important$/, "");
      if (!/^var\(--ip-fs-[\w-]+\)$/.test(v) && !FS_KEYWORDS.has(v) && !allowed(d, v)) {
        report(d, v, /\d/.test(v) ? nearestPx(v, "--ip-fs-") : "var(--ip-fs-*)");
      }
    } else if (d.prop === "font") {
      // The shorthand would smuggle a size in. The `/line-height` part is not a font size, so it is dropped.
      for (const m of d.value.replace(/\/\s*[^\s]+/g, " ").matchAll(LENGTH)) if (!allowed(d, m[0])) report(d, m[0], `font-size: ${nearestPx(m[0], "--ip-fs-")}`);
    } else if (/^border(?:-[a-z]+)*-radius$/.test(d.prop)) {
      const rest = d.value.replace(/var\(--ip-radius-[\w-]+\)/g, " ").replace(/\s*!important$/, "");
      for (const m of rest.matchAll(LENGTH)) {
        if (RADIUS_OK.has(m[0]) || allowed(d, m[0])) continue;
        report(d, m[0], nearestPx(m[0], "--ip-radius-"));
      }
    } else if (d.prop === "z-index") {
      // Local stacking inside one component (-1..2) stays literal; anything that layers across components takes the scale.
      const v = d.value.replace(/\s*!important$/, "");
      const tok = /^var\((--ip-z-[\w-]+)\)$/.exec(v)?.[1];
      if (tok) {
        if (!Z_TOKENS.has(tok)) report(d, v, `a token that exists in tokens.css (${[...Z_TOKENS.keys()].join(", ")})`);
      } else if (/^-?\d+$/.test(v) && Number(v) >= -1 && Number(v) <= 2) {
        // allowed
      } else if (!allowed(d, v)) {
        report(d, v, /^-?\d+$/.test(v) ? nearestZ(Number(v)) : "var(--ip-z-*)");
      }
    }
  }
  return out;
}

const FILES = readdirSync(SRC).filter((f) => f.endsWith(".css") && f !== "tokens.css").sort();
const ALL = FILES.flatMap((f) => declarations(f, readFileSync(join(SRC, f), "utf8")));
/** Every `allow-*` comment in the stylesheets, by kind. */
const COMMENTS = FILES.flatMap((f) => allows(f, readFileSync(join(SRC, f), "utf8")));
/** The `allow-literal` comments: each excuses the literal(s) it names, in the rule it sits in. */
export const ALLOW: Allow[] = COMMENTS.filter((a) => a.kind === "literal");

describe("UI CSS stays on tokens.css (#462)", () => {
  it("checks every component stylesheet", () => {
    expect(FILES).toEqual(expect.arrayContaining(["styles.css", "kit.css", "board.css", "diffviewer.css"]));
    expect(ALL.length).toBeGreaterThan(500);
  });

  it("has no colour, font-size or border-radius literals outside tokens.css", () => {
    const found = violations(ALL);
    expect(found, `\n${found.join("\n")}\n\nTake the value from tokens.css (see https://inspa.app/docs/design-system.html).\n`).toEqual([]);
  });

  it("every allow-literal comment still matches a declaration of its rule (no stale exceptions)", () => {
    expect(ALLOW.length).toBeGreaterThan(0);
    const stale = ALLOW.flatMap((a) =>
      literalsOf(a)
        .filter((v) => !ALL.some((d) => d.file === a.file && d.selector === a.selector && squash(d.value).includes(squash(v))))
        .map((v) => `${a.file}:${a.line} ${a.selector} ${v}`),
    );
    expect(stale).toEqual([]);
  });

  it("every allow-literal comment sits in a rule, names its literal and gives a reason", () => {
    const bad = ALLOW.filter((a) => !a.selector || !literalsOf(a).length || allowParts(a.text).reason.length < 10);
    expect(bad.map((a) => `${a.file}:${a.line} allow-literal: ${a.text}  (write: allow-literal: <literal> -- <reason>)`)).toEqual([]);
  });

  it("catches literals and names file, line and the nearest token", () => {
    const css = ".a {\n  color: #123456;\n  font-size: 11.5px;\n}\n.b { border-radius: 7px; background: rgba(47, 91, 255, 0.11); }\n.c { border-radius: 50%; font-size: var(--ip-fs-sm); font: inherit; }\n";
    const found = violations(declarations("fake.css", css));
    expect(found).toHaveLength(4);
    expect(found[0]).toMatch(/^fake\.css:2 .*"#123456".*var\(--ip-/);
    expect(found[1]).toMatch(/^fake\.css:3 .*"11\.5px".*var\(--ip-fs-(xs|sm)\)/);
    expect(found[2]).toMatch(/^fake\.css:5 .*"7px".*var\(--ip-radius-lg\) \(8px\)/);
    expect(found[3]).toMatch(/^fake\.css:5 .*rgba\(47, 91, 255, 0\.11\).*var\(--ip-(selected|accent-soft)\)/);
  });

  it("catches z-index literals above 2 with the nearest --ip-z-* token, and keeps local stacking literal (#1236)", () => {
    const css = ".a { z-index: 50; }\n.b { z-index: 2; }\n.c { z-index: -1; }\n.d { z-index: var(--ip-z-popover); }\n.e {\n  z-index: 999;\n}\n.f { z-index: var(--ip-z-nope); }\n";
    const found = violations(declarations("fake.css", css));
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/^fake\.css:1 .*"50" is a literal; use var\(--ip-z-sheet\) \(50\)/);
    expect(found[1]).toMatch(/^fake\.css:6 .*"999".*var\(--ip-z-fullscreen\)/);
    expect(found[2]).toMatch(/^fake\.css:8 .*--ip-z-nope.*--ip-z-popover/);
  });

  it("the stacking scale is strictly increasing in the documented order (#1236)", () => {
    const order = ["raised", "canvas-overlay", "canvas-panel", "sheet", "fullscreen", "popover", "toast", "tooltip", "present", "max"];
    expect([...Z_TOKENS.keys()]).toEqual(order.map((n) => `--ip-z-${n}`));
    const values = order.map((n) => Z_TOKENS.get(`--ip-z-${n}`) ?? NaN);
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThan(values[i - 1] ?? Infinity);
    expect(Z_TOKENS.get("--ip-z-max")).toBe(2147483647);
  });

  it("an allow-literal comment excuses only the literal it names, in the rule it sits in", () => {
    const css = [
      ".ip-a { background: #fff; /* allow-literal: #fff -- stands in for the user's app */ }",
      ".ip-b {\n  /* allow-literal: #e5484d, rgba(127,127,127,0.15) -- fixed so it reads on any app */\n  color: #e5484d; background: rgba(127, 127, 127, 0.15);\n}",
      ".ip-c { border-radius: 9px 9px 9px 2px; /* allow-literal: 9px 9px 9px 2px -- the pin shape */ }",
      ".ip-other { background: #fff; }",
      ".ip-a2 { background: #fff; color: #000; /* allow-literal: #fff -- stands in for the user's app */ }",
    ].join("\n");
    const found = violations(declarations("fake.css", css), allows("fake.css", css));
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/\.ip-other .*"#fff"/);
    expect(found[1]).toMatch(/\.ip-a2 .*"#000"/);
    // A real allowed literal does not leak into another rule of the same file.
    const real = ALLOW[0]!;
    expect(violations(declarations(real.file, `.ip-other { background: ${literalsOf(real)[0]}; }`))).toHaveLength(1);
  });
});

/**
 * Control heights (#898): in kit.css, a `height` / `min-height` / `max-height` takes only a control
 * token (Ink 24/28/32; the design system's --control-sm / --control / --control-lg 24/30/38 and --row 28, which the
 * Base UI kit uses since #22), `--ip-icon` (16), or a keyword (auto, none, 0, 100%). A px literal or a
 * calc() that lands off the scale fails, naming file:line and the selector.
 */
const HEIGHT_OK = /^(var\(--ip-control-(sm|md|lg)\)|var\(--control(-sm|-lg)?\)|var\(--row\)|var\(--ip-icon\)|auto|none|0|100%)$/;
/**
 * Heights in kit.css that are not controls (popup bounds, scrollbar track) carry an `allow-height` comment in their
 * rule, naming the declaration and the reason: `/* allow-height: max-height: 76vh -- a sheet is bounded by the viewport *\/`.
 */
export const HEIGHT_ALLOW: Allow[] = COMMENTS.filter((a) => a.kind === "height" && a.file === "kit.css");
/** `<prop>: <value>` of one allow-height comment. */
const heightOf = (a: Allow) => {
  const { what } = allowParts(a.text);
  const colon = what.indexOf(":");
  return { prop: what.slice(0, colon).trim(), value: what.slice(colon + 1).trim() };
};
export function heightViolations(decls: Decl[], allow: Allow[] = HEIGHT_ALLOW): string[] {
  const allowed = (d: Decl) => allow.some((a) => a.selector === d.selector && heightOf(a).prop === d.prop && heightOf(a).value === d.value);
  return decls
    .filter((d) => /^(min-|max-)?height$/.test(d.prop) && !HEIGHT_OK.test(d.value.replace(/\s*!important$/, "")) && !allowed(d))
    .map(
      (d) =>
        `${d.file}:${d.line}  ${d.selector} { ${d.prop}: ${d.value} }  off the control scale; use var(--ip-control-sm|md|lg) (24/28/32px)`,
    );
}

describe("kit.css control heights stay on the 24/28/32 scale (#898)", () => {
  it("has no off-scale height literals in kit.css", () => {
    const decls = declarations("kit.css", readFileSync(join(SRC, "kit.css"), "utf8"));
    expect(heightViolations(decls)).toEqual([]);
  });

  it("every allow-height comment still matches a declaration of its kit.css rule and gives a reason (no stale exceptions)", () => {
    const decls = declarations("kit.css", readFileSync(join(SRC, "kit.css"), "utf8"));
    expect(HEIGHT_ALLOW.length).toBeGreaterThan(0);
    const stale = HEIGHT_ALLOW.filter((a) => !decls.some((d) => d.selector === a.selector && d.prop === heightOf(a).prop && d.value === heightOf(a).value));
    expect(stale.map((a) => `kit.css:${a.line} ${a.selector} ${a.text}`)).toEqual([]);
    expect(HEIGHT_ALLOW.filter((a) => allowParts(a.text).reason.length < 10)).toEqual([]);
  });

  it("catches px literals and calc() heights", () => {
    const css = ".a { min-height: 30px; }\n.b { height: calc(var(--ip-control-md) - 6px); }\n.c { height: var(--ip-control-lg); min-height: var(--ip-icon); max-height: none; }\n";
    const found = heightViolations(declarations("kit.css", css));
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^kit\.css:1 \s*\.a .*30px/);
    expect(found[1]).toMatch(/^kit\.css:2 \s*\.b .*calc/);
    // The comment excuses the declaration it names, not another height in the same rule.
    const excused = ".d { max-height: 76vh; min-height: 30px; /* allow-height: max-height: 76vh -- bounded by the viewport */ }";
    const left = heightViolations(declarations("kit.css", excused), allows("kit.css", excused));
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/min-height: 30px/);
  });

  it("control tokens are 24 / 28 / 32px, icon 16px, panels 240 / 264px", () => {
    const tokens = readFileSync(join(SRC, "tokens.css"), "utf8");
    const val = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();
    expect([val("ip-control-sm"), val("ip-control-md"), val("ip-control-lg"), val("ip-icon")]).toEqual(["24px", "28px", "32px", "16px"]);
    expect([val("ip-fs-xs"), val("ip-fs-sm"), val("ip-fs-md")]).toEqual(["11px", "12px", "13px"]);
    for (const lh of ["xs", "sm", "md", "lg"]) expect(val(`ip-lh-${lh}`)).toMatch(/^\d+px$/);
    expect([val("ip-panel-left"), val("ip-panel-right")]).toEqual([`${PANEL_LEFT}px`, `${PANEL_RIGHT}px`]);
    expect(cascadeCss()).toMatch(/body \{[^}]*font-size: var\(--ip-fs-sm\)/);
  });
});

/**
 * Focus guard (#777): every focus style takes one of the two ring tokens, and nothing hides the browser's
 * outline without putting a ring in its place.
 *   - a `:focus-visible` rule that sets `outline` or `box-shadow` uses var(--ip-focus-ring) or var(--ip-focus-ring-inset);
 *   - a `:focus` rule (not `-visible`, not `-within`) may not remove the outline;
 *   - a rule that sets `outline: none` on its own has a `:focus-visible` rule with a ring token for the same class.
 */
const FOCUS_TOKEN = /var\(--ip-focus-ring(?:-inset)?\)/;
/**
 * A rule that may drop the outline with no ring, or style focus without a ring token, carries an `allow-focus` comment
 * with the reason: `.ip-present { outline: none; /* allow-focus: dialog container focused by script, not a tab stop *\/ }`.
 */
export const FOCUS_ALLOW: Allow[] = COMMENTS.filter((a) => a.kind === "focus");

interface Rule {
  file: string;
  selector: string;
  decls: Map<string, string>;
}

function rules(decls: Decl[]): Rule[] {
  const out = new Map<string, Rule>();
  for (const d of decls) {
    const key = `${d.file}\0${d.selector}`;
    const r = out.get(key) ?? { file: d.file, selector: d.selector, decls: new Map<string, string>() };
    r.decls.set(d.prop, d.value);
    out.set(key, r);
  }
  return [...out.values()];
}

export function focusViolations(decls: Decl[], allow: Allow[] = FOCUS_ALLOW): string[] {
  const all = rules(decls);
  const out: string[] = [];
  const hidesOutline = (r: Rule) => /^(none|0)\b/.test(r.decls.get("outline") ?? "") || r.decls.get("outline-style") === "none";
  const allowed = (r: Rule) => allow.some((a) => a.file === r.file && a.selector === r.selector);
  const ringed = all.filter((r) => /:focus-visible/.test(r.selector) && FOCUS_TOKEN.test(r.decls.get("box-shadow") ?? ""));
  for (const r of all) {
    if (allowed(r)) continue;
    const visible = /:focus-visible/.test(r.selector);
    const focus = /:focus(?![-\w])/.test(r.selector);
    if (visible && (r.decls.has("outline") || r.decls.has("box-shadow")) && !FOCUS_TOKEN.test(r.decls.get("box-shadow") ?? "")) {
      out.push(`${r.file}  ${r.selector}  sets a focus style without var(--ip-focus-ring) or var(--ip-focus-ring-inset)`);
    } else if (focus && hidesOutline(r)) {
      out.push(`${r.file}  ${r.selector}  removes the outline on :focus; use :focus-visible with a ring token`);
    } else if (!visible && !focus && hidesOutline(r)) {
      const classes = [...new Set(r.selector.match(/\.ip-[\w-]+/g) ?? [])];
      const missing = classes.filter((c) => !ringed.some((f) => new RegExp(`\\${c}(?![\\w-])`).test(f.selector)));
      if (!classes.length || missing.length) {
        out.push(`${r.file}  ${r.selector}  sets outline: none with no :focus-visible ring for ${missing.join(", ") || "it"}`);
      }
    }
  }
  return out;
}

describe("focus rings use the focus tokens (#777)", () => {
  it("every focus style takes a ring token and no outline is removed without one", () => {
    const found = focusViolations(ALL);
    expect(found, `\n${found.join("\n")}\n`).toEqual([]);
  });

  it("covers far more than the 11 :focus-visible rules there were before", () => {
    const ringed = rules(ALL).filter((r) => /:focus-visible/.test(r.selector) && FOCUS_TOKEN.test(r.decls.get("box-shadow") ?? ""));
    expect(ringed.length).toBeGreaterThanOrEqual(14);
  });

  it("every allow-focus comment sits in a rule that needs it and gives a reason (no stale exceptions)", () => {
    expect(FOCUS_ALLOW.length).toBeGreaterThan(0);
    // Without the comments, each commented rule is reported: a comment on a rule that passes anyway is stale.
    const unexcused = focusViolations(ALL, []);
    const stale = FOCUS_ALLOW.filter((a) => !unexcused.some((v) => v.startsWith(`${a.file}  ${a.selector}  `)));
    expect(stale.map((a) => `${a.file}:${a.line} ${a.selector}`)).toEqual([]);
    expect(FOCUS_ALLOW.filter((a) => a.text.length < 10).map((a) => `${a.file}:${a.line} allow-focus needs a reason`)).toEqual([]);
  });

  it("catches a bare outline ring, an outline removed on :focus, and outline: none with no ring", () => {
    const css = ".a:focus-visible { outline: 2px solid var(--ip-accent); }\n.b:focus { outline: none; }\n.ip-c { outline: none; }\n.ip-d { outline: none; }\n.ip-d:focus-visible { box-shadow: var(--ip-focus-ring-inset); }\n";
    const found = focusViolations(declarations("fake.css", css));
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/\.a:focus-visible/);
    expect(found[1]).toMatch(/\.b:focus /);
    expect(found[2]).toMatch(/\.ip-c .*\.ip-c/);
    // The comment excuses its own rule only.
    const excused = ".ip-e { outline: none; /* allow-focus: container focused by script, not a tab stop */ }\n.ip-f { outline: none; }\n";
    const left = focusViolations(declarations("fake.css", excused), allows("fake.css", excused));
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/\.ip-f /);
  });
});
