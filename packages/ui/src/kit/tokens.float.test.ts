// The floating ground (#297, master doc › DS-Dark › Depth without shadows: "Lighter is closer. Canvas is darkest,
// panels sit one step up, menus and popovers one more"). --float is --paper in light, so light does not change, and
// one step lighter than --paper in dark, in OS dark and when the editor pins dark (theme-force.css). Menus, selects,
// popovers, dialogs and the paper toast paint it, and so do the Ink-era menus and popovers that float. Parses the CSS
// (vitest stubs CSS imports, and jsdom has no media queries).
import { describe, expect, it } from "vitest";
import { readCss, rootTokens } from "../test/css.js";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first `{...}` block at or after `from`, with nested braces balanced. */
function blockAfter(css: string, from: number): string {
  if (from < 0) throw new Error("selector not found");
  const open = css.indexOf("{", from);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

/** `name`'s value in `vars`, following `var(--x)` until it reaches a colour. */
function resolve(vars: Map<string, string>, name: string): string {
  let value = vars.get(name);
  for (let hops = 0; value && hops < 8; hops++) {
    const ref = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    if (!ref) return value;
    value = vars.get(ref);
  }
  throw new Error(`${name} does not resolve to a colour`);
}

function rgb(colour: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  if (!hex) throw new Error(`unsupported colour ${colour}`);
  return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(colour: string): number {
  const [r, g, b] = rgb(colour).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const light = rootTokens("light");
const osDark = new Map([...light, ...rootTokens("dark")]);

const force = strip(readCss("theme-force.css"));
const OS_DARK = "@media (prefers-color-scheme: dark)";
const pinnedDark = new Map([...light, ...declarations(blockAfter(force, force.indexOf(':root[data-theme="dark"]')))]);
const osDarkInForce = blockAfter(force, force.indexOf(OS_DARK));
const pinnedLight = new Map([...osDark, ...declarations(blockAfter(osDarkInForce, osDarkInForce.indexOf(':root[data-theme="light"]')))]);
const present = new Map([...light, ...declarations(blockAfter(strip(readCss("tokens.css")), strip(readCss("tokens.css")).search(/^\.ip-present\s*\{/m)))]);

const DARKS = { "OS dark": osDark, '[data-theme="dark"]': pinnedDark, "Present mode": present } as const;

/** The declarations of the rule whose selector list is exactly `selector` in `file`. */
function rule(file: string, selector: string): string {
  const css = strip(readCss(file));
  const m = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((r) => r[1]!.trim() === selector);
  if (!m) throw new Error(`${selector} not found in ${file}`);
  return m[2]!;
}

describe("--float, the floating ground (#297)", () => {
  it("is --paper in light, so light is unchanged, also when the editor pins light over an OS dark", () => {
    expect(light.get("--float")).toBe("var(--paper)");
    expect(resolve(light, "--float")).toBe("#fafafa");
    expect(resolve(pinnedLight, "--float")).toBe(resolve(light, "--paper"));
  });

  it.each(Object.entries(DARKS))("%s: is --raised, lighter than --paper, which is lighter than --canvas", (_, vars) => {
    expect(vars.get("--float")).toBe("var(--raised)");
    expect(resolve(vars, "--float")).toBe("#292724");
    expect(luminance(resolve(vars, "--float"))).toBeGreaterThan(luminance(resolve(vars, "--paper")));
    expect(luminance(resolve(vars, "--paper"))).toBeGreaterThan(luminance(resolve(vars, "--canvas")));
  });

  for (const [theme, vars] of Object.entries({ light, ...DARKS })) {
    it(`${theme}: --ink, --ink-2 and --muted are at least 5:1 on --float (DS-Dark's text rule)`, () => {
      for (const fg of ["--ink", "--ink-2", "--muted"]) {
        expect(contrast(resolve(vars, fg), resolve(vars, "--float")), `${theme} ${fg} on --float`).toBeGreaterThanOrEqual(5);
      }
    });
  }
});

describe("floating surfaces paint --float (#297)", () => {
  it.each([
    ["kit.css", ".ip-kit-popup"],
    ["kit.css", ".ip-kit-dialog"],
    ["kit.css", ".ip-kit-toast--paper"],
    ["menus.css", ".ip-menu-pop"],
    ["system-view.css", ".ip-sys-menu"],
    ["popovers.css", ".ip-audit, .ip-eye, .ip-mention"],
    ["popovers.css", ".ip-cm-table th"],
    ["popovers.css", ".ip-cm-cell"],
    ["palette.css", ".ip-palette"],
    ["dock-open.css", ".ip-dock-ask"],
    ["omnibar.css", ".ip-wheel-ring"],
    ["omnibar.css", ".ip-wheel-centre"],
  ])("%s %s", (file, selector) => {
    expect(rule(file, selector)).toMatch(/(^|;)\s*background:\s*var\(--float\)/);
  });

  it("docked panels and bars stay on --paper", () => {
    for (const [file, selector] of [
      ["dock.css", ".ip-dockbar"],
      ["canvas-chrome.css", ".ip-tools"],
      ["omnibar.css", ".ip-omnibar-rest"],
    ] as const) {
      expect(strip(readCss(file)), `${file} ${selector}`).toMatch(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{[^}]*background:\\s*var\\(--paper\\)`));
    }
  });
});

describe("what sits on --float still reads as a step above it in dark (#297)", () => {
  const step = (vars: Map<string, string>, fill: string, ground: string) => contrast(resolve(vars, fill), resolve(vars, ground));
  const lightHighlight = step(light, "--fill", "--paper");

  it("in dark --fill on --float is less than light's --fill on --paper, and --fill-hover is at least that", () => {
    expect(step(osDark, "--fill", "--float")).toBeLessThan(lightHighlight);
    expect(step(osDark, "--fill-hover", "--float")).toBeGreaterThanOrEqual(lightHighlight);
  });

  /** Every rule of `file` whose selector names `piece`, in OS dark (under the media query, not pinned light) and pinned dark. */
  function darkRules(file: string, piece: string): { os: string[]; pinned: string[] } {
    const css = strip(readCss(file));
    const osBlock = blockAfter(css, css.indexOf(OS_DARK));
    const take = (src: string, prefix: string) =>
      [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((r) => r[1]!.trim().startsWith(prefix) && r[1]!.includes(piece))
        .map((r) => `${r[1]!.trim()} {${r[2]}}`);
    return { os: take(osBlock, ':root:not([data-theme="light"])'), pinned: take(css, ':root[data-theme="dark"]') };
  }

  it.each([
    ["kit.css", ".ip-kit-menu-item[data-highlighted]", "--fill-hover"],
    ["kit.css", ".ip-kit-menu .ip-kit-row--on", "--fill-hover"],
    ["omnibar.css", ":is(.ip-palette, .ip-dock-ask) .ip-omni-chip", "--fill-hover"],
    ["popovers.css", ".ip-audit-count", "--fill"],
  ])("%s: %s takes %s in OS dark and pinned dark", (file, piece, token) => {
    const { os, pinned } = darkRules(file, piece);
    for (const rules of [os, pinned]) {
      expect(
        rules.some((r) => new RegExp(`background:\\s*var\\(${token}\\)`).test(r)),
        `${piece} in ${file}`,
      ).toBe(true);
    }
  });

  it("a selected Row in a menu keeps its soft blue in dark", () => {
    const { os, pinned } = darkRules("kit.css", ".ip-kit-row");
    for (const r of [...os, ...pinned]) expect(r).toContain(".ip-kit-row--sel");
  });

  it("popover insets (--raised in light) step up to --fill in dark, which still clears --float", () => {
    expect(resolve(osDark, "--raised")).toBe(resolve(osDark, "--float"));
    expect(step(osDark, "--fill", "--float")).toBeGreaterThan(1);
    for (const fg of ["--ink", "--muted"]) expect(contrast(resolve(osDark, fg), resolve(osDark, "--fill"))).toBeGreaterThanOrEqual(5);
  });
});
