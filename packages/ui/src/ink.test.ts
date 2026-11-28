// Ink guards (#1336): the three rules of the look, held by tests.
//   - blue means selected: the accent is not a fill outside a short list of selection rules, and its use may only shrink
//   - no bevels: the bevel and field-shade tokens are gone
//   - the spark and the other Y2K pieces live in the stylesheets ink.css was split into (#26) and take their colours from tokens
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { allowParts, allowsIn, INK_AREAS } from "./test/css.js";

const SRC = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const CSS = readdirSync(SRC).filter((f) => f.endsWith(".css"));

/**
 * How many times each stylesheet may mention the accent as a colour: the count in the file's own
 * `/* allow-accent: <count> *\/` comment, written outside every rule (no comment means none). Lower the number when you
 * remove a use; never raise one. The count lives in the stylesheet, so there is no shared list to edit.
 */
const ACCENT_COMMENTS = allowsIn(CSS, "accent");
export const ACCENT_BASELINE: Record<string, number> = Object.fromEntries(ACCENT_COMMENTS.map((a) => [a.file, Number(allowParts(a.text).what)]));

describe("Ink (#1324)", () => {
  it("no stylesheet uses a bevel or the field shade", () => {
    for (const f of CSS) expect(read(f), f).not.toMatch(/--ip-bevel|--ip-field-shade/);
  });

  it("the accent is used no more than the baseline in every stylesheet (blue means selected)", () => {
    for (const f of CSS) {
      if (f === "tokens.css" || f === "theme-force.css") continue; // theme-force.css is generated from tokens.css (theme-force.test.ts)
      const n = (read(f).match(/var\(--ip-accent\)/g) ?? []).length;
      expect(n, `${f} uses var(--ip-accent) ${n} times; the baseline is ${ACCENT_BASELINE[f] ?? 0}. Blue is for selection only.`).toBeLessThanOrEqual(ACCENT_BASELINE[f] ?? 0);
    }
  });

  it("every allow-accent comment is the file's only one, outside every rule, and a whole count", () => {
    expect(ACCENT_COMMENTS.length).toBeGreaterThan(0);
    for (const a of ACCENT_COMMENTS) {
      expect(a.selector, `${a.file}:${a.line} allow-accent goes outside every rule`).toBe("");
      expect(allowParts(a.text).what, `${a.file}:${a.line} allow-accent: <count>`).toMatch(/^[1-9]\d*$/);
      expect(ACCENT_COMMENTS.filter((b) => b.file === a.file), `${a.file} has more than one allow-accent`).toHaveLength(1);
    }
  });

  it("the only accent fill in the kit and ink.css's areas is the active tool and the marquee (the live mark's blue is its art's selection frame, #133)", () => {
    const fills = [...INK_AREAS.map(read).join("\n").matchAll(/([^{}]+)\{[^{}]*background(?:-color)?:\s*var\(--ip-accent\)[^{}]*\}/g)].map((m) => m[1]!.trim().replace(/\s+/g, " "));
    for (const sel of fills) expect(sel).toMatch(/\.ip-tools/);
    expect(read("live-mark.css")).not.toMatch(/--ip-accent/);
    expect(read("kit.css")).not.toMatch(/background(-color)?:\s*var\(--ip-accent(-hover)?\)/);
  });

  it("the spark, the live mark and the Y2K kit take every colour from tokens", () => {
    for (const f of INK_AREAS) expect(read(f), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });

  it("the spark and the stepped pieces stand still under reduced motion", () => {
    for (const f of INK_AREAS) {
      const outside = read(f).replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "");
      expect(outside, f).not.toMatch(/animation:/);
    }
  });

  it("the live mark's spiral turns linearly once per 2.4 s while busy, the spark's comet laps in 1.6 s, linear (POL-Motion › Agent working, #133, #201)", () => {
    const live = read("live-mark.css");
    expect(live).toMatch(/\.ip-live\[data-state="busy"\]::after \{ animation: ip-wind 2\.4s linear infinite; \}/);
    expect(live).toMatch(/@keyframes ip-wind \{ to \{ transform: rotate\(360deg\); \} \}/);
    // Only the spiral moves: the frame (::before) never animates.
    expect(live).not.toMatch(/::before[^{}]*\{[^{}]*animation/);
    const css = read("spark.css");
    expect(css).toMatch(/\.ip-spark::after[^{}]*\{ animation: ip-comet 1\.6s linear infinite; \}/);
    // The kit's comet on the held element (in the app frame) laps at the same 1.6 s.
    expect(readFileSync(join(SRC, "../../kit/canvas.css"), "utf8")).toMatch(/\.k-agent::before \{ animation: k-comet 1\.6s linear infinite; \}/);
    // One comet: no second, older orbit left to fight it.
    for (const f of INK_AREAS) expect(read(f), f).not.toMatch(/ip-orbit|--dur-orbit/);
  });

  it("nothing the agent is doing is a progress bar, a dither or a spinner (Ink v8)", () => {
    for (const f of CSS) expect(read(f), f).not.toMatch(/\.ip-progress\b|\.ip-dither\b|ip-pixel-spin|loader\.svg/);
  });

  it("the failed live mark's spiral is --ip-danger, and never moves (#1508, #133)", () => {
    const css = read("live-mark.css");
    expect(css).toMatch(/\.ip-live\[data-state="error"\]::after \{ background: var\(--ip-danger\); \}/);
    const moving = [...INK_AREAS.map(read).join("\n").matchAll(/([^{}]+)\{[^{}]*animation:[^{}]*\}/g)].map((m) => m[1]!);
    expect(moving.length).toBeGreaterThan(0);
    for (const sel of moving) expect(sel).not.toMatch(/data-state="error"/);
  });

  it("the failed live mark differs from warn by shape in forced colours (#1508)", () => {
    const fc = read("forced-colors.css");
    const rule = (sel: string) => fc.match(new RegExp(`\\n\\s*${sel.replace(/[.[\]()*"]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(".ip-live::before")).toMatch(/forced-color-adjust: none; background: CanvasText;[\s\S]*mask: url\("\.\/assets\/live-mark\/frame\.svg"\)/);
    expect(rule(".ip-live::after")).toMatch(/forced-color-adjust: none/);
    // The spiral is CanvasText (over warn's colour) and Highlight while busy (over the spark gradient): each rule ties
    // with live-mark.css's in specificity and comes later.
    expect(rule('.ip-live:not([data-state="busy"])::after')).toMatch(/background: CanvasText/);
    expect(rule('.ip-live[data-state="busy"]::after')).toMatch(/background: Highlight/);
    // Warn keeps the frame and the spiral; failed is one solid CanvasText square.
    expect(rule('.ip-live[data-state="error"]::after')).toMatch(/inset: 0;.*background: CanvasText/);
    expect(fc).not.toMatch(/\.ip-live\[data-state="warn"\]/);
  });

  it("the banner is one pattern: three kinds, four parts, tokens only (#1508)", () => {
    const rules = [...read("banner.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.trim(), body: m[2]! })).filter((r) => r.sel.includes(".ip-banner"));
    const sels = rules.map((r) => r.sel);
    for (const part of [".ip-banner", ".ip-banner-icon", ".ip-banner-text", ".ip-banner-action", ".ip-banner-close"]) expect(sels, part).toContain(part);
    const body = (sel: string) => rules.find((r) => r.sel === sel)?.body ?? "";
    // info is the base (neutral fill); error and warn tint the ground and the icon. The text stays --ip-text.
    expect(body(".ip-banner")).toMatch(/color: var\(--ip-text\); background: var\(--ip-fill\)/);
    expect(body('.ip-banner[data-kind="error"]')).toMatch(/background: var\(--ip-danger-soft\)/);
    expect(body('.ip-banner[data-kind="warn"]')).toMatch(/background: var\(--ip-warn-soft\)/);
    expect(body('.ip-banner[data-kind="error"] > .ip-banner-icon')).toMatch(/color: var\(--ip-danger\)/);
    expect(body('.ip-banner[data-kind="warn"] > .ip-banner-icon')).toMatch(/color: var\(--ip-warn\)/);
    expect(body(".ip-banner-text")).toMatch(/text-overflow: ellipsis; white-space: nowrap/);
    for (const r of rules) {
      expect(r.body, r.sel).not.toMatch(/\d+px|#[0-9a-fA-F]{3,8}\b|rgba?\(|var\(--ip-accent|animation|transition/);
      for (const v of r.body.match(/var\(--[a-z0-9-]+\)/g) ?? []) expect(v, r.sel).toMatch(/^var\(--ip-/);
    }
  });
});
