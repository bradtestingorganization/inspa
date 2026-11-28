/**
 * 4px grid guard (#1156, for the #910 alignment audit in the Revamp #894).
 * Parses every packages/ui/src/*.css (found, not listed: a new stylesheet is guarded the day it is added) and fails on any px literal in a spacing or box
 * property (padding*, margin*, gap*, inset*, top/right/bottom/left, width/height and their min-/max-) that is
 * not a multiple of 4. 0, 1px and 2px are allowed (hairlines). Values written as var(--ip-*) are not literals.
 *
 * The rules that were off-grid when the guard landed (195 literals in 149 rules: 148 rules in styles.css, 1 in
 * kit.css; board.css and diffviewer.css were fixed in the same PR) each carry how many they had, in an
 * `allow-off-grid` comment inside the rule:
 *
 *   .ip-cmpbar-slider { display: flex; align-items: center; gap: 6px; /* allow-off-grid: 1 *\/ }
 *
 * A rule may never get more than its count, and a rule with no comment may have none. The comment is a record of
 * debt, not a way to add more: when you fix a rule, lower or delete its comment in the same line (the "baseline is
 * not stale" test only warns). #910 works them down to none. BASELINE below is read from those comments, so there
 * is no list in this file to edit.
 */
import { describe, expect, it } from "vitest";
import { allowParts, allows, allowsIn, type Allow, guardedCss, readCss } from "./test/css.js";

/** Stylesheets this guard has never read, each with why. Only ever shrinks; a new stylesheet is not added here. */
export const NOT_GUARDED: Record<string, string> = {
  "breadcrumb.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "canvas-outline.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "design-check.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "handoff-sheet.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "layers-find.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "pending.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "sessions.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
  "spark.css": "moved from ink.css (#26), outside this guard since it landed (#1156): its off-grid literals are not on the #910 baseline",
};
export const FILES = guardedCss(NOT_GUARDED);

/** `file|selector` -> the count its `allow-off-grid: <count>` comments give (summed when a selector has several). */
export function baselineOf(comments: Allow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of comments) out[`${a.file}|${a.selector}`] = (out[`${a.file}|${a.selector}`] ?? 0) + Number(allowParts(a.text).what);
  return out;
}

const COMMENTS = allowsIn(FILES, "off-grid");
/** `file|selector` -> number of off-grid px literals in that rule when the guard landed. */
export const BASELINE: Record<string, number> = baselineOf(COMMENTS);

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
      const lead = buf.length - buf.trimStart().length;
      const line = text.slice(0, start + lead).split("\n").length;
      const body = buf.trim();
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

