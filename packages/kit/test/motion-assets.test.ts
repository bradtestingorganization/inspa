// Motion assets (#726, P2-10): @inspa/kit/motion-assets.css draws the motion element's player bar, the motion marker,
// the inspector's Motion section and the curve preview; @inspa/kit/motion gives the token picker's options
// (motionTokens), the curve drawing (motionCurvePath) and its CSS timing (motionTiming). Master doc › PANEL-Actions ›
// P2-10, POL-Motion › Motion tokens, E09 (IN-13, IN-14). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dur, ease, motionCurvePath, motionTiming, motionTokens, parseBezier, sampleSpring, spring } from "../motion.js";
import { decl, kit, read, ruleOf, rules, tokenProblems, tokens } from "./css";

const raw = readFileSync(join(kit, "motion-assets.css"), "utf8");
const css = read("motion-assets.css");
const rule = ruleOf(css);

/** Literal --dur-* and --ease-* in tokens.css's :root (the first declaration of each). */
function tokenLiterals(): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tokens.matchAll(/(--(?:dur|ease)-[\w-]+)\s*:\s*([^;]+);/g)) {
    if (!out.has(m[1]!) && !m[2]!.trim().startsWith("var(")) out.set(m[1]!, m[2]!.trim());
  }
  return out;
}
/** Every `M x y` / `L x y` / `C …` point of a path. */
const points = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);

