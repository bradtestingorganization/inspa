// Kit craft follow-ups carried on #563: the blast radius strip's own style and the crit deck's slide rows.
// e2e/kit-shell-rows.spec.ts measures them in Chromium; this pins the rules so a stylesheet tidy can't drop them.
import { describe, expect, it } from "vitest";
import { readCss } from "../test/css.js";

const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} has a rule`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

describe("blast radius strip (.ip-blast, #233 follow-up)", () => {
  const css = readCss("changes.css");
  const scope = ":is(.ip-blast, .ip-quick-section > .ip-shots)";

  it("a thumbnail that focuses a screen gets a pointer, not Changes' zoom-in", () => {
    expect(rule(css, `${scope} :is(button.ip-blast-shot, button.ip-shot-btn)`)).toMatch(/cursor:\s*pointer/);
    expect(rule(css, `${scope} :is(button.ip-blast-shot, button.ip-shot-btn):disabled`)).toMatch(/cursor:\s*default/);
  });

  it("a view-only thumbnail gets the default cursor and is positioned for its hit line, with no inline style", () => {
    expect(rule(css, `${scope} :is(div.ip-blast-shot, div.ip-shot-btn)`)).toMatch(/cursor:\s*default/);
    expect(rule(css, `${scope} :is(.ip-blast-shot, .ip-shot-btn)`)).toMatch(/position:\s*relative/);
  });

  it("the focus ring applies outside History", () => {
    expect(rule(css, `${scope} :is(.ip-blast-shot, .ip-shot-btn):focus-visible`)).toMatch(/box-shadow:\s*var\(--ip-focus-ring\)/);
  });

  it("names the hit line, so BlastRadiusStrip's inline HIT style can go", () => {
    const hit = rule(css, ".ip-blast-hit");
    for (const decl of [/position:\s*absolute/, /inset:\s*0/, /pointer-events:\s*none/, /var\(--note\)/]) expect(hit).toMatch(decl);
  });
});

describe("crit deck slide rows (.ip-crit, from QA on #332)", () => {
  const css = readCss("handoff-sheet.css");

  it("every row is one grid: label, up, down, then the feedback field, on one centre line", () => {
    const row = rule(css, ".ip-crit .ip-sheet-step");
    expect(row).toMatch(/display:\s*grid/);
    expect(row).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto auto minmax\(0, 1\.4fr\)/);
    expect(row).toMatch(/align-items:\s*center/);
    expect(rule(css, ".ip-crit .ip-sheet-step > label")).toMatch(/align-items:\s*center/);
    expect(rule(css, '.ip-crit .ip-sheet-step > input:not([type="checkbox"])')).toMatch(/width:\s*100%/);
  });
});
