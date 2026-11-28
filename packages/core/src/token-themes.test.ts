// Per-theme token values (#747).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseThemedCssTokens, selectorTheme, tokenThemeIds } from "./token-themes.js";

const byName = (css: string) => Object.fromEntries(parseThemedCssTokens(css).map((t) => [t.name, t]));

describe("parseThemedCssTokens (#747)", () => {
  it("takes the base value from :root whatever the block order", () => {
    const light = ':root { --bg: #fff; --fg: #000; }\n[data-theme="dark"] { --bg: #111; }';
    const dark = '[data-theme="dark"] { --bg: #111; }\n:root { --bg: #fff; --fg: #000; }';
    for (const css of [light, dark]) {
      expect(byName(css)["--bg"]).toEqual({ name: "--bg", value: "#fff", themes: { dark: "#111" } });
      expect(byName(css)["--fg"]).toEqual({ name: "--fg", value: "#000" });
    }
  });

  it("reads @media (prefers-color-scheme: dark) { :root } as the dark theme", () => {
    const t = byName(`
      :root { --bg: white; }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) { --bg: black; }
      }
      @media (prefers-color-scheme: light) { html { --accent: blue; } }
    `);
    expect(t["--bg"]).toEqual({ name: "--bg", value: "white", themes: { dark: "black" } });
    // Only a light-scheme value: it is the base too.
    expect(t["--accent"]).toEqual({ name: "--accent", value: "blue", themes: { light: "blue" } });
  });

  it("collects several themes from every supported selector", () => {
    const t = byName(`
      html { --c: 0; }
      :root[data-theme=dark] { --c: 1; }
      .theme-ocean { --c: 2; }
      html.sepia-not-a-theme { --c: 99; }
      [data-color-mode='dim'] { --c: 3; }
      .light, :root.theme-paper { --c: 4; }
      body[data-bs-theme="night"] { --c: 5; }
    `);
    expect(t["--c"]).toEqual({ name: "--c", value: "0", themes: { dark: "1", ocean: "2", dim: "3", light: "4", paper: "4", night: "5" } });
    expect(tokenThemeIds(Object.values(t))).toEqual(["dark", "ocean", "dim", "light", "paper", "night"]);
  });

  it("ignores unknown selectors and other media instead of mis-assigning them", () => {
    const t = byName(`
      :root { --c: base; }
      .card { --c: card; }
      .dark .card { --c: nested; }
      [data-theme] { --c: novalue; }
      @media (min-width: 600px) { :root { --c: wide; } }
      @container (min-width: 1px) { .dark { --c: container; } }
      .only-here { --only: x; }
    `);
    expect(t["--c"]).toEqual({ name: "--c", value: "base" });
    // A token declared only somewhere unknown keeps its name (discovery never loses one) without themes.
    expect(t["--only"]).toEqual({ name: "--only", value: "x" });
  });

  it("skips comments, including ones that look like declarations or blocks", () => {
    const t = byName(`
      /* [data-theme="dark"] { --bg: #222; } */
      :root { --bg: #fff; /* --bg: #eee; */ }
      [data-theme="dark"] { /* } */ --bg: #000; }
    `);
    expect(t["--bg"]).toEqual({ name: "--bg", value: "#fff", themes: { dark: "#000" } });
  });

  it("handles nested braces: @layer / @supports / @theme are transparent, nested rules are not themes", () => {
    const t = byName(`
      @layer base {
        :root { --a: 1; }
        @supports (color: oklch(0 0 0)) { .dark { --a: 2; } }
      }
      @theme { --font: Inter; }
      :root { .dark { --a: nested; } }
    `);
    expect(t["--a"]).toEqual({ name: "--a", value: "1", themes: { dark: "2" } });
    expect(t["--font"]).toEqual({ name: "--font", value: "Inter" });
  });

  it("keeps a `;` inside url() or a string as part of the value", () => {
    const t = byName(`
      :root { --img: url(data:image/svg+xml;utf8,<svg/>); --q: "a;b"; --after: 1; }
      .dark { --img: url("x;y.png"); }
    `);
    expect(t["--img"]).toEqual({ name: "--img", value: "url(data:image/svg+xml;utf8,<svg/>)", themes: { dark: 'url("x;y.png")' } });
    expect(t["--q"]!.value).toBe('"a;b"');
    expect(t["--after"]!.value).toBe("1");
  });

  it("lets the last declaration in the same place win, and accepts a final one without `;`", () => {
    const t = byName(":root { --a: 1; --a: 2 }\n.dark { --a: 3; --a: 4 }");
    expect(t["--a"]).toEqual({ name: "--a", value: "2", themes: { dark: "4" } });
  });

  it("selectorTheme classifies single selectors", () => {
    expect(selectorTheme(":root")).toBe("");
    expect(selectorTheme("html")).toBe("");
    expect(selectorTheme('html[data-theme="dark"]')).toBe("dark");
    expect(selectorTheme(".dark")).toBe("dark");
    expect(selectorTheme("body")).toBeNull();
    expect(selectorTheme(".dark.theme-ocean")).toBeNull();
    expect(selectorTheme("html > body")).toBeNull();
  });

  it("finds the invoices demo's dark theme", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../../../examples/invoices/src/tokens.css"), "utf8");
    const tokens = parseThemedCssTokens(css);
    expect(tokenThemeIds(tokens)).toEqual(["dark"]);
    const surface = tokens.find((t) => t.name === "--color-surface")!;
    expect(surface).toEqual({ name: "--color-surface", value: "#ffffff", themes: { dark: "#17191e" } });
    expect(tokens.find((t) => t.name === "--space-1")!.themes).toBeUndefined();
  });
});
