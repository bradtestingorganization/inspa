// The run cards (#313): @inspa/kit/runs.css draws the E00 overhaul's runs above the command bar with the master doc's
// sizes (project/editor.css: e-runs, e-run, e-ring, e-cost), on the inspa tokens only, with the spark ring turning
// 1.6 s a lap while an agent works (still under reduced motion, docs/polish.md "Agent working"), hover and press that
// never animate, the doc's focus ring, and the islands' Tab-hide pose and timings (140 ms in, 80 ms out). Parses the
// stylesheet: vitest stubs CSS imports. v2 (#460) adds the runs pill, tray, run cards, cards that wait on you, the
// check pass, the on-system score and option metrics (E11 RN-1 to RN-10, E15 RN-11 to RN-13): the last describe.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as k from "./css";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "runs.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = readFileSync(join(kit, "tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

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
      if (!head.startsWith("@")) out.set(head.replace(/\s+/g, " "), src.slice(open + 1, i));
      start = i + 1;
    } else if (src[i] === ";" && depth === 0) start = i + 1;
  }
  return out;
}
const top = rules(css);
const rule = (sel: string, from: Map<string, string> = top) => {
  const body = from.get(sel);
  if (body === undefined) throw new Error(`no rule ${sel}`);
  return body;
};
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();
const noPrefHead = "@media (prefers-reduced-motion: no-preference) {";
const noPref = rules(block(css, noPrefHead));
const reduceHead = "@media (prefers-reduced-motion: reduce) {";
const ring = "0 0 0 1px var(--paper), 0 0 0 3px var(--sel)";

