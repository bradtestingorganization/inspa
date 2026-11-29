// Drag from the Library (#725): @inspa/kit/drag.css draws the drag ghost (E02 layer 10), the empty draft's drop area
// (E04 FR-9), the drop targets on a frame (E08 PN-5, PN-7) and the drag cursors (POL-Feel). The ghost never takes the
// pointer and never transitions its position (POL-Motion: it follows the pointer with no lag); strokes are one device
// pixel at any zoom; every animation sits inside prefers-reduced-motion: no-preference. Parses the stylesheet: vitest
// stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, decl, kit, read, ruleOf, rules } from "./css";

const css = read("drag.css");
const rule = ruleOf(css);
const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
/** The sheet with every at-rule block taken out: what applies under reduced motion. */
function outsideAtRules(src: string): string {
  let out = "";
  let depth = 0;
  let inAt = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (!inAt && depth === 0 && c === "@") inAt = true;
    if (c === "{") depth++;
    if (!inAt) out += c;
    if (c === "}" && --depth === 0 && inAt) inAt = false;
  }
  return out;
}

describe("@inspa/kit drag from the Library (#725)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./drag.css"]).toBe("./drag.css");
    expect(pkg.files).toContain("drag.css");
  });

  it("the ghost is on layer 10, never takes the pointer and never transitions its position", () => {
    const g = rule(".v-dragghost");
    expect(decl(g, "z-index")).toBe("10");
    expect(decl(g, "position")).toBe("fixed");
    expect(decl(g, "pointer-events")).toBe("none");
    expect(decl(g, "transition")).toBe("none");
    expect(decl(g, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(g, "background")).toBe("var(--float)");
    // Only the cancel's snap back moves the transform; the ghost while dragging and the drop fade are opacity only.
    for (const [sel, body] of rules(motion)) {
      const t = decl(body, "transition") ?? "";
      if (sel !== '.v-dragghost[data-phase="cancel"]') expect(t, sel).not.toMatch(/transform|all/);
    }
    expect(decl(ruleOf(motion)(".v-dragghost:not([data-phase])"), "animation")).toBe("v-dragghost-in var(--dur-1) linear");
    expect(decl(ruleOf(motion)('.v-dragghost[data-phase="out"]'), "transition")).toBe("opacity 60ms linear");
    expect(decl(ruleOf(motion)('.v-dragghost[data-phase="drop"]'), "transition")).toBe("opacity var(--dur-2) var(--ease-exit)");
  });

  it("dims to 60% where it can't drop, and fades out when it ends", () => {
    expect(decl(rule('.v-dragghost[data-drop="none"]'), "opacity")).toBe("0.6");
    expect(decl(rule('.v-dragghost:is([data-phase="drop"], [data-phase="cancel"], [data-phase="out"])'), "opacity")).toBe("0");
  });

  it("has a count badge for several items", () => {
    const c = rule(".v-dragghost .c");
    expect(decl(c, "background")).toBe("var(--ink)");
    expect(decl(c, "color")).toBe("var(--on-ink)");
  });

  it("the drop area and drop-target strokes are one device pixel at every zoom", () => {
    const d = rule(".v-dropin");
    expect(decl(d, "--v-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(d, "border")).toBe("var(--v-px) dashed color-mix(in srgb, currentColor 30%, transparent)");
    const t = rule(".k-droptarget");
    expect(decl(t, "--k-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(t, "border")).toBe("var(--k-px) solid var(--k-color)");
    expect(decl(t, "--k-color")).toBe("var(--sel)");
    expect(decl(t, "pointer-events")).toBe("none");
  });

  it("the drop area takes --sel and its fill on drag-over; the swap target is washed", () => {
    const over = rule(".v-dropin[data-over]");
    expect(decl(over, "border-color")).toBe("var(--sel)");
    expect(decl(over, "background")).toBe("var(--sel-soft)");
    expect(decl(rule(".k-droptarget--swap"), "background")).toBe("var(--sel-soft)");
  });

  it("has the four cursors: grab on the card, grabbing while dragging, copy over a target, not-allowed elsewhere", () => {
    expect(read("rail.css")).toMatch(/:is\(button, a, \[draggable="true"\]\)\.v-libc \{ cursor: grab; \}/);
    expect(decl(rule('.v-assets > :is(button, a, [draggable="true"])'), "cursor")).toBe("grab");
    expect(decl(rule("[data-libdrag], [data-libdrag] *"), "cursor")).toBe("grabbing !important");
    expect(decl(rule('[data-libdrag="copy"], [data-libdrag="copy"] *'), "cursor")).toBe("copy !important");
    expect(decl(rule('[data-libdrag="none"], [data-libdrag="none"] *'), "cursor")).toBe("not-allowed !important");
  });

  it("reduced motion removes every animation: nothing outside no-preference animates or transitions", () => {
    const still = outsideAtRules(css);
    expect(still).not.toMatch(/animation\s*:/);
    for (const m of still.matchAll(/transition\s*:\s*([^;]+);/g)) expect(m[1]?.trim()).toBe("none");
    expect(css).not.toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it("uses only the inspa tokens for colour", () => {
    const colours = css.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) ?? [];
    expect(colours).toEqual([]);
  });
});
