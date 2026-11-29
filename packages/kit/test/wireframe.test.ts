// @vitest-environment jsdom
// The wireframe kit (#569, FR-18, master doc › Decisions › Wireframe kit): @inspa/kit/wireframe's components and
// manifest, and @inspa/kit/wireframe.css, drawn inside a draft frame: self-contained (only its own --wf-* greys), the
// sizes the ticket names, an image that keeps its aspect ratio and draws fidelity.css's crossed box, and labels that
// read at 4.5:1 on the light and the dark ground. jsdom has no layout: the pixels are e2e/wireframe.spec.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import * as kitWireframe from "../wireframe.js";
import { WFButton, WFImage, WFInput, WFNav, WFTable, WFText, WIREFRAME_COMPONENTS, WIREFRAME_SPACING, WireframeRoot } from "../wireframe.js";
import { block, contrast, decl, kit, read, ruleOf, rules, used } from "./css";

const css = read("wireframe.css");
const rule = ruleOf(css);
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(el);
  return host.firstElementChild as HTMLElement;
};

type RGBA = [number, number, number, number];
/** A --wf-* grey: `white`, `black`, or `color-mix(in srgb, black N%, white)`. */
function grey(body: string, name: string): RGBA {
  const v = decl(body, name);
  if (v === "white") return [255, 255, 255, 1];
  if (v === "black") return [0, 0, 0, 1];
  const m = v?.match(/^color-mix\(in srgb, black (\d+(?:\.\d+)?)%, white\)$/);
  if (!m) throw new Error(`${name} is not a grey the test can read: ${v}`);
  const c = 255 * (1 - Number(m[1]) / 100);
  return [c, c, c, 1];
}
const LIGHT = rules(css).get(".wf-root")!;
const DARK = rule(".wf-root.wf-dark");
const GREYS = ["--wf-ground", "--wf-ink", "--wf-fill", "--wf-line"];

