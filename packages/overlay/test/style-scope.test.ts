// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { readStyleScope } from "../src/styles.js";

/** A `.pill` span under `<div id="app">`, styled by `css`, with `cls` as its class list. */
function pill(css: string, cls = "pill") {
  document.head.innerHTML = "";
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  document.body.innerHTML = `<div id="app"><span class="${cls}">Overdue</span></div>`;
  return document.querySelector("span")!;
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("readStyleScope (#1800): whether the selection's own styles differ across sizes and themes", () => {
  it("plain rules only: neither", () => {
    expect(readStyleScope(pill(".pill { padding: 4px 12px; } .pill--overdue { color: red; }", "pill pill--overdue"))).toEqual({ size: false, theme: false });
  });

  it("a rule in a width @media: size, matched or not", () => {
    expect(readStyleScope(pill(".pill { padding: 4px; } @media (min-width: 768px) { .pill { padding: 8px; } }"))).toEqual({ size: true, theme: false });
    expect(readStyleScope(pill("@media (max-width: 99999px) { .pill { padding: 8px; } }"))).toEqual({ size: true, theme: false });
    expect(readStyleScope(pill("@media (min-width: 1px) { .other { padding: 8px; } }"))).toEqual({ size: false, theme: false });
    expect(readStyleScope(pill("@media print { .pill { padding: 8px; } }"))).toEqual({ size: false, theme: false });
  });

  it("a theme-scoped rule: theme, whatever theme the page is in now", () => {
    expect(readStyleScope(pill(".dark .pill { color: white; }"))).toEqual({ size: false, theme: true });
    expect(readStyleScope(pill('[data-theme="dark"] .pill { color: white; }'))).toEqual({ size: false, theme: true });
    expect(readStyleScope(pill(":root[data-theme=dark] .pill { color: white; }"))).toEqual({ size: false, theme: true });
    expect(readStyleScope(pill("@media (prefers-color-scheme: dark) { .pill { color: white; } }"))).toEqual({ size: false, theme: true });
    expect(readStyleScope(pill(".dark .other { color: white; }"))).toEqual({ size: false, theme: false });
  });

  it("a token that swaps per theme is no difference", () => {
    const css = `:root { --danger: #b00; } :root[data-theme=dark] { --danger: #f66; } .dark { --danger: #f66; }
      @media (prefers-color-scheme: dark) { :root { --danger: #f66; } } .pill { color: var(--danger); }`;
    expect(readStyleScope(pill(css))).toEqual({ size: false, theme: false });
  });

  it("Tailwind variant classes: md: and friends are size, dark: is theme", () => {
    expect(readStyleScope(pill("", "pill md:px-4 dark:bg-x"))).toEqual({ size: true, theme: true });
    expect(readStyleScope(pill("", "max-lg:hidden"))).toEqual({ size: true, theme: false });
    expect(readStyleScope(pill("", "min-[900px]:hover:px-2"))).toEqual({ size: true, theme: false });
    expect(readStyleScope(pill("", "hover:bg-[color:red] px-4"))).toEqual({ size: false, theme: false });
  });

  it("undefined when the document has no stylesheets API", () => {
    const el = { ownerDocument: {}, matches: () => true } as unknown as Element;
    expect(readStyleScope(el)).toBeUndefined();
  });

  it("undefined only when no sheet can be read; an unreadable sheet beside readable ones is skipped", () => {
    const el = pill(".pill { color: red; }");
    const blocked = {
      get cssRules(): never {
        throw new Error("SecurityError");
      },
    };
    const fake = (extra: object[]) =>
      ({
        classList: el.classList,
        matches: (s: string) => el.matches(s),
        ownerDocument: { styleSheets: [...Array.from(document.styleSheets), ...extra] },
      }) as unknown as Element;
    expect(readStyleScope(fake([blocked]))).toEqual({ size: false, theme: false });
    const only = { classList: el.classList, matches: (s: string) => el.matches(s), ownerDocument: { styleSheets: [blocked] } } as unknown as Element;
    expect(readStyleScope(only)).toBeUndefined();
    const sized = { cssRules: [{ media: { mediaText: "(min-width: 768px)" }, cssRules: [{ selectorText: ".pill", style: { cssText: "padding: 8px" } }] }] };
    expect(readStyleScope(fake([blocked, sized]))).toEqual({ size: true, theme: false });
  });
});