describe("@inspa/kit run cards (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./runs.css"]).toBe("./runs.css");
    expect(pkg.files).toContain("runs.css");
  });

  it("row: centred 72 px above the bottom, cards 8 px apart, kept inside the window", () => {
    const runs = rule(".e-runs");
    expect(decl(runs, "position")).toBe("absolute");
    expect(decl(runs, "left")).toBe("50%");
    expect(decl(runs, "bottom")).toBe("72px");
    expect(decl(runs, "display")).toBe("flex");
    expect(decl(runs, "gap")).toBe("8px");
    expect(decl(runs, "max-width")).toBe("calc(100% - 24px)");
    // Centred with translate so the hidden pose's transform composes with it instead of replacing it.
    expect(decl(runs, "translate")).toBe("-50% 0");
    expect(decl(runs, "transform")).toBeUndefined();
  });

  it("card: 250 px, 10/12 padding at 10 px radius, sh-2 on paper, 12/16 type, 6 px between its lines", () => {
    const run = rule(".e-run");
    expect(decl(run, "width")).toBe("250px");
    expect(decl(run, "padding")).toBe("10px 12px");
    expect(decl(run, "border-radius")).toBe("10px");
    expect(decl(run, "background")).toBe("var(--paper)");
    expect(decl(run, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(run, "flex-direction")).toBe("column");
    expect(decl(run, "gap")).toBe("6px");
    expect(decl(run, "font")).toBe("var(--fw-regular) var(--fs-small) / 16px var(--sans)");
    expect(tokens).toMatch(/--fs-small:\s*12px;/);
    // A <button> card carries the browser's border and centred text: the card resets them.
    expect(decl(run, "border")).toBe("0");
    expect(decl(run, "text-align")).toBe("left");
  });

  it("head: an 8 px row whose title is 600 and ends in an ellipsis; the muted step line has tabular numbers", () => {
    const h = rule(".e-run .h");
    expect(decl(h, "display")).toBe("flex");
    expect(decl(h, "align-items")).toBe("center");
    expect(decl(h, "gap")).toBe("8px");
    const b = rule(".e-run .h b");
    expect(decl(b, "flex")).toBe("1");
    expect(decl(b, "font-weight")).toBe("var(--fw-semibold)");
    // The doc's overflow + ellipsis only truncates with nowrap and min-width: 0 inside a flex row.
    expect(decl(b, "overflow")).toBe("hidden");
    expect(decl(b, "text-overflow")).toBe("ellipsis");
    expect(decl(b, "white-space")).toBe("nowrap");
    expect(decl(b, "min-width")).toBe("0");
    const s = rule(".e-run .s");
    expect(decl(s, "color")).toBe("var(--muted)");
    // "step 2 of 3" -> "step 3 of 3" does not move the line.
    expect(decl(s, "font-variant-numeric")).toBe("tabular-nums");
    // The step line wraps, as in the doc, instead of cutting off the step count.
    expect(decl(s, "white-space")).toBeUndefined();
    expect(decl(s, "text-overflow")).toBeUndefined();
  });

  it("spark ring: 14 px, the three spark colours round a 4 px hole, no literal colour in the mask", () => {
    const r = rule(".e-ring");
    expect(decl(r, "width")).toBe("14px");
    expect(decl(r, "height")).toBe("14px");
    expect(decl(r, "flex")).toBe("none");
    expect(decl(r, "border-radius")).toBe("var(--r-pill)");
    expect(decl(r, "background")).toBe("conic-gradient(var(--spark-1), var(--spark-2), var(--spark-3), var(--spark-1))");
    expect(decl(r, "mask")).toBe("radial-gradient(circle, transparent 4px, black 5px)");
    expect(decl(r, "-webkit-mask")).toBe(decl(r, "mask"));
  });

  it("cost: mono 11 in ink-2 with tabular numbers", () => {
    const c = rule(".e-cost");
    expect(decl(c, "font")).toBe("var(--fw-regular) var(--fs-label) / 16px var(--mono)");
    expect(decl(c, "color")).toBe("var(--ink-2)");
    expect(decl(c, "font-variant-numeric")).toBe("tabular-nums");
    expect(tokens).toMatch(/--fs-label:\s*11px;/);
  });

  it("a card that opens its run: outline on hover and press, the doc's ring on keyboard focus, sh-2 kept", () => {
    expect(decl(rule(":is(button, a).e-run:hover"), "box-shadow")).toBe("0 0 0 1px var(--line-strong), var(--sh-2)");
    expect(decl(rule(":is(button, a).e-run:active"), "box-shadow")).toBe("0 0 0 1px var(--ink-2), var(--sh-2)");
    const focus = rule(":is(button, a).e-run:focus-visible");
    expect(decl(focus, "outline")).toBe("none");
    expect(decl(focus, "box-shadow")).toBe(`${ring}, var(--sh-2)`);
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
  });

  it("hidden, mounting and unmounting: faded and 8 px toward the bottom edge, no input when hidden", () => {
    const pose = rule(":is(.e-runs, .e-run):is([data-hidden], [data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("translateY(8px)");
    expect(decl(rule(".e-runs[data-hidden]"), "pointer-events")).toBe("none");
    expect(decl(rule(".e-runs[data-hidden]"), "visibility")).toBe("hidden");
  });

  it("motion: slides in 140 ms ease-out and leaves 80 ms ease-exit, as the islands and the bar do", () => {
    expect(decl(rule(":is(.e-runs, .e-run)", noPref), "transition")).toBe(
      "transform var(--dur-2) var(--ease-out), opacity var(--dur-2) var(--ease-out), visibility 0s",
    );
    expect(decl(rule(":is(.e-runs, .e-run):is([data-hidden], [data-ending-style])", noPref), "transition")).toBe(
      "transform var(--dur-1) var(--ease-exit), opacity var(--dur-1) var(--ease-exit), visibility 0s var(--dur-1)",
    );
    expect(tokens).toMatch(/--dur-2:\s*140ms;/);
    expect(tokens).toMatch(/--dur-1:\s*80ms;/);
  });

  it("agent working: the ring turns linearly, 1.6 s a lap, and only with motion allowed (the canvas aura replaced the comet)", () => {
    expect(decl(rule(".e-ring", noPref), "animation")).toBe("e-ring 1.6s linear infinite");
    expect(block(css, "@keyframes e-ring {").replace(/\s+/g, " ").trim()).toBe("to { transform: rotate(1turn); }");
    const canvas = readFileSync(join(kit, "canvas.css"), "utf8");
    expect(canvas).toMatch(/animation:\s*k-aura 3\.2s var\(--ease-in-out\) infinite alternate/);
    expect(canvas).not.toMatch(/k-comet/);
  });

  it("moves only transform and opacity, only inside no-preference, and never animates a hover or press", () => {
    // The one exception is the v2 tray's reduced-motion crossfade (#460), checked on its own below.
    const outside = css.replace(block(css, noPrefHead), "").replace(block(css, reduceHead), "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    for (const [sel, body] of noPref) {
      expect(sel).not.toMatch(/:hover|:active|:focus/);
      const t = decl(body, "transition") ?? "";
      for (const part of t.split(",").filter((p) => p.trim())) {
        expect(part.trim().split(/\s+/)[0]).toMatch(/^(?:transform|opacity|visibility)$/);
      }
    }
    // Every keyframe changes only transform or opacity.
    for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) {
      const frames = block(css, `@keyframes ${name} {`);
      for (const [, prop] of frames.matchAll(/([\w-]+)\s*:/g)) expect(prop).toMatch(/^(?:transform|opacity)$/);
    }
  });
});

