// The run parts Chat, History and the empty canvas share (runs.css): tokens only, the check pass's rows and the
// on-system score, their text AA in light, OS dark and .e-dark. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as k from "./css";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "runs.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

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

describe("@inspa/kit run parts", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./runs.css"]).toBe("./runs.css");
    expect(pkg.files).toContain("runs.css");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
  });
});

describe("@inspa/kit check pass and score", () => {
  const themes = { light: k.light, dark: k.dark, eDark: k.eDark } as const;
  /** A value with its var() tokens resolved to their light values, so `var(--fs-small)` reads "12px". */
  const px = (v: string | undefined): string =>
    (v ?? "").replace(/var\((--[\w-]+)\)/g, (_, name: string) => px(k.light.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]));
  /** Contrast of a text token on a ground token (with an optional soft fill laid on it first), composited. */
  const on = (theme: string, text: string, ground: string, soft?: string) => {
    const base = k.colour(theme, ground);
    const bg = soft ? k.over(k.colour(theme, soft), base) : base;
    return k.contrast(k.over(k.colour(theme, text), bg), bg);
  };
  const each = (fn: (name: string, theme: string) => void) => {
    for (const [name, theme] of Object.entries(themes)) fn(name, theme);
  };

  it("reads only inspa tokens, each dark under the OS setting and .e-dark", () => {
    expect(k.tokenProblems(css, [])).toEqual([]);
  });

  it("RN-11 check-pass rows: number, text, step ref; a pass in --ok and a miss in --danger, both in words", () => {
    const row = rule(".v-steps > *");
    expect(decl(row, "display")).toBe("grid");
    expect(decl(row, "grid-template-columns")).toBe("22px minmax(0, 1fr) auto");
    expect(decl(row, "gap")).toBe("10px");
    expect(decl(row, "padding")).toBe("8px 0");
    expect(decl(row, "border-top")).toBe("1px solid var(--line)");
    expect(decl(rule(".v-steps > :first-child"), "border-top")).toBe("0");
    expect(decl(rule(".v-steps"), "font")).toBe("var(--fw-regular) 12.5px / 18px var(--sans)");
    expect(decl(rule(".v-steps b"), "color")).toBe("var(--ink)");
    const ref = rule(".v-steps .r");
    expect(px(decl(ref, "font"))).toMatch(/ 11px \/ 18px "IBM Plex Mono"/);
    expect(decl(ref, "color")).toBe("var(--muted)");
    // Never colour only: both are semibold words ("On-system 100%", "Retry"), and neither breaks.
    for (const [sel, token] of [
      [".v-steps .ok", "var(--ok)"],
      [".v-steps .no", "var(--danger)"],
    ] as const) {
      expect(decl(rule(sel), "color")).toBe(token);
      expect(decl(rule(sel), "font-weight")).toBe("var(--fw-semibold)");
      expect(decl(rule(sel), "white-space")).toBe("nowrap");
    }
    expect(decl(rule(".v-steps > .retry b"), "color")).toBe("var(--warn-text)");
    each((name, theme) => {
      for (const tok of ["--ink", "--ink-2", "--muted", "--ok", "--danger", "--warn-text"]) {
        expect(on(theme, tok, "--paper"), `${tok} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  it("RN-12 on-system score: a 20 px --ok chip with a mono number; --miss in warn; Simple hides the number", () => {
    const sc = rule(".v-score");
    expect(decl(sc, "height")).toBe("20px");
    expect(decl(sc, "background")).toBe("var(--ok-soft)");
    expect(decl(sc, "color")).toBe("var(--ok-text)");
    const n = rule(".v-score .n");
    expect(decl(n, "font-family")).toBe("var(--mono)");
    expect(decl(n, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(rule(".v-score--miss"), "background")).toBe("var(--warn-soft)");
    expect(decl(rule(".v-score--miss"), "color")).toBe("var(--warn-text)");
    // Simple is a modifier on the same chip ("Checked" / "Needs a look", no score), not a second component.
    expect(decl(rule(".v-score--simple .n"), "display")).toBe("none");
    expect([...top.keys()].filter((sel) => sel.includes("simple"))).toEqual([".v-score--simple .n"]);
    each((name, theme) => {
      expect(on(theme, "--ok-text", "--paper", "--ok-soft"), `score ${name}`).toBeGreaterThanOrEqual(4.5);
      expect(on(theme, "--warn-text", "--paper", "--warn-soft"), `needs a look ${name}`).toBeGreaterThanOrEqual(4.5);
    });
  });
});
