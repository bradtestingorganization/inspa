// The canvas kit (#24): @inspa/kit/canvas.css draws the master doc's canvas and agent kit (selection with four handles,
// the component chip, hover, measure, the spark comet, teammate cursors, comment pins) with the master doc's sizes, on
// the inspa tokens only, and moves only per docs/polish.md: transform and opacity, inside no-preference, with a still
// spark ring under reduced motion. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "canvas.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first block that opens right after `head`, matched by brace depth. */
function block(src: string, head: string): string {
  const start = src.indexOf(head);
  if (start < 0) return "";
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
      if (!head.startsWith("@")) out.set(head, src.slice(open + 1, i));
      start = i + 1;
    } else if (src[i] === ";" && depth === 0) start = i + 1;
  }
  return out;
}
const top = rules(css);
const rule = (sel: string) => {
  const body = top.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}`);
  return body;
};
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();
const noPref = block(css, "@media (prefers-reduced-motion: no-preference) {");
const reduce = block(css, "@media (prefers-reduced-motion: reduce) {");

describe("@inspa/kit canvas kit (#24)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./canvas.css"]).toBe("./canvas.css");
    expect(pkg.files).toContain("canvas.css");
  });

  it("selection: a 1.5 px stroke in the selection colour, four 7 px white handles on its corners", () => {
    expect(decl(rule(".k-sel"), "border")).toBe("calc(1.5 * var(--k-px)) solid var(--k-color)");
    const handle = rule(".k-sel > i");
    expect(decl(handle, "width")).toBe("calc(7 * var(--k-px))");
    expect(decl(handle, "height")).toBe("calc(7 * var(--k-px))");
    expect(decl(handle, "background")).toBe("var(--white)");
    for (let n = 1; n <= 4; n++) expect(top.has(`.k-sel > i:nth-child(${n})`), `handle ${n}`).toBe(true);
    // Blue is you: the default colour is --sel; a teammate's selection takes their person colour.
    expect(decl(rule(":where(.k-sel, .k-selchip, .k-hover, .k-cursor)"), "--k-color")).toBe("var(--sel)");
    for (let n = 1; n <= 4; n++) {
      expect(decl(rule(`:where(.k-sel, .k-selchip, .k-hover, .k-cursor)[data-person="${n}"]`), "--k-color")).toBe(`var(--person-${n})`);
    }
  });

  it("strokes stay hairlines at any zoom (docs/polish.md: hairlines at 1/zoom)", () => {
    expect(css).toMatch(/--k-px:\s*calc\(1px \/ var\(--k-zoom, 1\)\);/);
    expect(decl(rule(".k-hover"), "border")).toBe("var(--k-px) dashed var(--k-color)");
  });

  it("the component chip: 20 px, the selection colour, the name in mono 11", () => {
    const chip = rule(".k-selchip");
    expect(decl(chip, "height")).toBe("20px");
    expect(decl(chip, "background")).toBe("var(--k-color)");
    expect(decl(chip, "font")).toBe("var(--fw-medium) var(--fs-label) / 1 var(--mono)");
    expect(decl(chip, "white-space")).toBe("nowrap");
  });

  it("the agent: a spark comet round the held element, a lap every 1.6 s, linear", () => {
    const comet = rule(".k-agent::before");
    expect(decl(comet, "background")).toMatch(/^conic-gradient\(from var\(--k-a\),.*var\(--spark-1\).*var\(--spark-2\).*var\(--spark-3\)/);
    expect(css).toMatch(/@property --k-a \{ syntax: "<angle>"; inherits: false; initial-value: 0deg; \}/);
    expect(noPref).toMatch(/\.k-agent::before \{ animation: k-comet 1\.6s linear infinite; \}/);
    expect(decl(rule(".k-agentchip b"), "background")).toBe("linear-gradient(90deg, var(--spark-1), var(--spark-2), var(--spark-3))");
  });

  it("reduced motion: nothing animates, and the comet becomes a still ring in the spark colours", () => {
    const outside = css.replace(noPref, "");
    expect(outside).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
    expect(reduce).toMatch(/\.k-agent::before \{ background: linear-gradient\(135deg, var\(--spark-1\), var\(--spark-2\) 50%, var\(--spark-3\)\); \}/);
  });

  it("moves only transform and opacity, on the motion tokens; hover never animates", () => {
    for (const m of noPref.matchAll(/transition\s*:\s*([^;]+);/g)) {
      expect(m[1]).toMatch(/^transform var\(--dur-\d\) var\(--ease-[\w-]+\)$/);
    }
    const names = [...css.matchAll(/@keyframes\s+(k-[\w-]+)/g)].map((m) => m[1]!);
    expect(names).toEqual(["k-fade", "k-comet"]);
    for (const name of names) {
      // The comet turns its own angle (a paint-only custom property); everything else is opacity or transform.
      for (const [, prop] of block(css, `@keyframes ${name} {`).matchAll(/([\w-]+)\s*:/g)) {
        expect(["opacity", "transform", "--k-a"], `${name}: ${prop}`).toContain(prop);
      }
    }
    expect(noPref).not.toMatch(/k-hover/);
  });

  it("teammate cursors and comment pins: the master doc's arrow, name label and Note-orange pin", () => {
    const cursor = rule(".k-cursor");
    expect(decl(cursor, "will-change")).toBe("transform");
    expect(decl(rule(".k-cursor svg path"), "fill")).toBe("var(--k-color)");
    expect(decl(rule(".k-cursor span"), "background")).toBe("var(--k-color)");
    const pin = rule(".k-pin");
    expect(decl(pin, "width")).toBe("22px");
    expect(decl(pin, "border-radius")).toBe("11px 11px 11px 2px");
    expect(decl(pin, "background")).toBe("var(--note)");
  });

  describe("three states, always visible (#271)", () => {
    const stateRules = [...top].filter(([sel]) => sel.startsWith(".k-state"));
    const atZoom1 = (v: string) => v.replace(/calc\((\d+(?:\.\d+)?) \* var\(--k-px\)\)/g, "$1px").replace(/var\(--k-px\)/g, "1px");

    it("each variant carries its word, and the in-repo state draws nothing", () => {
      expect(decl(rule(".k-state--edited::before"), "content")).toBe('"Edited"');
      expect(decl(rule(".k-state--scratch::before"), "content")).toBe('"Scratch"');
      // A caller's own text (a translation) replaces the built-in word rather than doubling it.
      expect(decl(rule(".k-state:not(:empty)::before"), "content")).toBe("none");
      expect(decl(rule(".k-state:not(.k-state--edited, .k-state--scratch)"), "display")).toBe("none");
      const base = rule(".k-state");
      expect(decl(base, "display")).toBe("inline-flex");
      expect(decl(base, "white-space")).toBe("nowrap");
    });

    it("is a canvas kit piece: absolute, out of the pointer's way, pinned to the top-right corner", () => {
      expect(rule(":where(.k-sel, .k-selchip, .k-hover, .k-measure, .k-pad, .k-agent, .k-agentchip, .k-cursor, .k-pin, .k-state)")).toMatch(
        /--k-px: calc\(1px \/ var\(--k-zoom, 1\)\);[\s\S]*position: absolute;[\s\S]*pointer-events: none;/,
      );
      const base = rule(".k-state");
      expect(decl(base, "top")).toBe("calc(6 * var(--k-px))");
      expect(decl(base, "right")).toBe("calc(6 * var(--k-px))");
    });

    it("draws the master doc's badge (20 px, 7 px sides, 3 px radius, 11/600) at 1/zoom: every length in --k-px", () => {
      const base = rule(".k-state");
      expect(decl(base, "height")).toBe("calc(20 * var(--k-px))");
      expect(decl(base, "padding")).toBe("0 calc(7 * var(--k-px))");
      expect(decl(base, "border-radius")).toBe("calc(3 * var(--k-px))");
      expect(decl(base, "font")).toBe("var(--fw-semibold) calc(11 * var(--k-px)) / 1 var(--sans)");
      for (const [sel, body] of stateRules) {
        // No bare pixel length: a px only ever appears as N * --k-px, so the chip keeps its size on screen at any zoom.
        expect(body.replace(/calc\([^;]*?var\(--k-px\)\)|var\(--k-px\)/g, ""), sel).not.toMatch(/\d+(\.\d+)?px/);
      }
    });

    it("scratch is the same hatch as the Scratch badge", () => {
      const ui = readFileSync(join(kit, "..", "ui", "src", "kit.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const badge = rules(ui).get(".ip-kit-badge--scratch");
      expect(badge, ".ip-kit-badge--scratch in packages/ui/src/kit.css").toBeDefined();
      const scratch = rule(".k-state--scratch");
      expect(atZoom1(decl(scratch, "background")!)).toBe(decl(badge!, "background"));
      expect(atZoom1(decl(scratch, "box-shadow")!)).toBe(decl(badge!, "box-shadow"));
      expect(decl(badge!, "background")).toBe("repeating-linear-gradient(135deg, var(--fill) 0 4px, var(--paper) 4px 8px)");
    });

    it("edited is the doc's Edited badge on paper: never the selection stroke, never the spark", () => {
      const edited = rule(".k-state--edited");
      expect(decl(edited, "background")).toBe("linear-gradient(var(--sel-soft), var(--sel-soft)), var(--paper)");
      expect(decl(edited, "color")).toBe("var(--sel-text)");
      for (const [sel, body] of stateRules) {
        expect(body, sel).not.toMatch(/var\(--sel\)|--spark-|--agent\b|--k-color/);
      }
    });
  });

  it("takes every colour from the inspa tokens: no literal colour", () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(white|black)(?![\w-])/);
    for (const [sel, body] of top) {
      for (const [, prop, value] of body.matchAll(/(?:^|[;\s])((?:background|color|fill|stroke|border)[\w-]*)\s*:\s*([^;]+);/g)) {
        if (/^(transparent|none|\d)/.test(value!.trim()) || /calc|clip/.test(prop!)) continue;
        expect(value, `${sel} { ${prop} }`).toMatch(/var\(--/);
      }
    }
  });
});
