/**
 * ink-v8.css split (#26): ink-v8.css was the Ink v8 canvas design in one sheet, from the dock to the change groups.
 * It was cut into contiguous runs, one stylesheet each (INK_V8_AREAS in test/css.ts), imported by styles.css where
 * ink-v8.css was. What this file holds on to, until each file is rewritten on the inspa tokens:
 *
 * - The move was verbatim. __fixtures__/ink-v8.split/<file>.json records the rules (at-rules + selector, and the
 *   declarations) that file took from main's ink-v8.css, each with its index there. The stylesheet must hold exactly
 *   those rules, in that order. The proof is per file and retires per file: when you deliberately change a file's
 *   rules, delete its <file>.json in the same PR (do not rewrite it to match).
 * - Nothing moved past anything else. Each file is one run of ink-v8.css, and styles.css imports them in INK_V8_AREAS
 *   order: while every file is on record, their rules in that order are ink-v8.css's 521 rules in its own order, so
 *   the cascade is the same rule for rule.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INK_V8_AREAS, readCss, SRC, styleImports } from "./test/css.js";

type Rule = [selector: string, declarations: string[]];

/**
 * Every innermost block as [its at-rules and selector joined by " { ", its declarations]: comments dropped,
 * whitespace squashed. A rule inside @media or @container, and a keyframe step, keeps the block it sits in.
 */
function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const stack: { head: string; nested: boolean }[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      if (stack.length) stack[stack.length - 1]!.nested = true;
      stack.push({ head: buf.trim().replace(/\s+/g, " "), nested: false });
      buf = "";
    } else if (ch === "}") {
      const block = stack.pop()!;
      if (!block.nested) {
        const declarations = buf
          .split(";")
          .map((d) => d.trim().replace(/\s+/g, " "))
          .filter(Boolean);
        out.push([[...stack.map((b) => b.head), block.head].join(" { "), declarations]);
      }
      buf = "";
    } else buf += ch;
  }
  return out;
}

const FIXTURES = join(SRC, "__fixtures__", "ink-v8.split");
// Every run has moved onto the inspa names (#562), so git holds no fixture and no folder: nothing is left to prove.
const PROVEN = (existsSync(FIXTURES) ? readdirSync(FIXTURES) : [])
  .filter((f) => f.endsWith(".css.json"))
  .map((f) => f.slice(0, -".json".length))
  .sort();
type Indexed = [at: number, selector: string, declarations: string[]];
const fixture = (f: string) => JSON.parse(readFileSync(join(FIXTURES, `${f}.json`), "utf8")) as { source: string; rules: Indexed[] };

describe("ink-v8.css split into runs (#26)", () => {
  it("ink-v8.css is gone and its runs load where it was, in INK_V8_AREAS order", () => {
    expect(existsSync(join(SRC, "ink-v8.css"))).toBe(false);
    const imports = styleImports();
    const at = imports.indexOf(INK_V8_AREAS[0]);
    expect(imports.slice(at - 1, at + INK_V8_AREAS.length + 1)).toEqual(["token-impact.css", ...INK_V8_AREAS, "focus-host.css"]);
  });

  it("every fixture is the record of one run that still exists", () => {
    for (const f of PROVEN) {
      expect(INK_V8_AREAS as readonly string[], `${f}.json is not the record of an ink-v8.css run`).toContain(f);
      expect(existsSync(join(SRC, f)), `${f} is gone: delete __fixtures__/ink-v8.split/${f}.json`).toBe(true);
      expect(fixture(f).source).toMatch(/^origin\/main [0-9a-f]{8} packages\/ui\/src\/ink-v8\.css$/);
    }
  });

  it.each(PROVEN)("%s says at the top that it was moved from ink-v8.css", (f) => {
    expect(readCss(f).split("\n")[0]).toMatch(/^\/\* .+ Moved from ink-v8\.css \(#26\), rules verbatim and in ink-v8\.css's order\. \*\/$/);
  });

  it.each(PROVEN)("%s holds exactly the rules it took from ink-v8.css, in ink-v8.css's order", (f) => {
    const { rules: want } = fixture(f);
    expect(
      rules(readCss(f)),
      `${f} no longer matches what it took from ink-v8.css. If you changed its rules on purpose, delete __fixtures__/ink-v8.split/${f}.json in this PR (do not edit it).`,
    ).toEqual(want.map(([, sel, body]) => [sel, body]));
    const at = want.map(([i]) => i);
    expect(at, "one unbroken run of ink-v8.css").toEqual(Array.from({ length: at.length }, (_, k) => at[0]! + k));
  });

  it("the runs on record, in import order, never step back in ink-v8.css", () => {
    const starts = INK_V8_AREAS.filter((f) => PROVEN.includes(f)).map((f) => fixture(f).rules[0]![0]);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("while every run is on record, together they are ink-v8.css's rules, each once, in its order", () => {
    if (PROVEN.length !== INK_V8_AREAS.length) return;
    const at = INK_V8_AREAS.flatMap((f) => fixture(f).rules.map(([i]) => i));
    expect(at).toEqual(Array.from({ length: 521 }, (_, i) => i));
  });
});
