// Every text pair the kit draws passes contrast (#219). QA on #132 measured badge words on their soft fills at
// 4.3–4.5:1, the "3 here now" label at 3.2:1 and white initials on --person-1 at 3.4:1. This reads the colours the kit
// actually uses from kit.css, resolves them against tokens.css in light and dark, blends each soft fill over the
// grounds a badge sits on, and fails any pair under 4.5:1 (WCAG AA). Parses the CSS itself: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rootTokens } from "../test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const kitCss = strip(readFileSync(join(here, "..", "kit.css"), "utf8"));

// tokens.css with the kit's inspa tokens (#220), as the browser reads it.
const light = rootTokens("light");
const dark = new Map([...light, ...rootTokens("dark")]);
// Neutral light (#463): the light tokens with @inspa/kit/tokens-neutral.css over them.
const neutralCss = strip(readFileSync(createRequire(import.meta.url).resolve("@inspa/kit/tokens-neutral.css"), "utf8"));
const neutral = new Map([...light, ...[...neutralCss.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()] as const)]);
const THEMES = { light, dark, neutral } as const;

/** A declaration in the kit.css rule whose selector is exactly `selector`. */
function kitDecl(selector: string, prop: string): string {
  for (const m of kitCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]!.replace(/\s+/g, " ").trim() !== selector) continue;
    const d = new RegExp(`(?:^|;)\\s*${prop.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+)`).exec(m[2]!);
    if (d) return d[1]!.trim();
  }
  throw new Error(`no ${prop} in ${selector}`);
}

/** A colour value with every var() followed to its literal. */
function resolve(value: string, vars: Map<string, string>, kitVars: Record<string, string> = {}): string {
  const v = /^var\((--[\w-]+)\)$/.exec(value);
  if (!v) return value;
  const next = kitVars[v[1]!] ?? vars.get(v[1]!);
  if (!next) throw new Error(`${v[1]} is not defined`);
  return resolve(next, vars, kitVars);
}

type RGBA = [number, number, number, number];
function rgba(colour: string): RGBA {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  if (hex) return [...[0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)), 1] as RGBA;
  const fn = /^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/.exec(colour);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 1 : Number(fn[4])];
  throw new Error(`unsupported colour ${colour}`);
}

/** `top` painted over the opaque `under`. */
function over(top: string, under: string): RGBA {
  const [r, g, b, a] = rgba(top);
  const [R, G, B] = rgba(under);
  return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
}

function luminance([r, g, b]: RGBA): number {
  const [lr, lg, lb] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: RGBA, b: RGBA): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The grounds a badge or the live label sits on (DS-Dark: "text pairs checked on paper, raised and fill"). */
const GROUNDS = ["--paper", "--raised", "--fill"];
const AA = 4.5;

describe("kit text pairs reach 4.5:1 in light, dark and neutral light (#219, #463)", () => {
  for (const [theme, vars] of Object.entries(THEMES)) {
    const tok = (name: string) => resolve(`var(${name})`, vars);

    it.each(["ok", "sel", "warn", "danger", "note"])(`${theme}: the %s badge word on its soft fill over paper, raised and fill`, (variant) => {
      const sel = `.ip-kit-badge--${variant}`;
      const text = rgba(resolve(kitDecl(sel, "color"), vars));
      const fill = resolve(kitDecl(sel, "background"), vars);
      for (const ground of GROUNDS) {
        const ratio = contrast(text, over(fill, tok(ground)));
        expect(ratio, `${theme} ${variant} badge on ${ground}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA);
      }
    });

    it(`${theme}: the neutral badge word on its fill`, () => {
      const text = rgba(resolve(kitDecl(".ip-kit-badge", "color"), vars));
      expect(contrast(text, rgba(resolve(kitDecl(".ip-kit-badge", "background"), vars)))).toBeGreaterThanOrEqual(AA);
    });

    it(`${theme}: the "N here now" label on paper, raised and fill`, () => {
      const text = rgba(resolve(kitDecl(".ip-kit-live", "color"), vars));
      for (const ground of GROUNDS) {
        const ratio = contrast(text, rgba(tok(ground)));
        expect(ratio, `${theme} live label on ${ground}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA);
      }
    });

    it.each([1, 2, 3, 4])(`${theme}: initials on --person-%i`, (n) => {
      const kitVars =
        n === 1
          ? {}
          : {
              "--ip-kit-person": kitDecl(`.ip-kit-av[data-person="${n}"]`, "--ip-kit-person"),
              "--ip-kit-on-person": kitDecl(`.ip-kit-av[data-person="${n}"]`, "--ip-kit-on-person"),
            };
      const base = {
        "--ip-kit-person": kitDecl(".ip-kit-av", "--ip-kit-person"),
        "--ip-kit-on-person": kitDecl(".ip-kit-av", "--ip-kit-on-person"),
        ...kitVars,
      };
      const text = rgba(resolve(kitDecl(".ip-kit-av", "color"), vars, base));
      const bg = rgba(resolve(kitDecl(".ip-kit-av", "background"), vars, base));
      const ratio = contrast(text, bg);
      expect(ratio, `${theme} initials on --person-${n}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA);
    });

    it(`${theme}: "+N" on its pressed fill`, () => {
      const text = rgba(resolve(kitDecl(".ip-kit-av--more", "color"), vars));
      expect(contrast(text, rgba(resolve(kitDecl(".ip-kit-av--more", "background"), vars)))).toBeGreaterThanOrEqual(AA);
    });
  }

  it("light --ok-text, --warn-text, --note-text and --live-text reach DS-Dark's 5:1 and keep their signal's hue", () => {
    const hue = (c: string) => {
      const [r, g, b] = rgba(c).map((v) => v / 255) as [number, number, number];
      const mx = Math.max(r, g, b),
        mn = Math.min(r, g, b),
        d = mx - mn;
      const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return h * 60;
    };
    for (const [text, signal] of [
      ["--ok-text", "--ok"],
      ["--warn-text", "--warn"],
      ["--note-text", "--note"],
      ["--live-text", "--live"],
    ] as const) {
      const soft = light.get(`${signal}-soft`);
      for (const ground of GROUNDS) {
        const under = soft ? over(soft, light.get(ground)!) : rgba(light.get(ground)!);
        expect(contrast(rgba(light.get(text)!), under), `${text} on ${ground}`).toBeGreaterThanOrEqual(5);
      }
      expect(Math.abs(hue(light.get(text)!) - hue(light.get(signal)!)), `${text} hue`).toBeLessThan(2);
    }
  });

  it("the pairs QA measured on #132 did fail: why the text tokens exist", () => {
    expect(contrast(rgba(light.get("--live")!), rgba(light.get("--paper")!))).toBeLessThan(AA);
    // White on the green --person-1 was #0e9f6e then; #643 deepened it to #08875c, which takes white at 4.54:1.
    expect(contrast(rgba("#ffffff"), rgba("#0e9f6e"))).toBeLessThan(AA);
    expect(contrast(rgba("#ffffff"), rgba(light.get("--person-1")!))).toBeGreaterThanOrEqual(AA);
    for (const s of ["--ok", "--warn", "--note"])
      expect(contrast(rgba(light.get(s)!), over(light.get(`${s}-soft`)!, light.get("--paper")!)), s).toBeLessThan(AA);
  });
});
