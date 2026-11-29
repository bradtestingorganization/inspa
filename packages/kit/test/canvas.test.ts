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
    expect(names).toEqual(["k-fade", "k-comet", "k-settle", "k-rise", "k-fold", "k-shimmer"]);
    for (const name of names) {
      // The comet turns its own angle (a paint-only custom property); everything else is opacity or transform.
      for (const [, prop] of block(css, `@keyframes ${name} {`).matchAll(/([\w-]+)\s*:/g)) {
        expect(["opacity", "transform", "--k-a"], `${name}: ${prop}`).toContain(prop);
      }
    }
    expect(noPref).not.toMatch(/k-hover/);
  });

  describe("options arrive and a pick (#269, POL-Motion › Options arrive, Pick an option)", () => {
    const anim = (sel: string) => {
      for (const m of noPref.matchAll(/([^{}]+)\{\s*animation:\s*([^;]+);\s*\}/g)) if (m[1]!.trim() === sel) return m[2]!.trim();
      return undefined;
    };

    it("an option rises 8 px and fades in over --dur-3 on --ease-out, --k-i times the stagger late", () => {
      expect(anim(".k-option-in")).toBe("k-rise var(--dur-3) var(--ease-out) calc(var(--k-i, 0) * var(--stagger, 40ms)) both");
      const from = block(block(css, "@keyframes k-rise {"), "from {");
      expect(decl(from, "opacity")).toBe("0");
      expect(decl(from, "transform")).toBe("translateY(8px)");
    });

    it("the stagger is the 40 ms token (zeroed by reduced motion), so option i starts i x 40 ms after the first", () => {
      const tokens = readFileSync(join(kit, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(block(tokens, ":root {")).toMatch(/--stagger: 40ms;/);
      expect(block(tokens, "@media (prefers-reduced-motion: reduce) {")).toMatch(/--stagger: 0ms;/);
      const delay = /calc\(var\(--k-i, 0\) \* var\(--stagger, (\d+)ms\)\)/.exec(anim(".k-option-in") ?? "");
      expect(Number(delay?.[1])).toBe(40);
    });

    it("the losing takes fold down from their top edge and fade over --dur-3", () => {
      expect(anim(".k-option-out")).toBe("k-fold var(--dur-3) var(--ease-exit) both");
      const fold = block(css, "@keyframes k-fold {");
      expect(decl(block(fold, "to {"), "opacity")).toBe("0");
      expect(decl(block(fold, "to {"), "transform")).toBe("scaleY(0)");
      expect(decl(rule(".k-option-out"), "transform-origin")).toBe("top");
    });

    it("reduced motion: options appear at once and the losing takes are gone at once", () => {
      expect(top.has(".k-option-in")).toBe(false);
      expect(decl(rule(".k-option-out"), "opacity")).toBe("0");
      expect(reduce).not.toMatch(/k-option/);
    });
  });

  it("a change lands (#268): a --sel wash at 16% (the master doc's) and outline on a pseudo-element, faded out once over --dur-settle, ease-out", () => {
    const landed = rule(".k-landed");
    expect(decl(landed, "--k-wash")).toBe("color-mix(in srgb, var(--sel) 16%, transparent)");
    expect(decl(landed, "--k-ring")).toBe("var(--sel)");
    const wash = rule(".k-landed::after, .k-undone::after");
    expect(decl(wash, "content")).toBe('""');
    expect(decl(wash, "position")).toBe("absolute");
    expect(decl(wash, "inset")).toBe("0");
    expect(decl(wash, "background")).toBe("var(--k-wash)");
    expect(decl(wash, "box-shadow")).toBe("inset 0 0 0 calc(1.5 * var(--k-px)) var(--k-ring)");
    // At rest nothing is drawn: only the settle animation shows it, so it plays once and leaves nothing behind.
    expect(decl(wash, "opacity")).toBe("0");
    expect(noPref).toMatch(/\.k-landed::after \{ animation: k-settle var\(--dur-settle\) var\(--ease-out\) both; \}/);
    expect(block(css, "@keyframes k-settle {")).toMatch(/^\s*from \{ opacity: 1; \} to \{ opacity: 0; \}\s*$/);
    // Drawn on the kit's own box, which never takes the pointer (and never styles the app's element).
    const box = rule(":where(.k-sel, .k-selchip, .k-hover, .k-measure, .k-pad, .k-agent, .k-agentchip, .k-landed, .k-undone, .k-cursor, .k-pin, .k-state)");
    expect(decl(box, "position")).toBe("absolute");
    expect(decl(box, "pointer-events")).toBe("none");
  });

  it("undo, redo (#268): the same wash in a neutral tone, never blue, over --dur-3 so undo feels faster than doing", () => {
    const undone = rule(".k-undone");
    // Ink half mixed into paper: a mid grey in light and in dark (they swap), never the selection blue.
    expect(decl(undone, "--k-grey")).toBe("color-mix(in srgb, var(--ink), var(--paper))");
    expect(decl(undone, "--k-wash")).toBe("color-mix(in srgb, var(--k-grey) 16%, transparent)");
    expect(decl(undone, "--k-ring")).toBe("var(--k-grey)");
    expect(undone).not.toMatch(/--sel|--spark/);
    expect(noPref).toMatch(/\.k-undone::after \{ animation: k-settle var\(--dur-3\) var\(--ease-out\) both; \}/);
  });

  it("the comet collapses into the outline (#268): on landing the spark ring stops and fades over --dur-2, no layout move", () => {
    expect(decl(rule(".k-agent.k-landed::before"), "opacity")).toBe("0");
    expect(noPref).toMatch(/\.k-agent\.k-landed::before \{ animation: k-settle var\(--dur-2\) var\(--ease-out\) both; \}/);
    // Every landing or undo animation is k-settle (opacity only, checked above) and lives inside no-preference.
    const landing = [...noPref.matchAll(/(\.k-(?:agent\.k-landed|landed|undone)::(?:before|after)) \{ animation: ([^;]+);/g)];
    expect(landing.map((m) => m[1])).toEqual([".k-landed::after", ".k-undone::after", ".k-agent.k-landed::before"]);
    for (const [, , anim] of landing) expect(anim).toMatch(/^k-settle var\(--dur-(settle|2|3)\) var\(--ease-out\) both$/);
  });

  it("reduced motion (E11 RN-9, #608): a landing keeps the still wash and outline without the comet's collapse; an undo the outline only", () => {
    // The wash stays drawn (no `background: none`) at full opacity while the class is on; nothing animates.
    expect(reduce).toMatch(/\.k-landed::after \{ opacity: 1; \}/);
    expect(reduce).toMatch(/\.k-undone::after \{ background: none; opacity: 1; \}/);
    expect(reduce).not.toMatch(/animation/);
    // The comet goes at once (opacity 0 outside every media query), so there is no collapse to watch.
    expect(decl(rule(".k-agent.k-landed::before"), "opacity")).toBe("0");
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
      expect(
        rule(":where(.k-sel, .k-selchip, .k-hover, .k-measure, .k-pad, .k-agent, .k-agentchip, .k-landed, .k-undone, .k-cursor, .k-pin, .k-state)"),
      ).toMatch(/--k-px: calc\(1px \/ var\(--k-zoom, 1\)\);[\s\S]*position: absolute;[\s\S]*pointer-events: none;/);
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

  it("no checkerboard or dither: the only conic gradient is the comet's, the only hatch the Scratch mark's", () => {
    expect(css).not.toMatch(/repeating-conic-gradient|checker|dither/i);
    expect([...css.matchAll(/conic-gradient/g)]).toHaveLength(1);
    // The one repeating gradient is the Scratch state mark (#271, DS-Canvas "Three states"), a badge, never a pending
    // ground: no pending rule hatches.
    const hatched = [...top].filter(([, body]) => /repeating-linear-gradient/.test(body)).map(([sel]) => sel);
    expect(hatched).toEqual([".k-state--scratch"]);
    expect([...css.matchAll(/repeating-linear-gradient/g)]).toHaveLength(1);
  });

  it("light and dark from the tokens only: no theme rules of its own, so the frame ground stays --white", () => {
    expect(css).not.toMatch(/prefers-color-scheme|data-theme/);
  });
});
