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
    expect(names).toEqual(["k-fade", "k-comet", "k-shimmer"]);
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

// Pending states (#270): DS-Canvas "Pending: generating and new" and POL-Motion "Frame loads". A generating page is a
// skeleton of its own layout with a 1.8 s shimmer (DS-Foundations), a new sheet is white with a dashed placement line,
// and a loading frame shows a skeleton in its last colour only after 300 ms, then crossfades its content in over 120 ms
// linear. No checkerboard, no white flash, nothing moves under reduced motion.
describe("@inspa/kit canvas kit: pending states (#270)", () => {
  const anim = (sel: string) => {
    const m = noPref.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{ animation: ([^;]+); \\}`));
    if (!m) throw new Error(`no animation for ${sel} inside no-preference`);
    return m[1]!.trim().split(/\s+/);
  };
  const props = (keyframes: string) => [...block(css, `@keyframes ${keyframes} {`).matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);

  it("generating: neutral --fill bars on --paper; at rest the glint sits off the bar, clipped", () => {
    expect(decl(rule(".k-generating"), "background")).toBe("var(--paper)");
    const bar = rule(".k-skel");
    expect(decl(bar, "background")).toBe("var(--fill)");
    expect(decl(bar, "overflow")).toBe("hidden");
    const glint = rule(".k-skel::after");
    expect(decl(glint, "background")).toBe("linear-gradient(90deg, transparent, var(--paper), transparent)");
    expect(decl(glint, "transform")).toBe("translateX(-100%)");
  });

  it("the shimmer is a 1.8 s loop, linear, transform only", () => {
    const [name, duration, curve, count] = anim(".k-skel::after");
    expect(duration).toBe("1.8s");
    expect(["linear", "ease"]).toContain(curve);
    expect(count).toBe("infinite");
    expect(props(name!)).toEqual(["transform"]);
  });

  it("generating composes with .k-agent: no pending rule takes ::before (the comet's), clips it or repositions it", () => {
    expect([...top.keys()].filter((s) => /k-(generating|skel|new|frame-)/.test(s) && s.includes("::before"))).toEqual([]);
    expect(decl(rule(".k-generating"), "overflow")).toBeUndefined();
    expect(decl(rule(".k-generating"), "position")).toBeUndefined();
    // The frames' containing block is zero-specificity, so a caller's (or .k-agent's) positioning wins.
    expect(decl(rule(":where(.k-new, .k-frame-loading, .k-frame-ready)"), "position")).toBe("relative");
  });

  it("new: a clean --white sheet with a dashed --line-strong placement line in the kit radius", () => {
    const sheet = rule(".k-new");
    expect(decl(sheet, "background")).toBe("var(--white)");
    const line = rule(".k-new::after");
    expect(decl(line, "border")).toBe("1.5px dashed var(--line-strong)");
    expect(decl(line, "border-radius")).toBe(decl(sheet, "border-radius"));
    expect(decl(line, "inset")).toBe("20px");
  });

  it("frame loads: a skeleton in the frame's last colour (else --white), only after 300 ms, never the app's white", () => {
    expect(decl(rule(".k-frame-loading::after"), "background")).toBe("var(--k-last, var(--white))");
    expect(decl(rule(".k-frame-loading > *"), "opacity")).toBe("0");
    expect(decl(rule(".k-frame-loading"), "background")).toBe("transparent");
    const [name, duration, curve, delay, fill] = anim(".k-frame-loading::after");
    expect(name).toBe("k-fade");
    expect([duration, curve, delay, fill]).toEqual(["120ms", "linear", "300ms", "backwards"]);
  });

  it("frame ready: the content crossfades in over 120 ms linear, over the last colour", () => {
    expect(decl(rule(".k-frame-ready"), "background")).toBe("var(--k-last, var(--white))");
    const [name, duration, curve] = anim(".k-frame-ready > *");
    expect([name, duration, curve]).toEqual(["k-fade", "120ms", "linear"]);
    expect(props("k-fade")).toEqual(["opacity"]);
  });

  it("reduced motion: no shimmer and no crossfade; every pending animation is inside no-preference", () => {
    expect(css.replace(noPref, "")).not.toMatch(/(^|[;{\s])animation(-[\w-]+)?\s*:/);
    expect(reduce).not.toMatch(/k-skel|k-frame|k-new|k-generating/);
    for (const sel of [".k-skel::after", ".k-frame-loading::after", ".k-frame-ready > *"]) expect(() => anim(sel)).not.toThrow();
  });

  it("no checkerboard or dither: the only conic gradient is the comet's", () => {
    expect(css).not.toMatch(/repeating-conic-gradient|repeating-linear-gradient|checker|dither/i);
    expect([...css.matchAll(/conic-gradient/g)]).toHaveLength(1);
  });

  it("light and dark from the tokens only: no theme rules of its own, so the frame ground stays --white", () => {
    expect(css).not.toMatch(/prefers-color-scheme|data-theme/);
  });
});
