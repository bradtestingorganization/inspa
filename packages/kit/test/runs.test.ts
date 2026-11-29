// The run cards (#313): @inspa/kit/runs.css draws the E00 overhaul's runs above the command bar with the master doc's
// sizes (project/editor.css: e-runs, e-run, e-ring, e-cost), on the inspa tokens only, with the spark ring turning
// 1.6 s a lap while an agent works (still under reduced motion, docs/polish.md "Agent working"), hover and press that
// never animate, the doc's focus ring, and the islands' Tab-hide pose and timings (140 ms in, 80 ms out). Parses the
// stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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

  it("agent working: the ring turns linearly, 1.6 s a lap like the canvas comet, and only with motion allowed", () => {
    expect(decl(rule(".e-ring", noPref), "animation")).toBe("e-ring 1.6s linear infinite");
    expect(block(css, "@keyframes e-ring {").replace(/\s+/g, " ").trim()).toBe("to { transform: rotate(1turn); }");
    const comet = readFileSync(join(kit, "canvas.css"), "utf8");
    expect(comet).toMatch(/animation:\s*k-comet 1\.6s linear infinite/);
  });

  it("moves only transform and opacity, only inside no-preference, and never animates a hover or press", () => {
    const outside = css.replace(block(css, noPrefHead), "");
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