describe("@inspa/kit/motion-assets.css (#726)", () => {
  it("is exported and shipped", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8"));
    expect(pkg.exports["./motion-assets.css"]).toBe("./motion-assets.css");
    expect(pkg.files).toContain("motion-assets.css");
  });

  it("documents and draws every part of the markup contract", () => {
    for (const cls of [
      "k-motion",
      "k-mbtn",
      "k-mloop",
      "k-mtrack",
      "k-mfill",
      "k-mhead",
      "k-mtime",
      "k-minputs",
      "k-minput",
      "k-mnote",
      "k-mmark",
      "v-kind--motion",
      "v-sec--motion",
      "v-curve",
      "v-curve-sw",
    ]) {
      expect(raw.slice(0, raw.indexOf("*/")), `${cls} in the header`).toMatch(new RegExp(`class="[^"]*\\b${cls}\\b`));
      expect(css, `${cls} has a rule`).toMatch(new RegExp(`\\.${cls}[\\s.:,>{\\[]`));
    }
  });

  it("strokes the player bar one device pixel at any zoom", () => {
    expect(decl(rule(".k-motion"), "--k-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(rule(".k-motion"), "box-shadow")).toMatch(/^0 0 0 var\(--k-px\) var\(--line\)/);
    expect(decl(rule(".k-mtrack::before"), "height")).toBe("calc(2 * var(--k-px))");
    expect(decl(rule(".k-mfill"), "height")).toBe("calc(2 * var(--k-px))");
    expect(decl(rule(".k-minputs"), "border-left")).toBe("var(--k-px) solid var(--line)");
    expect(decl(rule(".k-minput"), "box-shadow")).toContain("var(--k-px)");
    // No literal 1px stroke anywhere on the bar.
    for (const [sel, body] of rules(css)) {
      if (/\.k-m|\.k-motion/.test(sel)) expect(body, sel).not.toMatch(/(border|box-shadow)[^;]*\b1px\b/);
    }
  });

  it("shows the time in mono tabular numbers, and the playhead from --k-t on transform", () => {
    expect(decl(rule(".k-mtime"), "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".k-mtime"), "font-family")).toBe("var(--mono)");
    expect(decl(rule(".k-mfill"), "transform")).toBe("scaleX(var(--k-t))");
    expect(decl(rule(".k-mhead"), "transform")).toBe("translateX(calc(var(--k-t) * 100%))");
    expect(decl(rule(".k-mhead"), "left")).toBeUndefined();
  });

  it("says Paused · reduced motion only with [data-reduced]", () => {
    expect(decl(rule(".k-mnote"), "display")).toBe("none");
    expect(decl(rule(".k-motion[data-reduced] > .k-mnote"), "display")).toBe("inline");
  });

  it("reads only inspa tokens that turn dark under .e-dark too", () => {
    expect(tokenProblems(css, ["--k-px", "--k-t", "--k-zoom", "--v-curve-dur", "--v-curve-ease"])).toEqual([]);
  });

  it("animates nothing outside prefers-reduced-motion: no-preference, nothing on hover, and only transform", () => {
    for (const [sel, body] of rules(css)) {
      expect(body, sel).not.toMatch(/(^|[;\s])(animation|transition)\s*:/);
    }
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(motion).toMatch(/animation: v-curve-x/);
    expect(css).not.toMatch(/:hover[^{]*\{[^}]*(animation|transition)/);
    for (const m of css.matchAll(/@keyframes [\w-]+ \{([\s\S]*?\})\s*\}/g)) {
      for (const p of m[1]!.matchAll(/([\w-]+)\s*:/g)) expect(p[1]).toBe("transform");
    }
  });
});

describe("@inspa/kit/motion: the Motion section's helpers (#726)", () => {
  const css = tokenLiterals();

  it("offers every duration token of tokens.css, shortest first, with its ms from dur", () => {
    const names = [...css.keys()].filter((n) => n.startsWith("--dur-"));
    expect(motionTokens.duration.map((o) => o.token)).toEqual(names);
    for (const o of motionTokens.duration) expect(`${o.ms}ms`, o.token).toBe(css.get(o.token));
    expect(motionTokens.duration.map((o) => o.ms)).toEqual([
      ...[dur.instant, dur[1], dur[2], dur[3], dur[4], dur.settle],
      ...[dur.snap, dur.glide, dur.soft, dur.camera, dur.fade],
    ]);
  });

  it("offers every easing of tokens.css as the same curve, then the three springs from motion.js", () => {
    const eases = motionTokens.easing.filter((o) => o.value !== undefined);
    expect(eases.map((o) => o.token)).toEqual([...css.keys()].filter((n) => n.startsWith("--ease-")));
    for (const o of eases) expect(parseBezier(o.value!), o.token).toEqual(parseBezier(css.get(o.token)!));
    expect(eases.map((o) => o.value)).toEqual([ease.out, ease.inOut, ease.exit]);
    const springs = motionTokens.easing.filter((o) => o.spring !== undefined);
    expect(springs.map((o) => o.token)).toEqual(["spring.camera", "spring.cursor", "spring.pick"]);
    expect(springs.map((o) => o.spring)).toEqual([spring.camera, spring.cursor, spring.pick]);
    // The same objects, not copies: one source.
    expect(springs[0]!.spring).toBe(spring.camera);
  });

  it("draws a cubic-bezier from the bottom-left to the top-right", () => {
    expect(motionCurvePath(ease.out)).toBe("M0 48 C24 9.6 24 0 120 0");
    expect(motionCurvePath(ease.inOut, 120, 48)).toBe("M0 48 C78 48 42 0 120 0");
    expect(motionCurvePath("linear")).toBe("M0 48 L120 0");
    expect(motionCurvePath("steps(4)")).toBeNull();
  });

  it("draws each spring from (0, h) to (w, 0) and never above the top edge", () => {
    for (const [name, s] of Object.entries(spring)) {
      const d = motionCurvePath(s, 120, 48)!;
      const p = points(d);
      expect(p[0], name).toEqual([0, 48]);
      expect(p[p.length - 1], name).toEqual([120, 0]);
      expect(p.length, name).toBe(sampleSpring(s).length);
      for (const [x, y] of p) {
        expect(y, `${name} overshoot`).toBeGreaterThanOrEqual(0);
        expect(y, name).toBeLessThanOrEqual(48);
        expect(x, name).toBeLessThanOrEqual(120);
      }
      // Progress only goes up: y only goes down.
      for (let i = 1; i < p.length; i++) expect(p[i]![1], name).toBeLessThanOrEqual(p[i - 1]![1]);
    }
  });

  it("times a CSS curve by the field's duration and a spring as linear() over its settle time", () => {
    expect(motionTiming(ease.out, dur[3])).toEqual({ easing: ease.out, ms: 220 });
    const t = motionTiming(spring.pick);
    expect(t.easing).toMatch(/^linear\(0, [\d., ]+, 1\)$/);
    expect(t.ms).toBe(Math.round(((sampleSpring(spring.pick).length - 1) * 1000) / 60));
    expect(t.ms).toBeGreaterThan(200);
    expect(t.ms).toBeLessThan(400);
  });
});
