// The editor islands (#313): @inspa/kit/islands.css draws the E00 overhaul's island, floating panel, sheet and scrim
// with the master doc's sizes (project/editor.css), on the inspa tokens only, and moves only per docs/polish.md:
// transform and opacity, inside no-preference, 140 ms in and 80 ms out for islands and panels, 220 / 140 ms for a
// sheet. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "islands.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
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
const noPref = rules(block(css, "@media (prefers-reduced-motion: no-preference) {"));

describe("@inspa/kit editor islands (#313)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./islands.css"]).toBe("./islands.css");
    expect(pkg.files).toContain("islands.css");
  });

  it("island: 12 px radius, sh-2 on paper, 6 px padding and gap, pinned 12 px from the top corners", () => {
    const isl = rule(".e-isl");
    expect(decl(isl, "border-radius")).toBe("var(--r-4)");
    expect(tokens).toMatch(/--r-4:\s*12px;/);
    expect(decl(isl, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(isl, "background")).toBe("var(--paper)");
    expect(decl(isl, "padding")).toBe("6px");
    expect(decl(isl, "gap")).toBe("6px");
    expect(decl(isl, "position")).toBe("absolute");
    expect(rule(".e-tl")).toMatch(/left:\s*12px;\s*top:\s*12px;/);
    expect(rule(".e-tr")).toMatch(/right:\s*12px;\s*top:\s*12px;/);
    expect(decl(rule(".e-mark"), "width")).toBe("28px");
    expect(decl(rule(".e-live"), "height")).toBe("22px");
  });

  it("floating panel: 12 px radius and sh-2, 64 px from the top, 240 px left and 288 px right, 12 px from the side", () => {
    const panel = rule(".e-panel");
    expect(decl(panel, "border-radius")).toBe("var(--r-4)");
    expect(decl(panel, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(panel, "top")).toBe("64px");
    expect(decl(panel, "overflow")).toBe("hidden");
    expect(decl(rule(".e-panel--l"), "left")).toBe("12px");
    expect(decl(rule(".e-panel--l"), "width")).toBe("240px");
    expect(decl(rule(".e-panel--r"), "right")).toBe("12px");
    expect(decl(rule(".e-panel--r"), "width")).toBe("288px");
    // Its pieces: 30 px rows, the selected one in the selection colour (blue means selected only), filter pills.
    expect(decl(rule(".e-row"), "height")).toBe("var(--control)");
    expect(tokens).toMatch(/--control:\s*30px;/);
    expect(decl(rule(".e-row--sel"), "box-shadow")).toBe("inset 0 0 0 1px var(--sel)");
    expect(decl(rule(".e-row--on"), "background")).toBe("var(--fill)");
    expect(decl(rule(".e-pill--on"), "background")).toBe("var(--ink)");
    expect(decl(rule(".e-sec"), "border-top")).toBe("1px solid var(--line)");
  });

  it("sheet and scrim: a 16 px sheet on sh-3 over a scrim that keeps the canvas visible", () => {
    const sheet = rule(".e-sheet");
    expect(decl(sheet, "border-radius")).toBe("16px");
    expect(decl(sheet, "box-shadow")).toBe("var(--sh-3)");
    expect(decl(sheet, "background")).toBe("var(--paper)");
    expect(decl(rule(".e-scrim"), "inset")).toBe("0");
    expect(decl(rule(".e-scrim"), "background")).toBe("var(--scrim)");
    // The scrim token is warm ink at 20% (master doc editor.css), declared once so it is the same in both themes.
    expect(tokens).toMatch(/--scrim:\s*rgba\(28, 27, 24, 0\.2\);/);
    expect(tokens.match(/--scrim:/g)).toHaveLength(1);
    expect(decl(rule(".e-sheet-h h2"), "font-size")).toBe("18px");
  });

  it("sheet sizes (E12 SF-1, #462): medium 720 centred up to 80% tall, large 48 px from every edge, full the whole window", () => {
    const md = rule(".e-sheet--md");
    expect(decl(md, "width")).toBe("720px");
    expect(decl(md, "max-height")).toBe("80%");
    // Centred by inset and auto margins, so the rise keeps the transform to itself.
    expect(decl(md, "inset")).toBe("0");
    expect(decl(md, "margin")).toBe("auto");
    expect(decl(md, "height")).toBe("fit-content");
    expect(md).not.toMatch(/transform|translate/);
    expect(decl(rule(".e-sheet--lg"), "inset")).toBe("48px");
    const full = rule(".e-sheet--full");
    expect(decl(full, "inset")).toBe("0");
    expect(decl(full, "border-radius")).toBe("0");
  });

  it("sheet anatomy (SF-1): a 56 px header with title and one-line subtitle, a body that scrolls, a footer with the action on the right", () => {
    const h = rule(":is(.e-sheet--md, .e-sheet--lg, .e-sheet--full) > .e-sheet-h");
    expect(decl(h, "box-sizing")).toBe("border-box");
    expect(decl(h, "height")).toBe("56px");
    expect(decl(h, "flex")).toBe("none");
    // The E00 header itself keeps its box (packages/editor uses it).
    expect(decl(rule(".e-sheet-h"), "padding")).toBe("16px 20px");
    const sub = rule(":is(.e-sheet--md, .e-sheet--lg, .e-sheet--full) .e-sheet-h .sub");
    expect(decl(sub, "color")).toBe("var(--muted)");
    expect(decl(sub, "white-space")).toBe("nowrap");
    expect(decl(sub, "text-overflow")).toBe("ellipsis");
    // Title (24) and subtitle line (17) fit inside the 56 px header with its 1 px rule.
    expect(decl(rule(".e-sheet-h h2"), "line-height")).toBe("24px");
    expect(decl(sub, "line-height")).toBe("var(--lh-small)");
    const lhSmall = Number(tokens.match(/--lh-small:\s*(\d+)px;/)?.[1]);
    expect(24 + lhSmall).toBeLessThanOrEqual(56 - 1);
    const b = rule(".e-sheet-b");
    expect(decl(b, "overflow")).toBe("auto");
    expect(decl(b, "min-height")).toBe("0");
    expect(decl(b, "flex")).toBe("1 1 auto");
    const f = rule(".e-sheet-f");
    expect(decl(f, "justify-content")).toBe("flex-end");
    expect(decl(f, "border-top")).toBe("1px solid var(--line)");
    expect(decl(f, "flex")).toBe("none");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
  });

  it("hidden, mounting and unmounting share one pose: faded and 8 px toward the surface's edge, no input when hidden", () => {
    const pose = rule(":is(.e-isl, .e-panel, .e-sheet):is([data-hidden], [data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("var(--e-from)");
    expect(decl(rule(".e-isl"), "--e-from")).toBe("translateY(-8px)");
    expect(decl(rule(".e-panel--l"), "--e-from")).toBe("translateX(-8px)");
    expect(decl(rule(".e-panel--r"), "--e-from")).toBe("translateX(8px)");
    expect(decl(rule(".e-sheet"), "--e-from")).toBe("translateY(8px)");
    expect(decl(rule(".e-scrim:is([data-hidden], [data-starting-style], [data-ending-style])"), "opacity")).toBe("0");
    expect(decl(rule(":is(.e-isl, .e-panel, .e-sheet, .e-scrim)[data-hidden]"), "pointer-events")).toBe("none");
  });

  it("motion: islands and panels slide in 140 ms ease-out and leave 80 ms ease-exit; sheets 220 ms in, 140 ms out", () => {
    expect(decl(rule(".e-isl, .e-panel", noPref), "transition")).toBe(
      "transform var(--dur-2) var(--ease-out), opacity var(--dur-2) var(--ease-out), visibility 0s",
    );
    expect(decl(rule(":is(.e-isl, .e-panel):is([data-hidden], [data-ending-style])", noPref), "transition")).toBe(
      "transform var(--dur-1) var(--ease-exit), opacity var(--dur-1) var(--ease-exit), visibility 0s var(--dur-1)",
    );
    expect(decl(rule(".e-sheet, .e-scrim", noPref), "transition")).toBe(
      "transform var(--dur-3) var(--ease-out), opacity var(--dur-3) var(--ease-out), visibility 0s",
    );
    expect(decl(rule(":is(.e-sheet, .e-scrim):is([data-hidden], [data-ending-style])", noPref), "transition")).toBe(
      "transform var(--dur-2) var(--ease-exit), opacity var(--dur-2) var(--ease-exit), visibility 0s var(--dur-2)",
    );
    expect(tokens).toMatch(/--dur-2:\s*140ms;/);
  });

  it("moves only transform and opacity, and only inside prefers-reduced-motion: no-preference", () => {
    const outside = css.replace(block(css, "@media (prefers-reduced-motion: no-preference) {"), "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    for (const [, body] of noPref) {
      const t = decl(body, "transition") ?? "";
      for (const part of t.split(",")) expect(part.trim().split(/\s+/)[0]).toMatch(/^(?:transform|opacity|visibility)$/);
    }
  });
});
