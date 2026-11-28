// The live mark is the inspa mark (#133, master doc › DS-Canvas › The live mark): the brand's small cut, its frame still
// and its spiral in ink at rest; while an agent works the spiral turns in the spark colours, and stays still in them
// under reduced motion. Dark uses the on-dark art. These read the stylesheet and the art in assets/live-mark/.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8");
const css = read("live-mark.css").replace(/\/\*[\s\S]*?\*\//g, "");
const brand = readFileSync(join(here, "../../../brand/inspa-mark-small.svg"), "utf8");
const art = (f: string) => read(`assets/live-mark/${f}`);

/** The body of the first rule whose selector is exactly `sel`. */
const rule = (src: string, sel: string) => {
  for (const m of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1]!.trim() === sel) return m[2]!.replace(/\s+/g, " ").trim();
  return "";
};
const mediaBlock = (src: string, query: string) => {
  const start = src.indexOf(`@media ${query}`);
  if (start < 0) return "";
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  return "";
};
const numbers = (s: string) => (s.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

describe("the live mark is the inspa mark (#133)", () => {
  it("is drawn from the brand's small cut: the same viewBox, frame, handles and spiral", () => {
    const view = numbers(/viewBox="([^"]+)"/.exec(brand)![1]!);
    for (const f of ["frame.svg", "frame-on-dark.svg", "spiral.svg"]) expect(numbers(/viewBox="([^"]+)"/.exec(art(f))![1]!), f).toEqual(view);
    const spiral = (svg: string) => numbers(/<path d="(M[\d. ]+A[^"]+)"/.exec(svg)![1]!);
    expect(spiral(art("spiral.svg"))).toEqual(spiral(brand));
    const frame = (svg: string) => numbers(/<path d="(M[\d. ]+H[^"]+)"/.exec(svg)![1]!);
    for (const f of ["frame.svg", "frame-on-dark.svg"]) {
      expect(frame(art(f)), f).toEqual(frame(brand));
      expect(art(f).match(/<rect /g), `${f}: the selection and its four handles`).toHaveLength(5);
      expect(art(f), `${f}: the frame holds no spiral`).not.toMatch(/A\d/);
    }
  });

  it("uses the brand's colours: ink and selection blue on light, warm white and the lifted blue on dark", () => {
    expect(art("frame.svg")).toContain('stroke="#1c1b18"');
    expect(art("frame.svg")).toContain('stroke="#2f5bff"');
    expect(art("frame-on-dark.svg")).toContain('stroke="#f2f0ea"');
    expect(art("frame-on-dark.svg")).toContain('stroke="#5b7dff"');
    // The spiral is a mask: one colour, and the stylesheet paints it.
    expect(new Set(art("spiral.svg").match(/#[0-9a-f]{3,6}\b/gi))).toEqual(new Set(["#000"]));
  });

  it("frames with the art on ::before and masks the spiral on ::after", () => {
    expect(rule(css, ".ip-live")).toContain('--ip-live-frame: url("./assets/live-mark/frame.svg")');
    expect(rule(css, ".ip-live::before")).toBe("background: var(--ip-live-frame) center / contain no-repeat;");
    const spiral = rule(css, ".ip-live::after");
    expect(spiral).toContain('mask: url("./assets/live-mark/spiral.svg") center / contain no-repeat');
    // At rest the spiral is ink; it turns about the frame's centre, (50, 50) in the 14.5..89.5 viewBox.
    expect(spiral).toContain("background: var(--ip-text)");
    expect(spiral).toContain("transform-origin: 47.333% 47.333%");
  });

  it("turns about the frame's centre, (50, 50): the master doc's 47.5% in the large cut, 47.333% in this small cut (#201)", () => {
    const at = (svg: string, pct: number) => {
      const [x, , w] = numbers(/viewBox="([^"]+)"/.exec(svg)![1]!);
      return x! + (w! * pct) / 100;
    };
    const origin = numbers(/transform-origin: ([^;]+);/.exec(rule(css, ".ip-live::after"))![1]!);
    expect(origin).toHaveLength(2);
    for (const pct of origin) expect(at(art("spiral.svg"), pct)).toBeCloseTo(50, 1);
    // The master doc's 47.5% 47.5% (POL-Motion › Agent working) names the same point in the large cut's viewBox.
    const large = readFileSync(join(here, "../../../brand/inspa-spiral-working.svg"), "utf8");
    expect(at(large, 47.5)).toBeCloseTo(50, 1);
  });

  it("follows the OS and the pinned chrome theme to the on-dark art", () => {
    const dark = '--ip-live-frame: url("./assets/live-mark/frame-on-dark.svg");';
    expect(rule(mediaBlock(css, "(prefers-color-scheme: dark)"), ':root:not([data-theme="light"]) .ip-live')).toBe(dark);
    expect(rule(css, ':root[data-theme="dark"] .ip-live')).toBe(dark);
  });

  it("winds in the spark colours while busy, and only then; still under reduced motion", () => {
    expect(rule(css, '.ip-live[data-state="busy"]::after')).toMatch(/^background: linear-gradient\(135deg, var\(--ip-spark-1\) [\d.]+%, var\(--ip-spark-2\) [\d.]+%, var\(--ip-spark-3\) [\d.]+%\);$/);
    expect(css.match(/--ip-spark-/g)).toHaveLength(3);
    const motion = mediaBlock(css, "(prefers-reduced-motion: no-preference)");
    // POL-Motion › Agent working (#201): the spiral turns once per 2.4 s, slower than the comet's 1.6 s lap.
    expect(rule(motion, '.ip-live[data-state="busy"]::after')).toBe("animation: ip-wind 2.4s linear infinite;");
    // Nothing animates outside that block, so with reduced motion the spark spiral stays still.
    expect(css.replace(motion, "")).not.toMatch(/animation:/);
    expect(motion).not.toMatch(/::before/);
  });

  it("keeps warn, unknown and error readable, and none of them moves", () => {
    expect(rule(css, '.ip-live[data-state="warn"]::after')).toBe("background: var(--ip-warn);");
    expect(rule(css, '.ip-live[data-state="unknown"]::after')).toBe("background: var(--ip-border-strong);");
    expect(rule(css, '.ip-live[data-state="error"]::after')).toBe("background: var(--ip-danger);");
    expect(mediaBlock(css, "(prefers-reduced-motion: no-preference)")).not.toMatch(/warn|unknown|error/);
  });

  it("puts the mark in the top bar at 24 px", () => {
    expect(rule(read("inspa-home.css").replace(/\/\*[\s\S]*?\*\//g, ""), ".ip-inspa-home .ip-live")).toBe("width: var(--ip-space-24); height: var(--ip-space-24);");
  });
});
