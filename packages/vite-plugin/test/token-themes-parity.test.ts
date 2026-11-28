// @vitest-environment happy-dom
// #747: the theme ids `discoverTokens` finds in a tokens file are ones the canvas
// Theme preview (#289) offers for the same CSS, on the invoices demo.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectThemes } from "../src/overlay/theme.js";
import { parseThemedCssTokens, tokenThemeIds } from "../../core/src/token-themes.js";

const load = (css: string) => {
  document.head.innerHTML = "";
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  return detectThemes(document.styleSheets);
};

describe("token themes match the Theme preview (#747, #289)", () => {
  it("on examples/invoices", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../../../examples/invoices/src/tokens.css"), "utf8");
    const ids = tokenThemeIds(parseThemedCssTokens(css));
    expect(ids).toEqual(["dark"]);
    const offered = load(css).themes;
    expect(offered).toContain("dark");
    for (const id of ids) expect(offered).toContain(id);
  });

  it("on media-query, class and attribute themes", () => {
    const css = `
      :root { --bg: #fff; }
      @media (prefers-color-scheme: dark) { :root { --bg: #000; } }
      .light { --bg: #fafafa; }
      [data-theme="dim"] { --bg: #333; }
    `;
    const ids = tokenThemeIds(parseThemedCssTokens(css));
    expect(ids.sort()).toEqual(["dark", "dim", "light"]);
    const offered = load(css).themes;
    for (const id of ids) expect(offered).toContain(id);
  });
});
