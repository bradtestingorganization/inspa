// The canvas kit (#24): @inspa/kit/canvas.css draws the master doc's canvas and agent kit (selection with four handles,
// the component chip, hover, measure, the agent's aura, teammate cursors, comment pins) with the master doc's sizes, on
// the inspa tokens only, and moves only per docs/polish.md: transform and opacity, inside no-preference, with a still
// aura under reduced motion. Parses the stylesheet: vitest stubs CSS imports.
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

  it("selection: a 2.5 px stroke in the selection colour, four 10 px white handles on its corners", () => {
    expect(decl(rule(".k-sel"), "border")).toBe("calc(2.5 * var(--k-px)) solid var(--k-color)");
    const handle = rule(".k-sel > i");
    expect(decl(handle, "width")).toBe("calc(10 * var(--k-px))");
    expect(decl(handle, "height")).toBe("calc(10 * var(--k-px))");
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

  it("the agent (29 Nov, V3-01 M3): a hairline on the box, spark blooms on ::before that drift (k-aura 3.2 s ease-in-out alternate) on transform and opacity only, no comet", () => {
    const aura = rule(".k-agent");
    // A hairline for the exact edge on the box itself, as a token mixed with transparent; it never animates.
    expect(decl(aura, "box-shadow")).toBe("0 0 0 var(--k-px) color-mix(in srgb, var(--k-s1) 45%, transparent)");
    for (const n of [1, 2, 3]) expect(decl(aura, `--k-s${n}`)).toBe(`var(--spark-${n})`);
    // The soft blooms, one per spark colour, on a ::before layer the size of the box.
    const blooms = rule(".k-agent::before");
    for (const n of [1, 2, 3]) expect(decl(blooms, "box-shadow")).toContain(`color-mix(in srgb, var(--k-s${n})`);
    expect([decl(blooms, "content"), decl(blooms, "position"), decl(blooms, "inset"), decl(blooms, "pointer-events")]).toEqual(['""', "absolute", "0", "none"]);
    expect(noPref).toMatch(/\.k-agent::before \{ animation: k-aura 3\.2s var\(--ease-in-out\) infinite alternate; \}/);
    expect(noPref).not.toMatch(/\.k-agent \{ animation/);
    // The drift moves the layer (transform) and breathes it (opacity): never box-shadow, so it stays on the compositor.
    const frames = block(css, "@keyframes k-aura {");
    expect(new Set([...frames.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]))).toEqual(new Set(["opacity", "transform"]));
    // The comet is gone: no angle property, no conic sweep.
    expect(css).not.toMatch(/@property|--k-a\b|k-comet|conic-gradient/);
  });

  it("the agent chip: 22 px on --paper at sh-2, the name in plain ink (600), never spark text; an optional 16 px avatar", () => {
    const chip = rule(".k-agentchip");
    expect([decl(chip, "height"), decl(chip, "background"), decl(chip, "box-shadow")]).toEqual(["22px", "var(--paper)", "var(--sh-2)"]);
    const name = rule(".k-agentchip b");
    expect(decl(name, "color")).toBe("var(--ink)");
    expect(decl(name, "font-weight")).toBe("var(--fw-semibold)");
    expect(name).not.toMatch(/spark|background|transparent/);
    expect(decl(rule(".k-agentchip .v-av, .k-agentchip img"), "width")).toBe("16px");
  });

  it("reduced motion: nothing animates; the aura stays as its still hairline and blooms", () => {
    const outside = css.replace(noPref, "");
    expect(outside).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
    expect(decl(rule(".k-agent"), "box-shadow")).toBeDefined();
    expect(decl(rule(".k-agent::before"), "box-shadow")).toBeDefined();
    expect(decl(rule(".k-agent::before"), "opacity")).toBeUndefined();
    expect(reduce).not.toMatch(/k-agent/);
  });

  it("moves only transform and opacity, on the motion tokens; hover never animates", () => {
    for (const m of noPref.matchAll(/transition\s*:\s*([^;]+);/g)) {
      expect(m[1]).toMatch(/^transform var\(--dur-\d\) var\(--ease-[\w-]+\)$/);
    }
    const names = [...css.matchAll(/@keyframes\s+(k-[\w-]+)/g)].map((m) => m[1]!);
    expect(names).toEqual(["k-fade", "k-aura", "k-aura-out", "k-settle", "k-rise", "k-fold", "k-breathe"]);
    for (const name of names) {
      // Every keyframe, the aura's included (V3-01 M3), moves only opacity or transform.
      const allowed = ["opacity", "transform"];
      for (const [, prop] of block(css, `@keyframes ${name} {`).matchAll(/([\w-]+)\s*:/g)) {
        expect(allowed, `${name}: ${prop}`).toContain(prop);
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

  it("the aura lands (DS-Canvas): its blooms (::before) fade out over 320 ms while the 600 ms blue wash plays on ::after", () => {
    expect(decl(rule(".k-agent.k-landed"), "box-shadow")).toBe("none");
    // At rest after landing (and at once under reduced motion) the blooms are gone; with motion they fade on opacity.
    expect(decl(rule(".k-agent.k-landed::before"), "opacity")).toBe("0");
    expect(noPref).toMatch(/\.k-agent\.k-landed::before \{ animation: k-aura-out var\(--agent-aura-out\) var\(--ease-out\) both; \}/);
    const out = block(css, "@keyframes k-aura-out {").replace(/\s+/g, " ").trim();
    expect(out).toBe("from { opacity: 1; } to { opacity: 0; }");
    // The two compose: the fade is the ::before blooms, the wash the ::after, and both run (neither hides the other).
    expect(noPref).toMatch(/\.k-landed::after \{ animation: k-settle var\(--dur-settle\) var\(--ease-out\) both; \}/);
    expect(decl(rule(".k-agent.k-landed"), "opacity")).toBeUndefined();
    // The wash is ::after only (the aura's own fade, .k-agent.k-landed::before, is its own rule, checked above).
    const landing = [...noPref.matchAll(/^\s+(\.k-(?:landed|undone)::(?:before|after)) \{ animation: ([^;]+);/gm)];
    expect(landing.map((m) => m[1])).toEqual([".k-landed::after", ".k-undone::after"]);
  });

  it("reduced motion (E11 RN-9, #608): a landing keeps the still wash and outline without the aura's fade; an undo the outline only", () => {
    // The wash stays drawn (no `background: none`) at full opacity while the class is on; nothing animates.
    expect(reduce).toMatch(/\.k-landed::after \{ opacity: 1; \}/);
    expect(reduce).toMatch(/\.k-undone::after \{ background: none; opacity: 1; \}/);
    expect(reduce).not.toMatch(/animation/);
    // The aura goes at once (box-shadow none outside every media query, its fade only in no-preference), so there is
    // no collapse to watch.
    expect(decl(rule(".k-agent.k-landed"), "box-shadow")).toBe("none");
    expect(reduce).not.toMatch(/k-agent/);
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

  it("generating: skeleton bars in the frame's own tone (its last colour, else --white), never the editor's --fill", () => {
    expect(decl(rule(".k-generating"), "background")).toBe("var(--paper)");
    const bar = rule(".k-skel");
    expect(decl(bar, "--k-ground")).toBe("var(--k-last, var(--white))");
    expect(decl(bar, "background")?.replace(/\s+/g, " ")).toBe(
      "radial-gradient(120% 140% at 30% 40%, color-mix(in srgb, var(--k-ground) 94%, var(--skel-tint)) 0, color-mix(in srgb, var(--k-ground) 86%, var(--skel-tint)) 70%)",
    );
    expect(bar).not.toMatch(/--fill|--paper/);
    expect([...top.keys()].filter((sel) => sel.startsWith(".k-skel::"))).toEqual([]);
  });

  it("the skeleton breathes (29 Nov): opacity 0.65 to 1, 1.8 s ease-in-out, infinite alternate; no sweep", () => {
    expect(anim(".k-skel")).toEqual(["k-breathe", "1.8s", "var(--ease-in-out)", "infinite", "alternate"]);
    expect(props("k-breathe")).toEqual(["opacity", "opacity"]);
    expect(block(css, "@keyframes k-breathe {").replace(/\s+/g, " ").trim()).toBe("from { opacity: 0.65; } to { opacity: 1; }");
    expect(css).not.toMatch(/k-shimmer|translateX/);
  });

  it("generating composes with .k-agent: no pending rule takes ::before, clips the aura or repositions it", () => {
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
    expect([duration, curve, delay, fill]).toEqual(["var(--dur-fade)", "linear", "300ms", "backwards"]);
  });

  it("frame ready: the content crossfades in over 120 ms linear, over the last colour", () => {
    expect(decl(rule(".k-frame-ready"), "background")).toBe("var(--k-last, var(--white))");
    const [name, duration, curve] = anim(".k-frame-ready > *");
    expect([name, duration, curve]).toEqual(["k-fade", "var(--dur-fade)", "linear"]);
    expect(props("k-fade")).toEqual(["opacity"]);
  });

  it("reduced motion: no shimmer and no crossfade; every pending animation is inside no-preference", () => {
    expect(css.replace(noPref, "")).not.toMatch(/(^|[;{\s])animation(-[\w-]+)?\s*:/);
    expect(reduce).not.toMatch(/k-skel|k-frame|k-new|k-generating/);
    for (const sel of [".k-skel", ".k-frame-loading::after", ".k-frame-ready > *"]) expect(() => anim(sel)).not.toThrow();
  });

  it("no checkerboard or dither: no conic gradient at all, the only hatch the Scratch mark's", () => {
    expect(css).not.toMatch(/repeating-conic-gradient|checker|dither/i);
    expect([...css.matchAll(/conic-gradient/g)]).toHaveLength(0);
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

// Contrast (#570), WCAG 2 relative luminance over the token values: the agent chip's name in plain ink on its paper,
// and skeleton bars in a white frame that stay light in light, OS dark and .e-dark (the #535 finding: they took the
// dark editor's --fill and read as near-black bars). The bars use only --white (or the frame's --k-last) and the fixed
// --skel-tint, so no theme can darken them.
describe("@inspa/kit canvas kit: contrast in light and dark (#570)", () => {
  const tokens = readFileSync(join(kit, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const dark = readFileSync(join(kit, "tokens-dark.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const osDark = block(tokens, "@media (prefers-color-scheme: dark) {");
  const value = (src: string, name: string) => src.match(new RegExp(`${name}\\s*:\\s*(#[0-9a-f]{6})\\s*;`, "i"))?.[1];
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = ([r, g, b]: number[]) => {
    const c = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c(r!) + 0.7152 * c(g!) + 0.0722 * c(b!);
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const mix = (a: number[], b: number[], p: number) => a.map((v, i) => v * p + b[i]! * (1 - p));
  // The first definition wins, so a theme's own block goes before the light sheet it overrides.
  const themes = { light: tokens, "OS dark": osDark + tokens, ".e-dark": dark + tokens };

  it("the agent chip's name, --ink on --paper, is at least 4.5:1 in every theme", () => {
    for (const [theme, src] of Object.entries(themes)) {
      expect(ratio(rgb(value(src, "--ink")!), rgb(value(src, "--paper")!)), theme).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("skeleton bars in a white frame stay light (luminance above 0.75) in light, OS dark and .e-dark", () => {
    // --white and --skel-tint are fixed: neither dark sheet redefines them.
    for (const name of ["--white", "--skel-tint"]) {
      expect(value(osDark, name), `OS dark ${name}`).toBeUndefined();
      expect(value(dark, name), `.e-dark ${name}`).toBeUndefined();
    }
    for (const [theme, src] of Object.entries(themes)) {
      const white = rgb(value(src, "--white")!);
      const tint = rgb(value(src, "--skel-tint")!);
      for (const p of [0.94, 0.86]) expect(lum(mix(white, tint, p)), `${theme} ${p}`).toBeGreaterThan(0.75);
    }
  });

  it("a dark app's frame keeps its own dark greys: the bars sit near its ground, not on white", () => {
    const tint = rgb(value(tokens, "--skel-tint")!);
    for (const p of [0.94, 0.86]) expect(lum(mix([26, 26, 26], tint, p))).toBeLessThan(0.1);
  });
});