// v2 (#460): runs fold into a pill and a tray (E11 RN-1 to RN-10), with the check pass, the on-system score and the
// option metrics of E15 (RN-11 to RN-13). Sizes from the master doc's project/editor2.css; tokens only; text AA in
// light, OS dark and .e-dark on the composited ground; the ring turns only without reduced motion.
describe("@inspa/kit v2 runs (#460)", () => {
  const reduce = rules(block(css, reduceHead));
  const themes = { light: k.light, dark: k.dark, eDark: k.eDark } as const;
  /** A value with its var() tokens resolved to their light values, so `var(--fs-small)` reads "12px". */
  const px = (v: string | undefined): string =>
    (v ?? "").replace(/var\((--[\w-]+)\)/g, (_, name: string) => px(k.light.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]));
  /** Contrast of a text token on a ground token (with an optional soft fill laid on it first), composited. */
  const on = (theme: string, text: string, ground: string, soft?: string) => {
    const base = k.colour(theme, ground);
    const bg = soft ? k.over(k.colour(theme, soft), base) : base;
    return k.contrast(k.over(k.colour(theme, text), bg), bg);
  };
  const each = (fn: (name: string, theme: string) => void) => {
    for (const [name, theme] of Object.entries(themes)) fn(name, theme);
  };

  it("reads only inspa tokens, each dark under the OS setting and .e-dark (Base UI's popup variables are local)", () => {
    expect(k.tokenProblems(css, ["--available-height", "--transform-origin"])).toEqual([]);
    // The tray's filter, the pill's dot and the group headers come from the shell and menu kits.
    expect(k.read("shell.css")).toMatch(/\.v-seg\s*\{/);
    expect(k.read("shell.css")).toMatch(/\.v-dot\s*\{/);
    expect(k.read("menu.css")).toMatch(/\.v-gh\s*\{/);
  });

  it("RN-1 runs pill: 30 px on paper with sh-2, 12 px counts in tabular numbers, 'needs you' last in --note", () => {
    const pill = rule(".v-runpill");
    expect(decl(pill, "height")).toBe("30px");
    expect(decl(pill, "padding")).toBe("0 12px 0 8px");
    expect(decl(pill, "gap")).toBe("8px");
    expect(decl(pill, "display")).toBe("inline-flex");
    expect(decl(pill, "border-radius")).toBe("var(--r-pill)");
    expect(decl(pill, "background")).toBe("var(--paper)");
    expect(decl(pill, "box-shadow")).toBe("var(--sh-2)");
    expect(px(decl(pill, "font"))).toMatch(/ 12px \/ 16px /);
    expect(decl(pill, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(pill, "white-space")).toBe("nowrap");
    const nd = rule(".v-runpill .nd");
    // Always last: every other count keeps order 0, whatever the markup order.
    expect(decl(nd, "order")).toBe("1");
    expect(decl(nd, "color")).toBe("var(--note)");
    expect(decl(nd, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(nd, "gap")).toBe("5px");
    expect(decl(rule(".v-runpill--fail"), "color")).toBe("var(--danger)");
    // Hover and press outline it; open draws E11's 2 px ink ring and comes after them, so it wins while open.
    expect(decl(rule(":is(button, a).v-runpill:hover"), "box-shadow")).toBe("var(--sh-2), 0 0 0 1px var(--line-strong)");
    expect(decl(rule(":is(button, a).v-runpill:active"), "box-shadow")).toBe("var(--sh-2), 0 0 0 1px var(--ink-2)");
    const open = ':is(button, a).v-runpill:is([aria-expanded="true"], [data-popup-open])';
    expect(decl(rule(open), "box-shadow")).toBe("var(--sh-2), 0 0 0 2px var(--ink)");
    expect(css.indexOf(open)).toBeGreaterThan(css.indexOf(":is(button, a).v-runpill:active"));
    expect(decl(rule(":is(button, a).v-runpill:focus-visible"), "box-shadow")).toBe("var(--focus-ring), var(--sh-2)");
    each((name, theme) => {
      expect(on(theme, "--ink", "--paper"), `count ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--note", "--paper"), `needs you ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--danger", "--paper"), `failed ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("RN-2 runs tray: 380 px above the pill, 60% of the window tall at most (50% under 760 px), scrolling", () => {
    const tray = rule(".v-tray");
    expect(decl(tray, "width")).toBe("380px");
    expect(decl(tray, "max-height")).toBe("min(60vh, var(--available-height, 60vh))");
    expect(decl(tray, "overflow-y")).toBe("auto");
    expect(decl(tray, "overscroll-behavior")).toBe("contain");
    expect(decl(tray, "padding")).toBe("10px");
    expect(decl(tray, "gap")).toBe("8px");
    expect(decl(tray, "flex-direction")).toBe("column");
    expect(px(decl(tray, "border-radius"))).toBe("12px");
    // On the floating ground like the kit's menus (paper in light, one step up in dark, #297), with sh-3.
    expect(decl(tray, "background")).toBe("var(--float)");
    expect(decl(tray, "box-shadow")).toBe("var(--sh-3)");
    // It grows from the pill below it unless Base UI names the corner.
    expect(decl(tray, "transform-origin")).toBe("var(--transform-origin, bottom left)");
    const short = rules(block(css, "@media (max-height: 759px) {")).get(".v-tray");
    expect(decl(short ?? "", "max-height")).toBe("min(50vh, var(--available-height, 50vh))");
    // Head: "Runs" and the Everyone / Mine filter (a .v-seg at 150 px, 24 px items).
    expect(decl(rule(".v-tray .hd b"), "flex")).toBe("1");
    expect(decl(rule(".v-tray .hd .v-seg"), "width")).toBe("150px");
    expect(decl(rule(".v-tray .hd .v-seg > *"), "height")).toBe("24px");
    expect(decl(rule(".v-tray .ctl"), "gap")).toBe("6px");
    // Group headers on .v-gh: Needs you, Running, Queued, Landed today; the folding one is a 24 px target.
    expect(decl(rule(".v-tray .v-gh"), "padding")).toBe("6px 2px 0");
    const fold = rule(".v-tray button.v-gh");
    expect(decl(fold, "min-height")).toBe("24px");
    expect(decl(fold, "width")).toBe("100%");
    expect(decl(rule(".v-tray button.v-gh:hover"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-tray button.v-gh:focus-visible"), "box-shadow")).toBe("var(--focus-ring-inset)");
    // Cards in the tray sit on the tray's ground, never a darker --paper well under it in dark ("lighter is closer").
    const inTray = rule(".v-tray :is(.v-run, .v-card), .v-tray .v-card .f:focus-visible");
    expect(decl(inTray, "background")).toBe(decl(tray, "background"));
    each((name, theme) => {
      // --paper is darker than --float in dark: the well QA saw. The rule above lifts the card to --float.
      if (name !== "light") expect(k.colour(theme, "--paper"), `paper differs from float ${name}`).not.toEqual(k.colour(theme, "--float"));
      for (const tok of ["--ink", "--ink-2", "--muted", "--note", "--danger"]) {
        expect(on(theme, tok, "--float"), `${tok} on a card in the tray ${name}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(on(theme, "--ink-2", "--fill"), `tag in the tray ${name}`).toBeGreaterThanOrEqual(4.5);
    });
    each((name, theme) => {
      expect(on(theme, "--ink", "--float"), `title ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--muted", "--float"), `group header ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--muted", "--fill"), `filter off ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--ink", "--paper"), `filter on ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("RN-2 motion: the tray opens on the menu tokens (80 ms scale .97 and fade) and only crossfades under reduce", () => {
    const pose = rule(".v-tray:is([data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("scale(0.97)");
    expect(decl(rule(".v-tray", noPref), "transition")).toBe("transform var(--dur-1) var(--ease-out), opacity var(--dur-1) var(--ease-out)");
    expect(decl(rule(".v-tray[data-ending-style]", noPref), "transition")).toBe(
      "transform var(--dur-1) var(--ease-exit), opacity var(--dur-1) var(--ease-exit)",
    );
    // The same motion as the kit's menus.
    const menu = rules(block(k.read("menu.css"), noPrefHead));
    expect(decl(menu.get(".v-menu") ?? "", "transition")).toBe(decl(rule(".v-tray", noPref), "transition"));
    // Reduced motion: opacity only, in place (no scale), so the meaning (it opened) stays and nothing moves.
    expect([...reduce.keys()].sort()).toEqual([".v-tray", ".v-tray:is([data-starting-style], [data-ending-style])"]);
    expect(decl(rule(".v-tray", reduce), "transition")).toBe("opacity 80ms linear");
    expect(decl(rule(".v-tray:is([data-starting-style], [data-ending-style])", reduce), "transform")).toBe("none");
    expect(block(css, reduceHead)).not.toMatch(/animation\s*:/);
  });

  it("RN-3 run card: 10/12 on paper with sh-1 and a line edge, a one-line title, muted meta, actions; need and dim", () => {
    const run = rule(".v-run");
    expect(decl(run, "padding")).toBe("10px 12px");
    expect(decl(run, "border-radius")).toBe("10px");
    expect(decl(run, "gap")).toBe("6px");
    expect(decl(run, "flex-direction")).toBe("column");
    expect(decl(run, "min-width")).toBe("0");
    expect(decl(run, "background")).toBe("var(--paper)");
    expect(decl(run, "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1px var(--line)");
    expect(px(decl(run, "font"))).toMatch(/ 12px \/ 16px /);
    expect(decl(rule(".v-run .h"), "gap")).toBe("8px");
    const b = rule(".v-run .h b");
    for (const [p, v] of [
      ["flex", "1"],
      ["min-width", "0"],
      ["overflow", "hidden"],
      ["text-overflow", "ellipsis"],
      ["white-space", "nowrap"],
    ] as const) {
      expect(decl(b, p), p).toBe(v);
    }
    const s = rule(".v-run .s");
    expect(decl(s, "color")).toBe("var(--muted)");
    expect(decl(s, "font-variant-numeric")).toBe("tabular-nums");
    const a = rule(":is(.v-run, .v-card) .a");
    expect(decl(a, "gap")).toBe("6px");
    expect(decl(a, "flex-wrap")).toBe("wrap");
    expect(decl(rule(".v-run--need"), "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1.5px var(--note)");
    // Dim (queued, stopped) never fades text: opacity .7 would put the muted meta at about 3:1.
    const dim = rule(".v-run--dim");
    expect(decl(dim, "opacity")).toBeUndefined();
    expect(decl(dim, "box-shadow")).toBe("inset 0 0 0 1px var(--line)");
    expect(decl(rule(".v-run--dim .h b"), "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-run--dim .h > :is(.v-ring, .v-ic)"), "opacity")).toBe("0.6");
    // A card that opens its run: hover and press change the edge; focus is the kit ring.
    expect(decl(rule(":is(button, a).v-run:hover"), "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1px var(--line-strong)");
    expect(decl(rule(":is(button, a).v-run:active"), "box-shadow")).toBe("var(--sh-1), inset 0 0 0 1px var(--ink-2)");
    expect(decl(rule(":is(button, a).v-run:focus-visible"), "box-shadow")).toMatch(/^var\(--focus-ring\), /);
    each((name, theme) => {
      expect(on(theme, "--ink", "--paper"), `title ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--ink-2", "--paper"), `dim title, cost ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--muted", "--paper"), `meta ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--ink-2", "--fill"), `tag ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("RN-3 ring, state discs, cost, tag and actions: 14 px ring and discs, mono cost, 20 px tag, 24 px actions", () => {
    const r = rule(".v-ring");
    expect(decl(r, "width")).toBe("14px");
    expect(decl(r, "height")).toBe("14px");
    expect(decl(r, "flex")).toBe("none");
    expect(decl(r, "background")).toBe("conic-gradient(var(--spark-1), var(--spark-2), var(--spark-3), var(--spark-1))");
    expect(decl(r, "mask")).toBe("radial-gradient(circle, transparent 4px, black 5px)");
    expect(decl(r, "-webkit-mask")).toBe(decl(r, "mask"));
    expect(decl(rule(".v-ring--q"), "background")).toBe("var(--line-strong)");
    const ic = rule(".v-ic");
    expect(decl(ic, "width")).toBe("14px");
    expect(decl(ic, "height")).toBe("14px");
    expect(decl(ic, "color")).toBe("var(--paper)");
    const discs = { "--need": "--note", "--ok": "--ok", "--warn": "--warn", "--danger": "--danger", "--stop": "--muted" };
    for (const [mod, token] of Object.entries(discs)) {
      expect(decl(rule(`.v-ic${mod}`), "background")).toBe(`var(${token})`);
      each((name, theme) => expect(on(theme, "--paper", token), `glyph on ${token} ${name}`).toBeGreaterThanOrEqual(4.5));
    }
    const cost = rule(".v-cost");
    expect(px(decl(cost, "font"))).toMatch(/ 11px \/ 16px "IBM Plex Mono"/);
    expect(decl(cost, "color")).toBe("var(--ink-2)");
    expect(decl(cost, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(cost, "flex")).toBe("none");
    const tag = rule(":is(.v-run, .v-card) .tag");
    expect(decl(tag, "height")).toBe("20px");
    expect(decl(tag, "padding")).toBe("0 7px");
    expect(decl(tag, "background")).toBe("var(--fill)");
    const act = rule(".v-act");
    expect(decl(act, "height")).toBe("24px");
    expect(decl(act, "padding")).toBe("0 8px");
    expect(px(decl(act, "border-radius"))).toBe("3px");
    expect(decl(act, "background")).toBe("var(--fill)");
    expect(decl(rule(".v-act:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-act:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-act--primary"), "background")).toBe("var(--ink)");
    expect(decl(rule(".v-act--primary"), "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-act--ghost"), "background")).toBe("transparent");
    expect(decl(rule(".v-act:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    expect(decl(rule('.v-act:is(:disabled, [aria-disabled="true"])'), "opacity")).toBe("0.45");
    each((name, theme) => {
      for (const g of ["--fill", "--fill-hover", "--fill-on"]) expect(on(theme, "--ink", g), `action on ${g} ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--on-ink", "--ink"), `primary ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--on-ink", "--ink-2"), `primary hover ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("RN-5, RN-6, RN-7, RN-10 cards: 12/14 on paper with sh-2; approval and question --note, merge --warn, failure --danger", () => {
    const card = rule(".v-card");
    expect(decl(card, "padding")).toBe("12px 14px");
    expect(px(decl(card, "border-radius"))).toBe("12px");
    expect(decl(card, "gap")).toBe("8px");
    expect(decl(card, "background")).toBe("var(--paper)");
    expect(decl(card, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(card, "color")).toBe("var(--ink-2)");
    expect(decl(card, "font")).toBe("var(--fw-regular) 12.5px / 18px var(--sans)");
    const t = rule(".v-card .t");
    expect(decl(t, "color")).toBe("var(--ink)");
    expect(px(decl(t, "font-size"))).toBe("13px");
    expect(decl(t, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-card--need"), "box-shadow")).toBe("var(--sh-2), inset 0 0 0 1.5px var(--note)");
    expect(decl(rule(".v-card--merge"), "box-shadow")).toBe("var(--sh-2), inset 0 0 0 1.5px var(--warn)");
    expect(decl(rule(".v-card--fail"), "box-shadow")).toBe("var(--sh-2), inset 0 0 0 1.5px var(--danger)");
    expect(decl(rule(".v-card--fail .t"), "color")).toBe("var(--danger)");
    expect(px(decl(rule(".v-card .e"), "font"))).toMatch(/ 11px \/ 16px "IBM Plex Mono"/);
    // Merge: the two versions side by side, the user's app on app white in both themes.
    expect(decl(rule(".v-card .ba"), "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
    const v = rule(".v-card .ba > *");
    expect(decl(v, "height")).toBe("60px");
    expect(decl(v, "background")).toBe("var(--white)");
    // Their labels are the app's ink (E11: #111827), a token that never flips: the card's --ink-2 would be 1.65:1 in dark.
    expect(decl(v, "color")).toBe("var(--app-ink)");
    expect(k.light).toMatch(/--app-ink:\s*#111827;/);
    expect(k.dark).not.toMatch(/--app-ink:/);
    expect(k.eDark).not.toMatch(/--app-ink:/);
    // Question: an answer field beside the quick answers, 28 px on the fill, the kit ring on focus.
    const f = rule(".v-card .f");
    expect(decl(f, "height")).toBe("28px");
    expect(decl(f, "background")).toBe("var(--fill)");
    expect(decl(rule(".v-card .f::placeholder"), "color")).toBe("var(--muted)");
    expect(decl(rule(".v-card .f:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
    each((name, theme) => {
      expect(on(theme, "--ink", "--paper"), `title ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--ink-2", "--paper"), `body ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--danger", "--paper"), `failure title ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--ink", "--fill"), `answer ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--app-ink", "--white"), `merge version label ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--muted", "--fill"), `placeholder ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("RN-11 check-pass rows: number, text, step ref; a pass in --ok and a miss in --danger, both in words", () => {
    const row = rule(".v-steps > *");
    expect(decl(row, "display")).toBe("grid");
    expect(decl(row, "grid-template-columns")).toBe("22px minmax(0, 1fr) auto");
    expect(decl(row, "gap")).toBe("10px");
    expect(decl(row, "padding")).toBe("8px 0");
    expect(decl(row, "border-top")).toBe("1px solid var(--line)");
    expect(decl(rule(".v-steps > :first-child"), "border-top")).toBe("0");
    expect(decl(rule(".v-steps"), "font")).toBe("var(--fw-regular) 12.5px / 18px var(--sans)");
    expect(decl(rule(".v-steps b"), "color")).toBe("var(--ink)");
    const ref = rule(".v-steps .r");
    expect(px(decl(ref, "font"))).toMatch(/ 11px \/ 18px "IBM Plex Mono"/);
    expect(decl(ref, "color")).toBe("var(--muted)");
    // Never colour only: both are semibold words ("On-system 100%", "Retry"), and neither breaks.
    for (const [sel, token] of [
      [".v-steps .ok", "var(--ok)"],
      [".v-steps .no", "var(--danger)"],
    ] as const) {
      expect(decl(rule(sel), "color")).toBe(token);
      expect(decl(rule(sel), "font-weight")).toBe("var(--fw-semibold)");
      expect(decl(rule(sel), "white-space")).toBe("nowrap");
    }
    expect(decl(rule(".v-steps > .retry b"), "color")).toBe("var(--warn-text)");
    each((name, theme) => {
      for (const tok of ["--ink", "--ink-2", "--muted", "--ok", "--danger", "--warn-text"]) {
        expect(on(theme, tok, "--paper"), `${tok} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  it("RN-12 on-system score: a 20 px --ok chip with a mono number; --miss in warn; Simple hides the number", () => {
    const sc = rule(".v-score");
    expect(decl(sc, "height")).toBe("20px");
    expect(decl(sc, "background")).toBe("var(--ok-soft)");
    expect(decl(sc, "color")).toBe("var(--ok-text)");
    const n = rule(".v-score .n");
    expect(decl(n, "font-family")).toBe("var(--mono)");
    expect(decl(n, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-score--miss"), "background")).toBe("var(--warn-soft)");
    expect(decl(rule(".v-score--miss"), "color")).toBe("var(--warn-text)");
    // Simple is a modifier on the same chip ("Checked" / "Needs a look", no score), not a second component.
    expect(decl(rule(".v-score--simple .n"), "display")).toBe("none");
    expect([...top.keys()].filter((sel) => sel.includes("simple"))).toEqual([".v-score--simple .n"]);
    each((name, theme) => {
      expect(on(theme, "--ok-text", "--paper", "--ok-soft"), `score ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--warn-text", "--paper", "--warn-soft"), `needs a look ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("RN-13 option metrics: three columns that line up, on --raised, mono metrics, a miss in --danger", () => {
    const row = rule(".v-metrics");
    expect(decl(row, "display")).toBe("grid");
    expect(decl(row, "grid-template-columns")).toBe("repeat(3, minmax(0, 1fr))");
    expect(decl(row, "gap")).toBe("10px");
    const m = rule(".v-metric");
    expect(decl(m, "padding")).toBe("12px");
    expect(px(decl(m, "border-radius"))).toBe("8px");
    expect(decl(m, "background")).toBe("var(--raised)");
    expect(decl(m, "gap")).toBe("6px");
    expect(px(decl(m, "font"))).toMatch(/ 12px \/ 17px /);
    // One-line option names, so every option's metrics start on the same line.
    expect(decl(rule(".v-metric b"), "white-space")).toBe("nowrap");
    expect(px(decl(rule(".v-metric b"), "font-size"))).toBe("13px");
    const mono = rule(".v-metric .m");
    expect(px(decl(mono, "font"))).toMatch(/ 11px \/ 17px "IBM Plex Mono"/);
    expect(decl(mono, "font-variant-numeric")).toBe("tabular-nums");
    // Each metric is one line, so the options line up even when each sits under its own frame.
    expect(decl(mono, "white-space")).toBe("nowrap");
    expect(decl(mono, "text-overflow")).toBe("ellipsis");
    expect(decl(rule(".v-metric .no"), "color")).toBe("var(--danger)");
    each((name, theme) => {
      for (const tok of ["--ink", "--ink-2", "--danger"]) expect(on(theme, tok, "--raised"), `${tok} ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("the ring turns 1.6 s a lap while working, never queued, and stands still under reduced motion", () => {
    expect(decl(rule(".v-ring:not(.v-ring--q)", noPref), "animation")).toBe("v-ring 1.6s linear infinite");
    expect(block(css, "@keyframes v-ring {").replace(/\s+/g, " ").trim()).toBe("to { transform: rotate(1turn); }");
    // Outside no-preference nothing animates, so under reduce the ring is a still spark ring.
    expect(css.replace(block(css, noPrefHead), "")).not.toMatch(/animation\s*:/);
    // Hover and press never animate: no v2 transition on a pill, a card or an action.
    for (const sel of noPref.keys()) expect(sel).not.toMatch(/v-(?:runpill|run|act|card)\b/);
  });
});