/** The properties the grid applies to. */
export const GRID_PROP =
  /^(?:padding|margin|scroll-padding|scroll-margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$|^(?:row-|column-)?gap$|^inset(?:-(?:inline|block)(?:-(?:start|end))?)?$|^(?:top|right|bottom|left)$|^(?:min-|max-)?(?:width|height|inline-size|block-size)$/;
const PX = /(-?\d*\.?\d+)px\b/g;
const HAIRLINE = new Set([0, 1, 2]);

export interface Offender {
  key: string;
  where: string;
}

/** Every off-grid px literal in a grid property, one entry per literal. */
export function offGrid(decls: Decl[]): Offender[] {
  const out: Offender[] = [];
  for (const d of decls) {
    if (d.prop.startsWith("--") || !GRID_PROP.test(d.prop)) continue;
    for (const m of d.value.matchAll(PX)) {
      const n = Math.abs(parseFloat(m[1] ?? "0"));
      if (HAIRLINE.has(n) || n % 4 === 0) continue;
      const near = Math.max(4, Math.round(n / 4) * 4);
      out.push({ key: `${d.file}|${d.selector}`, where: `${d.file}:${d.line}  ${d.selector} { ${d.prop}: ${d.value} }  "${m[0]}" is off the 4px grid (nearest ${near}px)` });
    }
  }
  return out;
}

/** Offenders beyond what BASELINE allows for their rule. */
export function violations(found: Offender[], baseline: Record<string, number> = BASELINE): string[] {
  const byKey = new Map<string, Offender[]>();
  for (const o of found) byKey.set(o.key, [...(byKey.get(o.key) ?? []), o]);
  const out: string[] = [];
  for (const [key, list] of byKey) {
    const allowed = baseline[key] ?? 0;
    if (list.length > allowed) out.push(...list.map((o) => `${o.where}  [rule has ${list.length}, baseline ${allowed}]`));
  }
  return out;
}

const ALL = FILES.flatMap((f) => declarations(f, readCss(f)));
const FOUND = offGrid(ALL);

describe("UI CSS stays on the 4px grid (#1156)", () => {
  it("parses every stylesheet it is not told to skip", () => {
    expect(FILES).toEqual(expect.arrayContaining(["kit.css", "board.css", "diffviewer.css", "popovers.css", "canvas-home.css"]));
    for (const f of Object.keys(NOT_GUARDED)) expect(FILES).not.toContain(f);
    expect(ALL.length).toBeGreaterThan(500);
  });

  it("no off-grid px literal beyond the baseline", () => {
    const found = violations(FOUND);
    expect(found, `\n${found.join("\n")}\n\nUse a multiple of 4 (or var(--ip-space-*)); 1px/2px hairlines are fine.\n`).toEqual([]);
  });

  it("baseline is not stale (warns only, so parallel revamp fixes do not break on merge order)", () => {
    const counts = new Map<string, number>();
    for (const o of FOUND) counts.set(o.key, (counts.get(o.key) ?? 0) + 1);
    const stale = Object.entries(BASELINE).filter(([k, n]) => (counts.get(k) ?? 0) < n);
    if (stale.length) console.warn(`grid4 baseline can be lowered (#910):\n${stale.map(([k, n]) => `  ${k}: ${n} -> ${counts.get(k) ?? 0}`).join("\n")}`);
    expect(Object.keys(BASELINE).every((k) => FILES.includes(k.split("|")[0] ?? ""))).toBe(true);
  });

  it("every allow-off-grid comment sits in a rule and gives a whole count", () => {
    expect(COMMENTS.length).toBeGreaterThan(50);
    const bad = COMMENTS.filter((a) => !a.selector || !/^[1-9]\d*$/.test(allowParts(a.text).what));
    expect(bad.map((a) => `${a.file}:${a.line} allow-off-grid: ${a.text}  (write: allow-off-grid: <count>, inside the rule)`)).toEqual([]);
  });

  it("an allow-off-grid comment allows its own rule its count and no more", () => {
    const css = ".ip-a { gap: 6px; /* allow-off-grid: 1 */ }\n.ip-b { gap: 6px; }\n.ip-c { padding: 6px 10px; margin: 3px; /* allow-off-grid: 2 */ }\n";
    const found = violations(offGrid(declarations("fake.css", css)), baselineOf(allows("fake.css", css).filter((a) => a.kind === "off-grid")));
    expect(found).toHaveLength(4);
    expect(found[0]).toMatch(/\.ip-b .*"6px".*\[rule has 1, baseline 0\]/);
    expect(found.slice(1).every((f) => /\.ip-c .*\[rule has 3, baseline 2\]/.test(f))).toBe(true);
  });

  it("catches padding: 7px in any rule, names file:line and the nearest step", () => {
    const css = ".a {\n  color: red;\n  padding: 7px;\n}\n.b { margin: 0 2px 1px 8px; gap: 12px; width: calc(100% - 10px); }\n.c { top: -3px; border-width: 3px; --ip-x: 5px; }\n";
    const found = violations(offGrid(declarations("fake.css", css)));
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/^fake\.css:3 .*\.a .*"7px".*nearest 8px/);
    expect(found[1]).toMatch(/^fake\.css:5 .*"10px".*nearest 12px/);
    expect(found[2]).toMatch(/^fake\.css:6 .*"-3px".*nearest 4px/);
  });

  it("adding padding: 7px to a real rule fails, even a baselined one", () => {
    for (const f of FILES) {
      const css = `${readCss(f)}\n.ip-grid4-probe { padding: 7px; }\n`;
      const found = violations(offGrid(declarations(f, css)));
      expect(found.join("\n")).toMatch(/\.ip-grid4-probe .*"7px"/);
    }
    const [key, n] = Object.entries(BASELINE)[0] ?? ["styles.css|.x", 0];
    const extra = Array.from({ length: n + 1 }, () => ({ key, where: key }));
    expect(violations(extra)).toHaveLength(n + 1);
  });
});
