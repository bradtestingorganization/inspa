// Visual craft (#563; master doc › Polish › Feel and speed (POL-Feel) › Visual craft): tabular numbers in every field,
// ruler and stat; cursors that mean something; one icon set on one stroke width; icon-only buttons have labels.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, IconButton, TooltipProvider } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..");
const kitPkg = join(here, "..", "..", "..", "kit");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const sheet = (path: string) => strip(readFileSync(path, "utf8"));

/** The declarations of every rule whose selector list names `selector` exactly (at any depth). */
function rulesFor(css: string, selector: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if ((m[1] ?? "").split(",").some((s) => s.trim() === selector)) out.push(m[2] ?? "");
  return out;
}
const has = (css: string, selector: string, decl: RegExp) => rulesFor(css, selector).some((d) => decl.test(d));

afterEach(cleanup);

describe("tabular numbers (POL-Feel)", () => {
  const TABULAR = /font-variant-numeric:\s*tabular-nums/;
  const kitCss = sheet(join(src, "kit.css"));

  it.each([".ip-kit-field", ".ip-kit-input", ".ip-kit-kbd", ".ip-kit-progress-caption", ".ip-kit-badge"])(
    "kit.css sets tabular figures on %s",
    (selector) => expect(has(kitCss, selector, TABULAR)).toBe(true),
  );

  it("the inspector's value field (.v-f, @inspa/kit/inspector.css) sets tabular figures", () => {
    expect(has(sheet(join(kitPkg, "inspector.css")), ".v-f", TABULAR)).toBe(true);
  });
});

describe("cursors mean something (POL-Feel)", () => {
  it("grab on the canvas ground, grabbing while it pans", () => {
    const css = sheet(join(src, "canvas-home.css"));
    expect(has(css, ".ip-canvas-space", /cursor:\s*grab\b/)).toBe(true);
    expect(has(css, ".ip-canvas-space:active", /cursor:\s*grabbing/)).toBe(true);
  });

  it("crosshair to draw", () => {
    expect(has(sheet(join(src, "canvas-sketch.css")), ".ip-home .ip-canvas-space[data-sketching]", /cursor:\s*crosshair/)).toBe(true);
  });

  it("text over editable copy (the note tool)", () => {
    expect(has(sheet(join(src, "draw.css")), '.ip-draw-layer--active[data-tool="note"]', /cursor:\s*text/)).toBe(true);
  });

  it("not-allowed on locked (the present shield over a locked frame)", () => {
    expect(has(sheet(join(src, "canvas-home.css")), ".ip-present-shield", /cursor:\s*not-allowed/)).toBe(true);
  });
});

describe("one icon set, one stroke (POL-Feel)", () => {
  const files = readdirSync(here).filter((f) => f.endsWith(".tsx") && !/\.test\.tsx$/.test(f));

  it("every kit <svg> glyph is stroke 1.5 on a 16-unit box", () => {
    const glyphs: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(here, f), "utf8");
      for (const m of text.matchAll(/<svg\b[\s\S]*?<\/svg>/g)) glyphs.push(`${f}: ${m[0]}`);
    }
    expect(glyphs.length).toBeGreaterThanOrEqual(3);
    for (const g of glyphs) {
      expect(g, g).toMatch(/viewBox="0 0 16 16"/);
      const widths = [...g.matchAll(/strokeWidth=["{]+([\d.]+)/g)].map((m) => m[1]);
      expect(widths.length, g).toBeGreaterThan(0);
      expect(new Set(widths), g).toEqual(new Set(["1.5"]));
    }
  });

  it("the rendered Checkbox and Select glyphs keep width 1.5 (no inline override)", () => {
    for (const f of files) expect(readFileSync(join(here, f), "utf8"), f).not.toMatch(/strokeWidth=["{]+(?!1\.5)[\d.]+/);
  });
});

describe("icon-only buttons have labels (POL-Feel, DS-Components)", () => {
  const glyph = (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );

  it("an icon Button without an aria-label warns in dev", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<Button icon>{glyph}</Button>);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("aria-label"));
    warn.mockRestore();
  });

  it("a labelled icon Button, a labelledby one, a text Button and IconButton don't warn", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(
      <TooltipProvider>
        <Button icon aria-label="Add">
          {glyph}
        </Button>
        <span id="lbl">Add</span>
        <Button icon aria-labelledby="lbl">
          {glyph}
        </Button>
        <Button>Save</Button>
        <IconButton label="Add" icon={glyph} />
      </TooltipProvider>,
    );
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("kit Button"))).toEqual([]);
    warn.mockRestore();
  });

  it("an icon Button's hit target is at least 24 px at every size", () => {
    const tokens = sheet(join(kitPkg, "tokens.css"));
    const px = (name: string) => {
      const m = tokens.match(new RegExp(`${name}:\\s*(\\d+)px`));
      return m ? Number(m[1]) : NaN;
    };
    const kitCss = sheet(join(src, "kit.css"));
    expect(has(kitCss, ".ip-kit-btn--icon", /width:\s*var\(--control\)/)).toBe(true);
    expect(has(kitCss, ".ip-kit-btn--icon.ip-kit-btn--sm", /width:\s*var\(--control-sm\)/)).toBe(true);
    for (const t of ["--control", "--control-sm", "--control-lg"]) expect(px(t), t).toBeGreaterThanOrEqual(24);
  });
});