describe("@inspa/kit wireframe (#569)", () => {
  it("is a public export of the kit, shipped with it: the sheet and the components with their types", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, unknown>; files: string[] };
    expect(pkg.exports["./wireframe.css"]).toBe("./wireframe.css");
    expect(pkg.exports["./wireframe"]).toEqual({ types: "./wireframe.d.ts", default: "./wireframe.js" });
    for (const f of ["wireframe.css", "wireframe.js", "wireframe.d.ts"]) expect(pkg.files).toContain(f);
  });

  it("the manifest: every entry has an id, a name, a description, an example and a default size, and renders", () => {
    const ids = WIREFRAME_COMPONENTS.map((c) => c.id);
    for (const id of ["WF-Box", "WF-Text", "WF-Button", "WF-Input", "WF-Nav", "WF-Table", "WF-Image"]) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of WIREFRAME_COMPONENTS) {
      expect(c.name, c.id).toMatch(/^WF[A-Z]\w+$/);
      expect((kitWireframe as Record<string, unknown>)[c.name], c.id).toBe(c.component);
      expect(c.description.length, c.id).toBeGreaterThan(10);
      // The example uses the component it describes, as JSX.
      expect(c.example, c.id).toContain(`<${c.name}`);
      expect(c.size.width, c.id).toBeGreaterThan(0);
      // It renders on its own and with a label, to one element with a .wf-* class.
      for (const props of [{}, { label: "Label" }]) {
        const el = render(createElement(c.component, props));
        expect(el, c.id).toBeTruthy();
        expect(el.className, c.id).toMatch(/\bwf-/);
        // Every class it draws is in the sheet.
        for (const node of [el, ...el.querySelectorAll("*")])
          for (const cls of node.classList) expect(css, `${c.id} .${cls}`).toMatch(new RegExp(`\\.${cls}\\b`));
      }
    }
  });

  it("each component takes a size and an optional label", () => {
    for (const c of WIREFRAME_COMPONENTS) {
      const el = render(createElement(c.component, { size: { width: 210, height: 90 }, label: "Quarterly" }));
      expect(el.style.width, c.id).toBe("210px");
      expect(el.style.height, c.id).toBe("90px");
      if (!["WF-Image", "WF-Avatar"].includes(c.id)) expect(el.textContent, c.id).toContain("Quarterly");
      else expect(el.getAttribute("aria-label"), c.id).toBe("Quarterly");
      expect(render(createElement(c.component, { size: 120 })).style.width, c.id).toBe("120px");
    }
  });

  it("is self-contained: var(-- reads only the kit's own --wf-* greys, and the only literal colours are white and black, at the top", () => {
    for (const name of used(css)) expect(name).toMatch(/^--wf-/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i);
    // White and black appear only in the two grey blocks, the first two rules of the file.
    const top = [...rules(css).keys()];
    expect(top.slice(0, 2)).toEqual([".wf-root", ".wf-root.wf-dark"]);
    const rest = css.slice(css.indexOf(block(css, ".wf-root.wf-dark {")) + block(css, ".wf-root.wf-dark {").length);
    expect(rest).not.toMatch(/\b(?:white|black)\b(?!-)/);
    for (const g of GREYS) {
      expect(decl(LIGHT, g), g).toBeDefined();
      expect(decl(DARK, g), g).toBeDefined();
    }
    // No editor theme reaches it: no prefers-color-scheme, no .e-dark.
    expect(css).not.toMatch(/prefers-color-scheme|e-dark/);
  });

  it("matches the E15 .wf reference: a hairline and a 4 px radius, 3 px bars, 8 px gaps", () => {
    expect(decl(rule(".wf-card"), "border")).toBe("1px solid var(--wf-line)");
    expect(decl(rule(".wf-card"), "border-radius")).toBe("4px");
    expect(decl(rule(".wf-card"), "gap")).toBe("8px");
    for (const sel of [".wf-bar", ".wf-line", ".wf-heading", ".wf-box"]) expect(decl(rule(sel), "border-radius"), sel).toBe("3px");
    expect(decl(rule(".wf-text"), "gap")).toBe("8px");
    expect(decl(rule(".wf-line:last-child"), "width")).toBe("70%");
  });

  it("buttons and inputs are 32 px; primary is dark grey, secondary outlined", () => {
    expect(decl(rule(".wf-button"), "height")).toBe("32px");
    expect(decl(rule(".wf-input"), "height")).toBe("32px");
    expect(decl(rule(".wf-button"), "background")).toBe("var(--wf-ink)");
    expect(decl(rule(".wf-button.wf-secondary"), "background")).toBe("transparent");
    expect(decl(rule(".wf-button.wf-secondary"), "border-color")).toBe("var(--wf-line)");
    expect(render(createElement(WFButton, { variant: "secondary" })).className).toBe("wf-button wf-secondary");
    expect(render(createElement(WFInput, { kind: "select" })).querySelector(".wf-input.wf-select")).toBeTruthy();
  });

  it("text: a heading bar and 1–n lines", () => {
    const el = render(createElement(WFText, { lines: 4 }));
    expect(el.querySelectorAll(".wf-heading")).toHaveLength(1);
    expect(el.querySelectorAll(".wf-line")).toHaveLength(4);
    expect(render(createElement(WFText, { lines: 0 })).querySelectorAll(".wf-line")).toHaveLength(1);
  });

  it("nav: a top bar and a side nav, with one item current", () => {
    const top = render(createElement(WFNav, { items: 4, current: 2 }));
    expect(top.className).toBe("wf-topbar");
    expect(top.querySelectorAll(".wf-nav-item")).toHaveLength(4);
    expect(top.querySelectorAll("[aria-current]")).toHaveLength(1);
    expect(top.querySelectorAll(".wf-nav-item")[2]!.getAttribute("aria-current")).toBe("page");
    const side = render(createElement(WFNav, { side: true, items: 5 }));
    expect(side.className).toBe("wf-sidenav");
    expect(side.querySelectorAll("[aria-current]")).toHaveLength(1);
  });

  it("table: a header row and n rows, the last column a status pill", () => {
    const el = render(createElement(WFTable, { rows: 6, columns: 5 }));
    expect(el.querySelectorAll(".wf-row.wf-head")).toHaveLength(1);
    expect(el.querySelectorAll(".wf-row:not(.wf-head)")).toHaveLength(6);
    expect(el.querySelectorAll(".wf-pill")).toHaveLength(6);
    for (const row of el.querySelectorAll(".wf-row:not(.wf-head)")) expect(row.lastElementChild!.querySelector(".wf-pill")).toBeTruthy();
    expect(el.style.getPropertyValue("--wf-cols")).toBe("5");
  });

  it("image: a crossed box that keeps its aspect ratio, drawn exactly as fidelity.css's Lo-fi image boxes", () => {
    const img = rule(".wf-image");
    expect(decl(img, "aspect-ratio")).toBe("var(--wf-ratio, 4 / 3)");
    expect(decl(img, "width")).toBe("100%");
    expect(img).not.toMatch(/(?:^|[;\s])height\s*:/);
    expect(render(createElement(WFImage, { ratio: "16 / 9" })).style.getPropertyValue("--wf-ratio")).toBe("16 / 9");
    expect(render(createElement(WFImage, {})).getAttribute("role")).toBe("img");
    // The same diagonals, fill and ring as Lo-fi (fidelity.css), minus its !important.
    const lofi = rules(read("fidelity.css")).get(':root[data-inspa-fidelity="lo-fi"] body :is(img, video):not([data-inspa-overlay] *)')!;
    const norm = (s: string | undefined) =>
      s
        ?.replace(/\s*!important$/, "")
        .replace(/\s+/g, " ")
        .trim();
    expect(norm(decl(img, "background"))).toBe(norm(decl(lofi, "background")));
    expect(norm(decl(img, "box-shadow"))).toBe(norm(decl(lofi, "box-shadow")));
  });

  it("labels read at 4.5:1 or more on the light (white) and the dark ground, on the fill and on the primary button", () => {
    expect(grey(LIGHT, "--wf-ground")).toEqual([255, 255, 255, 1]);
    for (const [name, body] of [
      ["light", LIGHT],
      ["dark", DARK],
    ] as const) {
      const ink = grey(body, "--wf-ink");
      const ground = grey(body, "--wf-ground");
      const fill = grey(body, "--wf-fill");
      expect(contrast(ink, ground), `${name}: label on the ground`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, fill), `${name}: label on a box`).toBeGreaterThanOrEqual(4.5);
      // The primary button: the ground's colour on ink.
      expect(contrast(ground, ink), `${name}: primary button label`).toBeGreaterThanOrEqual(4.5);
      // Bars and hairlines are seen but quiet: lighter than ink against the ground.
      expect(contrast(fill, ground), `${name}: fill`).toBeLessThan(contrast(ink, ground));
      expect(contrast(grey(body, "--wf-line"), ground), `${name}: line`).toBeGreaterThan(1.2);
    }
  });

  it("a wireframe screen renders from the kit alone, light or dark", () => {
    const screen = (dark: boolean) =>
      render(
        createElement(
          WireframeRoot,
          { dark },
          createElement(WFNav, { items: 4, current: 1 }),
          createElement(WFTable, { rows: 3 }),
          createElement(WFImage, { ratio: 16 / 9 }),
        ),
      );
    expect(screen(false).className).toBe("wf-root");
    expect(screen(true).className).toBe("wf-root wf-dark");
    expect(screen(true).querySelectorAll(".wf-topbar, .wf-table, .wf-image")).toHaveLength(3);
  });

  it("a spacing scale (#648): --wf-space-1 … 8 on :root and .wf-root, DS-Foundations' 4 px grid, the same as WIREFRAME_SPACING", () => {
    // Master doc › DS-Foundations › Space · 4 px grid.
    const scale = [4, 8, 12, 16, 24, 32, 48, 64];
    expect(WIREFRAME_SPACING.map((t) => t.name)).toEqual(scale.map((_, i) => `--wf-space-${i + 1}`));
    expect(WIREFRAME_SPACING.map((t) => t.value)).toEqual(scale.map((px) => `${px}px`));
    // The sheet declares exactly that scale, on the draft's document and on the ground, and nowhere else.
    const body = rule(":root, .wf-root");
    const declared = [...body.matchAll(/(--wf-space-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => ({ name: m[1], value: m[2]!.trim() }));
    expect(declared).toEqual(WIREFRAME_SPACING.map((t) => ({ name: t.name, value: t.value })));
    expect(css.match(/--wf-space-[\w-]+\s*:/g)).toHaveLength(WIREFRAME_SPACING.length);
    // The greys stay the first two rules; the scale comes straight after them.
    expect([...rules(css).keys()].slice(0, 3)).toEqual([".wf-root", ".wf-root.wf-dark", ":root, .wf-root"]);
    // Names a spacing snapper recognises (`--…space-N`), and plain px values it can read without parsing CSS.
    for (const t of WIREFRAME_SPACING) {
      expect(t.name).toMatch(/^--wf-space-[1-8]$/);
      expect(t.value).toMatch(/^\d+px$/);
    }
    // Read-only data: neither the list nor an entry can be changed by whoever imports it.
    expect(Object.isFrozen(WIREFRAME_SPACING)).toBe(true);
    for (const t of WIREFRAME_SPACING) expect(Object.isFrozen(t)).toBe(true);
  });

  it("nothing moves: no transition or animation", () => {
    expect(css).not.toMatch(/\b(?:transition|animation)\s*:/);
    expect(css).not.toMatch(/@keyframes/);
  });
});
