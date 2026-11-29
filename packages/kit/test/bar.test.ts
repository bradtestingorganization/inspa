// The command bar (#313): @inspa/kit/bar.css draws the E00 overhaul's tools-and-omnibar capsule with the master doc's
// sizes (project/editor.css: e-bar, e-tool, e-cmd, e-x3, e-go), on the inspa tokens only, with hover and press that
// never animate, the doc's focus ring, and the islands' Tab-hide pose and timings (140 ms in, 80 ms out, transform and
// opacity only, inside no-preference). Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "bar.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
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

describe("@inspa/kit command bar (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./bar.css"]).toBe("./bar.css");
    expect(pkg.files).toContain("bar.css");
  });

  it("capsule: 14 px radius, sh-2 on paper, 6 px padding, 4 px gap, centred 16 px above the bottom", () => {
    const bar = rule(".e-bar");
    expect(decl(bar, "border-radius")).toBe("14px");
    expect(decl(bar, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(bar, "background")).toBe("var(--paper)");
    expect(decl(bar, "padding")).toBe("6px");
    expect(decl(bar, "gap")).toBe("4px");
    expect(decl(bar, "position")).toBe("absolute");
    expect(decl(bar, "left")).toBe("50%");
    expect(decl(bar, "bottom")).toBe("16px");
    // Centred with translate so the hidden pose's transform composes with it instead of replacing it.
    expect(decl(bar, "translate")).toBe("-50% 0");
    expect(decl(bar, "transform")).toBeUndefined();
  });

  it("tools: 34 px at 9 px radius, 16 px icons, the current one in ink; hover and press change the fill", () => {
    const tool = rule(".e-tool");
    expect(decl(tool, "width")).toBe("34px");
    expect(decl(tool, "height")).toBe("34px");
    expect(decl(tool, "border-radius")).toBe("9px");
    expect(decl(tool, "color")).toBe("var(--ink-2)");
    // A <button> carries the browser's (and packages/ui kit.css's) fill and border: the tool resets them.
    expect(decl(tool, "background")).toBe("transparent");
    expect(decl(tool, "border")).toBe("0");
    expect(decl(rule(".e-tool svg"), "width")).toBe("16px");
    expect(decl(rule(".e-tool:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".e-tool:active"), "background")).toBe("var(--fill-on)");
    const on = rule(':is(.e-tool--on, .e-tool[aria-pressed="true"]), :is(.e-tool--on, .e-tool[aria-pressed="true"]):is(:hover, :active)');
    expect(decl(on, "background")).toBe("var(--ink)");
    expect(decl(on, "color")).toBe("var(--on-ink)");
    expect(decl(rule(".e-vsep"), "height")).toBe("20px");
    expect(decl(rule(".e-vsep"), "background")).toBe("var(--line)");
  });

  it("omnibar field: 440 x 34 at 9 px radius on the fill, typed text in ink, the doc's ring while its text has focus", () => {
    const cmd = rule(".e-cmd");
    expect(decl(cmd, "width")).toBe("440px");
    expect(decl(cmd, "height")).toBe("34px");
    expect(decl(cmd, "border-radius")).toBe("9px");
    expect(decl(cmd, "padding")).toBe("0 6px 0 10px");
    expect(decl(cmd, "gap")).toBe("8px");
    expect(decl(cmd, "background")).toBe("var(--fill)");
    expect(decl(cmd, "color")).toBe("var(--muted)");
    expect(decl(rule(".e-cmd .t"), "color")).toBe("var(--ink)");
    expect(decl(rule(".e-cmd :is(input, textarea)"), "background")).toBe("transparent");
    expect(decl(rule(".e-cmd :is(input, textarea)"), "color")).toBe("var(--ink)");
    expect(decl(rule(".e-cmd :is(input, textarea)::placeholder"), "color")).toBe("var(--muted)");
    // Focus on ×3 or send inside the field rings that button, not the field too.
    const focused = rule(".e-cmd:has(:is(input, textarea):focus)");
    expect(decl(focused, "box-shadow")).toBe(ring);
    expect(decl(focused, "background")).toBe("var(--paper)");
    expect(css).not.toMatch(/\.e-cmd:focus-within/);
  });

  it("×3 chip: 24 px at 6 px radius, mono 600 11 on paper with a hairline that survives focus", () => {
    const x3 = rule(".e-x3");
    expect(decl(x3, "height")).toBe("24px");
    expect(decl(x3, "border-radius")).toBe("6px");
    expect(decl(x3, "padding")).toBe("0 7px");
    expect(decl(x3, "background")).toBe("var(--paper)");
    expect(decl(x3, "box-shadow")).toBe("inset 0 0 0 1px var(--line-strong)");
    expect(decl(x3, "font")).toBe("var(--fw-semibold) var(--fs-label) / 1 var(--mono)");
    expect(tokens).toMatch(/--fw-semibold:\s*600;/);
    expect(tokens).toMatch(/--fs-label:\s*11px;/);
    expect(decl(rule(".e-x3:focus-visible"), "box-shadow")).toBe(`inset 0 0 0 1px var(--line-strong), ${ring}`);
  });

  it("send: 26 px at 7 px radius in ink; the doc's ring on keyboard focus; dimmed and inert when disabled", () => {
    const go = rule(".e-go");
    expect(decl(go, "width")).toBe("26px");
    expect(decl(go, "height")).toBe("26px");
    expect(decl(go, "border-radius")).toBe("7px");
    expect(decl(go, "background")).toBe("var(--ink)");
    expect(decl(go, "color")).toBe("var(--on-ink)");
    expect(decl(rule(".e-go:hover, .e-go:active"), "background")).toBe("var(--ink-2)");
    expect(decl(rule(":is(.e-tool, .e-go):focus-visible"), "box-shadow")).toBe(ring);
    const disabled = rule(':is(.e-tool, .e-x3, .e-go):is(:disabled, [aria-disabled="true"])');
    expect(decl(disabled, "opacity")).toBe("0.45");
    expect(decl(disabled, "pointer-events")).toBe("none");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
  });

  it("hidden, mounting and unmounting: faded and 8 px toward the bottom edge, no input when hidden", () => {
    const pose = rule(".e-bar:is([data-hidden], [data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("translateY(8px)");
    expect(decl(rule(".e-bar[data-hidden]"), "pointer-events")).toBe("none");
    expect(decl(rule(".e-bar[data-hidden]"), "visibility")).toBe("hidden");
  });

  it("motion: slides in 140 ms ease-out and leaves 80 ms ease-exit, as the islands do", () => {
    expect(decl(rule(".e-bar", noPref), "transition")).toBe(
      "transform var(--dur-2) var(--ease-out), opacity var(--dur-2) var(--ease-out), visibility 0s",
    );
    expect(decl(rule(".e-bar:is([data-hidden], [data-ending-style])", noPref), "transition")).toBe(
      "transform var(--dur-1) var(--ease-exit), opacity var(--dur-1) var(--ease-exit), visibility 0s var(--dur-1)",
    );
    expect(tokens).toMatch(/--dur-2:\s*140ms;/);
    expect(tokens).toMatch(/--dur-1:\s*80ms;/);
  });

  it("moves only transform and opacity, only inside no-preference, and never animates a hover or press", () => {
    const outside = css.replace(block(css, noPrefHead), "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    for (const [sel, body] of noPref) {
      expect(sel).not.toMatch(/:hover|:active/);
      const t = decl(body, "transition") ?? "";
      for (const part of t.split(",")) expect(part.trim().split(/\s+/)[0]).toMatch(/^(?:transform|opacity|visibility)$/);
    }
  });
});
