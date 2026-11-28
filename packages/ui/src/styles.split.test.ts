/**
 * styles.css split (Revamp #894): styles.css was one global sheet where every feature owned a comment-delimited
 * block, and the file every UI PR collided on. Its sections moved, verbatim, into one stylesheet per area:
 *   step 1 (#1240)  canvas-home.css, notes.css, tokens-panel.css
 *   step 2 (#1310)  every remaining section, base.css to token-impact.css. styles.css is now only @import lines.
 *
 * What this file holds on to:
 *
 * - The move was verbatim. For each split stylesheet, __fixtures__/styles.split/<file>.json records the rules
 *   (selector + declarations, in order) of the section it came from, taken from main before the move. The stylesheet
 *   must hold exactly those rules, in that order. The proof is per file and retires per file: the first time you
 *   deliberately change that stylesheet's rules, delete its <file>.json in the same PR (do not rewrite it to match:
 *   it records what main had, and once the move is merged it has done its job). No other area's file is touched.
 *
 * - Nothing was reordered across a file boundary. The cascade between files is the order of the @import lines, so
 *   that order is pinned (ORDER below): the lines that exist may not move, and a new area's line goes after them.
 *   Step 2's files sit after every older import because their rules always came after every import. A new area
 *   does not edit ORDER.
 *
 * - Step 1 moved its three files ahead of rules they used to sit among (CSS only honours @import before every
 *   rule). That is invisible only while no rule that loads after them would override a moved rule it used to lose
 *   to: same specificity, same element (last compound's class), same property, different value. The cascade test
 *   checks exactly that against every stylesheet imported after forced-colors.css, old and new.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cssFiles, INK_AREAS, readCss, SRC, styleImports } from "./test/css.js";

/** Step 1's files (#1240): they load ahead of the rules they used to sit among. */
export const SPLIT_FILES = ["canvas-home.css", "notes.css", "tokens-panel.css"] as const;

/**
 * The @import lines of styles.css when the split finished, in cascade order. These may not move relative to each
 * other. A new area is NOT added here: its line goes after all of these, and the test accepts it.
 */
export const ORDER = [
  "tokens.css", "kit.css", "motion.css", "skeleton.css", "pixel.css", "native.css",
  "canvas-home.css", "notes.css", "tokens-panel.css",
  // ink.css, split by area where it was (#26): its rules verbatim, in a cascade order that changes no element's style.
  ...INK_AREAS,
  "popovers.css", "forced-colors.css",
  // Step 2 (#1310): styles.css's own rules, in the order its sections had.
  "base.css", "topbar.css", "canvas.css", "prompt.css", "edit-result.css", "panels.css", "tokens-list.css", "setup.css",
  "inspector.css", "compare.css", "components.css", "library.css", "history.css", "layers.css", "handoff.css",
  "component-view.css", "thread.css", "instance-props.css", "scope-preview.css", "palette.css", "attachments.css",
  "pages.css", "asset-drop.css", "viewmore.css", "handoff-check.css", "mock-overlay.css", "selection-colours.css",
  "settings.css", "token-previews.css", "tidy.css", "draw.css", "token-impact.css",
];

const FIXTURES = join(SRC, "__fixtures__", "styles.split");
/** The stylesheets whose verbatim move is still on record (a file whose rules were changed since has none). */
const PROVEN = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".css.json"))
  .map((f) => f.slice(0, -".json".length))
  .sort();
const fixture = (f: string) => JSON.parse(readFileSync(join(FIXTURES, `${f}.json`), "utf8")) as { source: string; rules: Rule[] };

type Rule = [selector: string, declarations: string[]];

/** Flat rules (no at-rule blocks) as [selector, declarations], comments dropped, whitespace squashed. */
export function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import[^;]*;/g, "");
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [
    m[1]!.trim().replace(/\s+/g, " "),
    m[2]!
      .split(";")
      .map((d) => d.trim().replace(/\s+/g, " "))
      .filter(Boolean),
  ]);
}

/** [ids, classes/attributes/pseudo-classes, types] for one selector (no :is/:where weighting needed here). */
export function specificity(sel: string): string {
  const s = sel.replace(/::[\w-]+/g, " ");
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length;
  const types = (s.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
  return `${ids},${cls},${types}`;
}

/** The last compound's classes: the element a selector styles. */
const target = (sel: string): string[] => sel.replace(/\([^)]*\)/g, "").split(/[\s>+~]+/).pop()!.match(/\.[\w-]+/g) ?? [];

const decls = (body: string[]) => new Map(body.map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));

