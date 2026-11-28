// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { colourDecls, matchableSelector, previewColourCss, scanSelectionColours, splitDecls, swapInValue } from "./selectionColours.js";
import type { SheetLike } from "./states.js";

const COLOUR_TOKENS = new Set(["--color-ink", "--color-ink-muted", "--color-border", "--color-surface-muted"]);
const isColour = (n: string) => COLOUR_TOKENS.has(n);

describe("selection colours (overlay, #515)", () => {
  it("splits declarations and finds token and raw colours, not spacing tokens or custom properties", () => {
    expect(splitDecls("color: red; background: url(a;b) !important")).toEqual([
      { prop: "color", value: "red", important: false },
      { prop: "background", value: "url(a;b)", important: true },
    ]);
    const decls = colourDecls("padding: var(--space-3); color: var(--color-ink-muted); border-top: 1px solid rgb(227, 229, 234); --x: #fff; outline-color: var(--y, #000)", isColour);
    expect(decls.map((d) => [d.prop, d.colours])).toEqual([
      ["color", ["--color-ink-muted"]],
      ["border-top", ["rgb(227, 229, 234)"]],
    ]);
  });

  it("strips state pseudo-classes for matching", () => {
    expect(matchableSelector(".btn:hover")).toBe(".btn");
    expect(matchableSelector(".a::before")).toBe(".a");
  });

  it("scans rules matching the selection, counting elements inside and outside", () => {
    document.body.innerHTML = `<table class="t"><tr><th>A</th><th>B</th></tr><tr><td><div class="id">1</div></td></tr></table><p class="id">outside</p>`;
    const table = document.querySelector("table")!;
    const inside = [table, ...table.querySelectorAll("*")];
    const outside = [...document.body.querySelectorAll("*")].filter((e) => !inside.includes(e));
    const sheet: SheetLike = {
      cssRules: [
        { selectorText: ".t th", style: { cssText: "color: var(--color-ink-muted); background: var(--color-surface-muted);" } },
        { selectorText: ".id", style: { cssText: "color: var(--color-ink-muted);" } },
        { selectorText: ".t td", style: { cssText: "border-top: 1px solid rgb(227, 229, 234);" } },
        { selectorText: ".nope", style: { cssText: "color: var(--color-ink);" } },
        { selectorText: ":root", style: { cssText: "--color-ink: #000;" } },
      ],
    };
    const scan = scanSelectionColours({ sheets: [sheet], fileOf: () => "src/T.css", inside, outside, isColourToken: isColour, resolve: (c) => (c.startsWith("--") ? "#123456" : c) });
    const muted = scan.colours.find((c) => c.colour === "--color-ink-muted")!;
    expect(muted).toMatchObject({ kind: "token", value: "#123456", count: 3 });
    expect(muted.rules).toEqual([
      { file: "src/T.css", selector: ".t th", inside: 2, outside: 0 },
      { file: "src/T.css", selector: ".id", inside: 1, outside: 1 },
    ]);
    expect(scan.colours.find((c) => c.colour === "rgb(227, 229, 234)")).toMatchObject({ kind: "raw", count: 1 });
    expect(scan.colours.some((c) => c.colour === "--color-ink")).toBe(false);

    const css = previewColourCss(scan, "--color-ink-muted", "--color-ink", "data-scope");
    expect(css).toContain(":is(.t th):is([data-scope], [data-scope] *) { color: var(--color-ink) !important; }");
    expect(css).toContain(":is(.id):is([data-scope], [data-scope] *) { color: var(--color-ink) !important; }");
    expect(previewColourCss(scan, "rgb(227, 229, 234)", "--color-border", "s")).toContain("border-top: 1px solid var(--color-border) !important;");
    expect(previewColourCss(scan, "--color-ink-muted", "red", "s")).toBe("");
  });

  it("swaps only whole token names", () => {
    expect(swapInValue("var(--color-ink) var(--color-ink-muted)", "--color-ink", "--x")).toBe("var(--x) var(--color-ink-muted)");
  });
});
