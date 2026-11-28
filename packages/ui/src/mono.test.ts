/**
 * Mono guard (#1150, Revamp #894): the monospace face is for code, file paths, token names,
 * CSS values/units, keyboard shortcuts and diffs only. Everything else in the chrome
 * (headings, layer names, breadcrumbs, status text, numbers) uses --ip-font, so Inspa
 * reads as a design tool, not a dev tool.
 *
 * Reads every packages/ui/src/*.css (found, not listed: a new stylesheet is guarded the day it is added) and fails
 * when a rule uses var(--ip-mono) (in font-family or the font shorthand) without saying which of those it shows,
 * in an `allow-mono` comment inside the rule:
 *
 *   .ip-page-path { font-family: var(--ip-mono); /* allow-mono: path *\/ }
 *   .ip-chip { font-family: var(--ip-mono); /* allow-mono: code -- selection chip: `<Component> file:line` *\/ }
 *
 * The comment lives in your own stylesheet: there is no list in this file to edit. One on a rule that no longer
 * uses mono fails, so they cannot go stale.
 */
import { describe, expect, it } from "vitest";
import { allowParts, allows, allowsIn, type Allow, guardedCss, readCss } from "./test/css.js";

/** Stylesheets this guard has never read, each with why. Only ever shrinks; a new stylesheet is not added here. */
const NOT_GUARDED: Record<string, string> = {
  "kit.css": "outside this guard since it landed (#1150): one rule sets mono on the value inputs; not yet reviewed against the rule",
  "canvas-chrome.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the frame header's screen name; not yet reviewed against the rule",
  "composer.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the direct-write chip's change; not yet reviewed against the rule",
  "design-check.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the check rows' code and where; not yet reviewed against the rule",
  "design-tab.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the Design tab's selection label; not yet reviewed against the rule",
  "live-mark.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the dev server URL in the status popover; not yet reviewed against the rule",
  "omnibar.css": "moved from ink.css (#26), outside this guard since it landed (#1150): a chip's detail; not yet reviewed against the rule",
  "option-tiles.css": "moved from ink.css (#26), outside this guard since it landed (#1150): an option tile's chip; not yet reviewed against the rule",
  "plan-list.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the plan's file names; not yet reviewed against the rule",
  "tickets.css": "moved from ink.css (#26), outside this guard since it landed (#1150): a ticket's findings; not yet reviewed against the rule",
  "y2k.css": "moved from ink.css (#26), outside this guard since it landed (#1150): the sticker; not yet reviewed against the rule",
  "diffviewer.css": "outside this guard since it landed (#1150): the diff viewer is mono by nature (diff lines, totals, file names)",
};
const FILES = guardedCss(NOT_GUARDED);

/**
 * What a mono rule may show:
 *   code   <code> inside prose, component names, props, selectors, snippets
 *   path   file paths, routes, URLs, branch names
 *   token  token names
 *   value  CSS values and units typed or shown as values
 *   kbd    keyboard shortcuts (.ip-kbd itself uses --ip-font-pixel, #743, so it needs no comment)
 *   diff   diffs
 */
const WHY = ["code", "path", "token", "value", "kbd", "diff"];

/** The `allow-mono: <why>[ -- <note>]` comments, each on the rule it excuses. */
export const ALLOW: Allow[] = allowsIn(FILES, "mono");

interface Hit {
  file: string;
  line: number;
  selector: string;
}

/** Every declaration using var(--ip-mono), with its line and innermost selector. Comments are blanked. */
export function monoUses(file: string, css: string): Hit[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const out: Hit[] = [];
  const stack: string[] = [];
  let buf = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "{" && ch !== "}" && ch !== ";") {
      buf += ch;
      continue;
    }
    const body = buf.trim();
    if (ch === "{") stack.push(body.replace(/\s+/g, " "));
    else {
      if (/^font(-family)?\s*:/i.test(body) && body.includes("--ip-mono") && stack.length) {
        const line = text.slice(0, start + buf.length - buf.trimStart().length).split("\n").length;
        out.push({ file, line, selector: stack[stack.length - 1] ?? "" });
      }
      if (ch === "}") stack.pop();
    }
    buf = "";
    start = i + 1;
  }
  return out;
}

const hits = FILES.flatMap((f) => monoUses(f, readCss(f)));

/** Mono uses whose rule has no `allow-mono` comment. */
function unexcused(found: Hit[], allow: Allow[]): string[] {
  return found
    .filter((h) => !allow.some((a) => a.file === h.file && a.selector === h.selector))
    .map((h) => `${h.file}:${h.line}  ${h.selector} uses var(--ip-mono); use var(--ip-font), or if it shows ${WHY.join("/")} say so in the rule: /* allow-mono: <which> */`);
}

describe("mono only for code, paths, tokens, values, shortcuts and diffs (#1150)", () => {
  it("finds the mono rules it guards, in every stylesheet it is not told to skip", () => {
    expect(hits.length).toBeGreaterThan(20);
    expect(FILES).toEqual(expect.arrayContaining(["board.css", "popovers.css", "tokens-panel.css"]));
    for (const f of Object.keys(NOT_GUARDED)) expect(FILES).not.toContain(f);
  });

  it("no rule uses --ip-mono without an allow-mono comment", () => {
    expect(unexcused(hits, ALLOW)).toEqual([]);
  });

  it("every allow-mono comment is on a rule that still uses mono, and says what it shows", () => {
    expect(ALLOW.length).toBeGreaterThan(20);
    const stale = ALLOW.filter((a) => !hits.some((h) => h.file === a.file && h.selector === a.selector)).map((a) => `${a.file}:${a.line} ${a.selector}`);
    expect(stale).toEqual([]);
    const vague = ALLOW.filter((a) => !WHY.includes(allowParts(a.text).what)).map((a) => `${a.file}:${a.line} allow-mono: ${a.text}  (one of ${WHY.join(", ")})`);
    expect(vague).toEqual([]);
  });

  it("catches a non-code selector that uses mono", () => {
    const fake = monoUses("styles.css", ".ip-tokens-group h3 {\n  margin: 0; font-family: var(--ip-mono);\n}\n.ip-crumb { font: 500 var(--ip-fs-xs)/18px var(--ip-mono); }");
    expect(fake.map((h) => [h.selector, h.line])).toEqual([
      [".ip-tokens-group h3", 2],
      [".ip-crumb", 4],
    ]);
    expect(unexcused(fake, ALLOW)).toHaveLength(2);
  });

  it("an allow-mono comment excuses its own rule only", () => {
    const css = ".ip-a { font-family: var(--ip-mono); /* allow-mono: path */ }\n.ip-b { font-family: var(--ip-mono); }\n.ip-c {\n  /* allow-mono: code -- prop signatures */\n  font: 500 var(--ip-fs-xs)/18px var(--ip-mono);\n}";
    const left = unexcused(monoUses("fake.css", css), allows("fake.css", css));
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/^fake\.css:2 {2}\.ip-b /);
  });
});
