/**
 * ink.css split (#26): ink.css was one sheet for every piece the Ink revamp added, from the breadcrumb to the wheel.
 * Its rules moved, verbatim, into one stylesheet per area (INK_AREAS in test/css.ts), imported by styles.css where
 * ink.css was. What this file holds on to, until each area is rewritten on the inspa tokens:
 *
 * - The move was verbatim. __fixtures__/ink.split/<file>.json records the rules (selector + declarations) that file
 *   took from main's ink.css, each with its index there. The stylesheet must hold exactly those rules, in that order.
 *   The proof is per file and retires per file: when you deliberately change a file's rules, delete its <file>.json in
 *   the same PR (do not rewrite it to match).
 * - Nothing was lost or doubled: while every file is on record, their indices are each of ink.css's 641 rules once.
 * - Within a file the rules keep ink.css's order. Across files the order was chosen so that no element's style
 *   changes: two rules that moved past each other never tie on specificity for the same element and property
 *   (checked when the split was made; the PR for #26 says how).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INK_AREAS, readCss, SRC, styleImports } from "./test/css.js";

/** Flat rules as [selector, declarations], comments dropped, whitespace squashed: how styles.split.test.ts reads them. */
function rules(css: string): [string, string[]][] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [
    m[1]!.trim().replace(/\s+/g, " "),
    m[2]!
      .split(";")
      .map((d) => d.trim().replace(/\s+/g, " "))
      .filter(Boolean),
  ]);
}

const FIXTURES = join(SRC, "__fixtures__", "ink.split");
const PROVEN = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".css.json"))
  .map((f) => f.slice(0, -".json".length))
  .sort();
type Indexed = [at: number, selector: string, declarations: string[]];
const fixture = (f: string) => JSON.parse(readFileSync(join(FIXTURES, `${f}.json`), "utf8")) as { source: string; rules: Indexed[] };

describe("ink.css split by area (#26)", () => {
  it("ink.css is gone and its areas load where it was, in INK_AREAS order", () => {
    expect(existsSync(join(SRC, "ink.css"))).toBe(false);
    const imports = styleImports();
    const at = imports.indexOf(INK_AREAS[0]);
    expect(imports.slice(at - 1, at + INK_AREAS.length + 1)).toEqual(["tokens-panel.css", ...INK_AREAS, "popovers.css"]);
  });

  it("every fixture is the record of one area that still exists", () => {
    for (const f of PROVEN) {
      expect(INK_AREAS as readonly string[], `${f}.json is not the record of an ink.css area`).toContain(f);
      expect(existsSync(join(SRC, f)), `${f} is gone: delete __fixtures__/ink.split/${f}.json`).toBe(true);
      expect(fixture(f).source).toMatch(/^origin\/main [0-9a-f]{8} packages\/ui\/src\/ink\.css$/);
    }
  });

  it.each(PROVEN)("%s says at the top that it was moved from ink.css", (f) => {
    expect(readCss(f).split("\n")[0]).toMatch(/^\/\* .+ Moved from ink\.css \(#26\), rules verbatim and in ink\.css's order\. \*\/$/);
  });

  it.each(PROVEN)("%s holds exactly the rules it took from ink.css, in ink.css's order", (f) => {
    const { rules: want } = fixture(f);
    expect(
      rules(readCss(f)),
      `${f} no longer matches what it took from ink.css. If you changed its rules on purpose, delete __fixtures__/ink.split/${f}.json in this PR (do not edit it).`,
    ).toEqual(want.map(([, sel, body]) => [sel, body]));
    const at = want.map(([i]) => i);
    expect(at, "in ink.css's order").toEqual([...at].sort((a, b) => a - b));
  });

  it("while every area is on record, together they are each of ink.css's rules exactly once", () => {
    if (PROVEN.length !== INK_AREAS.length) return;
    const at = PROVEN.flatMap((f) => fixture(f).rules.map(([i]) => i)).sort((a, b) => a - b);
    expect(at).toEqual(Array.from({ length: 641 }, (_, i) => i));
  });
});