describe("styles.css is a list of imports (#1310)", () => {
  const styles = readCss("styles.css");
  const imports = styleImports();

  it("holds only comments and one @import per line: no rule, nothing else", () => {
    const lines = styles
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    for (const l of lines) expect(l).toMatch(/^@import "\.\/[\w.-]+\.css";$/);
    expect(lines).toHaveLength(imports.length);
    expect(rules(styles)).toEqual([]);
  });

  it("is merged with the union driver, which is only safe because it is a list of lines", () => {
    const attrs = readFileSync(join(SRC, "..", "..", "..", ".gitattributes"), "utf8");
    expect(attrs).toMatch(/^packages\/ui\/src\/styles\.css merge=union$/m);
    expect(styles.slice(0, styles.indexOf("*/"))).toMatch(/merge=union/);
  });

  it("says at the top that a new area is its own file and one @import line at the end", () => {
    expect(styles.slice(0, 200)).toMatch(/New areas go in their own file/);
    expect(styles.slice(0, styles.indexOf("*/"))).toMatch(/ONE `@import "\.\/<area>\.css";` line at the END/);
  });

  it("imports each stylesheet once, and each one exists", () => {
    expect(new Set(imports).size, "a stylesheet is imported twice").toBe(imports.length);
    for (const f of imports) expect(cssFiles(), f).toContain(f);
  });

  it("keeps the pinned lines in their order, with any new area after them (the order is the cascade)", () => {
    expect(imports.slice(0, ORDER.length), "an existing @import line moved, went missing, or a new one was put above it").toEqual(ORDER);
  });

  it("no stylesheet but styles.css imports another of ours, except the two stand-alone sheets their tokens and kit", () => {
    // board.css and diffviewer.css are imported by their own components and bring tokens.css (and kit.css) with them.
    const nested = cssFiles()
      .filter((f) => f !== "styles.css")
      .flatMap((f) => [...readCss(f).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/@import\s+"\.\/([^"]+)";/g)].map((m) => `${f} -> ${m[1]}`));
    expect(nested.sort()).toEqual(["board.css -> kit.css", "board.css -> tokens.css", "diffviewer.css -> tokens.css"]);
  });

  it("every stylesheet is loaded: from styles.css, or by a component's own import", () => {
    const source = (dir: string): string[] =>
      readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? source(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
      );
    const byComponent = new Set(source("").flatMap((f) => [...readFileSync(join(SRC, f), "utf8").matchAll(/^import "(?:\.\.?\/)+([\w.-]+\.css)";/gm)].map((m) => m[1]!)));
    const orphans = cssFiles().filter((f) => !imports.includes(f) && !byComponent.has(f));
    expect(orphans, 'not loaded anywhere: add `@import "./<file>";` at the end of styles.css').toEqual([]);
    expect(byComponent.has("styles.css")).toBe(true);
  });
});

describe("styles.css split: the move was verbatim (#1240, #1310)", () => {
  it("has the move of every step 1 and step 2 stylesheet on record, or says which were deliberately changed since", () => {
    // 3 files from step 1 and 32 from step 2. A file drops off this list when its <file>.json is deleted (see the header).
    const moved = [...SPLIT_FILES, ...ORDER.slice(ORDER.indexOf("base.css"))];
    expect(moved).toHaveLength(35);
    for (const f of PROVEN) expect(moved, `${f}.json is not the record of a split stylesheet`).toContain(f);
    for (const f of PROVEN) expect(existsSync(join(SRC, f)), `${f} is gone: delete __fixtures__/styles.split/${f}.json`).toBe(true);
  });

  it.each(PROVEN)("%s opens with a header comment naming its area", (f) => {
    expect(readCss(f)).toMatch(/^\/\* [A-Z][\w ]+ \(split from styles\.css, #(1240|1310)\)/);
  });

  it.each(PROVEN)("%s holds exactly the pre-split rules, in order", (f) => {
    expect(
      rules(readCss(f)),
      `${f} no longer matches what main had before the split. If you changed its rules on purpose, delete __fixtures__/styles.split/${f}.json in this PR (do not edit it).`,
    ).toEqual(fixture(f).rules);
  });

  it("the step 2 stylesheets on record, in import order, are main's rules in main's order", () => {
    // Per-file equality plus the pinned import order: together, no rule was lost, changed or moved past another.
    const step2 = ORDER.slice(ORDER.indexOf("base.css")).filter((f) => PROVEN.includes(f));
    for (const f of step2) expect(fixture(f).source).toMatch(/^origin\/main [0-9a-f]{8} product\/packages\/ui\/src\/styles\.css, lines \d+-\d+$/);
    const spans = step2.map((f) => /lines (\d+)-(\d+)$/.exec(fixture(f).source)!.slice(1).map(Number) as [number, number]);
    // Imported in the order the sections had in styles.css, and no two sections overlap.
    for (let i = 1; i < spans.length; i++) expect(spans[i]![0], step2[i]).toBeGreaterThan(spans[i - 1]![1]);
    // While all 32 are on record: together they are every rule main's styles.css held (555).
    if (step2.length === 32) expect(step2.reduce((n, f) => n + rules(readCss(f)).length, 0)).toBe(555);
  });

  it("no rule is left behind in styles.css", () => {
    expect(rules(readCss("styles.css"))).toEqual([]);
  });

  it("no rule that loads after the step 1 files overrides a rule they hold", () => {
    // Everything imported after forced-colors.css: what were styles.css's own rules, and any area added since.
    const later = styleImports().slice(styleImports().indexOf("forced-colors.css") + 1);
    expect(later.length).toBeGreaterThanOrEqual(32);
    const own = later.flatMap((file) =>
      rules(readCss(file)).flatMap(([list, body]) => list.split(/,(?![^(]*\))/).map((sel) => ({ file, sel: sel.trim(), body: decls(body) }))),
    );
    const clashes: string[] = [];
    for (const f of SPLIT_FILES) {
      for (const [list, body] of rules(readCss(f))) {
        for (const raw of list.split(/,(?![^(]*\))/)) {
          const sel = raw.trim();
          const mine = decls(body);
          for (const o of own) {
            if (specificity(o.sel) !== specificity(sel)) continue;
            if (!target(sel).some((c) => target(o.sel).includes(c))) continue;
            for (const [prop, value] of mine) {
              if (o.body.has(prop) && o.body.get(prop) !== value) clashes.push(`${f} ${sel} { ${prop} } vs ${o.file} ${o.sel}`);
            }
          }
        }
      }
    }
    // Known, checked by hand: History's offer row and a note's actions are never the same element.
    expect(clashes).toEqual(["notes.css .ip-dnote-actions .ip-history-drop { margin } vs pages.css .ip-history-offer .ip-history-drop"]);
  });

  it("specificity and target helpers", () => {
    expect(specificity(".a:hover > .b")).toBe(specificity(".c .d:focus"));
    expect(target(".x:has(> .y) > .ip-token")).toEqual([".ip-token"]);
  });
});
