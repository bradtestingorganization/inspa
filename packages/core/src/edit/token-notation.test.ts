// TK-5 (#1692): a colour token edited with a picker (hex or rgb) is written back in the notation and precision the
// file already uses. A unit fixture in the shape of a Tailwind v4 theme (the #1529 `tokens-tailwind4` fixture hasn't
// landed): oklch in @theme and its dark @variant, plus hsl, rgb with slash alpha and hex tokens.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverTokens } from "../context.js";
import { addTokenToCss, writeToken } from "../tokens-write.js";
import {
  setTokenModeValueInCss,
  setTokenValue,
  setTokenValueInCss,
  tokenValueStepPrompt,
} from "./token-value.js";

const APP_CSS = `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-brand-500: oklch(0.623 0.214 259.815);
  --color-accent: oklch(70% 0.15 30deg);
  --color-glow: oklch(0.7 0.35 150); /* outside sRGB: a P3 green */
  --color-ink: hsl(221.2 83.2% 53.3%);
  --color-line: hsl(220, 13%, 91%);
  --color-scrim: rgb(15 23 42 / 50%);
  --color-paper: #fff;
  --color-panel: #F8FAFC;
  --color-wash: #2563eb1a;
  --radius-md: 0.5rem;
}

:root {
  @variant dark {
    --color-brand-500: oklch(0.707 0.165 254.624);
    --color-paper: #0b0b0c;
  }
}
`;

/** Lines that differ between two texts of the same line count. */
function changed(a: string, b: string): string[] {
  const x = a.split("\n");
  const y = b.split("\n");
  expect(y.length).toBe(x.length);
  return y.filter((l, i) => l !== x[i]);
}

describe("colour tokens keep their notation (TK-5)", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const project = () => {
    dir = mkdtempSync(path.join(tmpdir(), "inspa-token-notation-"));
    mkdirSync(path.join(dir, "app"), { recursive: true });
    writeFileSync(path.join(dir, "app/app.css"), APP_CSS);
    return dir;
  };
  const read = (root: string) =>
    readFileSync(path.join(root, "app/app.css"), "utf8");

  it("a picker edit of an oklch token writes oklch with the same precision, base and dark", async () => {
    const root = project();
    const r = await setTokenValue(root, {
      name: "--color-brand-500",
      value: "#ff3366",
      mode: "base",
    });
    expect(changed(APP_CSS, read(root))).toEqual([
      "  --color-brand-500: oklch(0.656 0.235 13.34);",
    ]);
    // History says what the file says.
    expect(r.value).toBe("oklch(0.656 0.235 13.34)");
    expect(tokenValueStepPrompt(r)).toBe(
      "Design system: --color-brand-500 (base) oklch(0.623 0.214 259.815) → oklch(0.656 0.235 13.34)",
    );

    const before = read(root);
    await setTokenValue(root, {
      name: "--color-brand-500",
      value: "rgb(96, 165, 250)",
      mode: "dark",
    });
    expect(changed(before, read(root))).toEqual([
      "    --color-brand-500: oklch(0.714 0.143 254.624);",
    ]);
    expect(
      discoverTokens(root).tokens.find((t) => t.name === "--color-brand-500"),
    ).toMatchObject({
      value: "oklch(0.656 0.235 13.34)",
      themes: { dark: "oklch(0.714 0.143 254.624)" },
    });
  });

  it("keeps % lightness and deg hue", () => {
    expect(
      changed(
        APP_CSS,
        setTokenValueInCss(APP_CSS, "--color-accent", "#ff3366"),
      ),
    ).toEqual(["  --color-accent: oklch(66% 0.23 13deg);"]);
  });

  it("hsl, rgb with slash alpha and hex keep theirs", () => {
    const edit = (name: string, value: string) =>
      changed(APP_CSS, setTokenModeValueInCss(APP_CSS, name, value, "base"));
    expect(edit("--color-ink", "#ff3366")).toEqual([
      "  --color-ink: hsl(345 100% 60%);",
    ]);
    expect(edit("--color-line", "#ff3366")).toEqual([
      "  --color-line: hsl(345, 100%, 60%);",
    ]);
    expect(edit("--color-scrim", "#ff3366")).toEqual([
      "  --color-scrim: rgb(255 51 102 / 50%);",
    ]);
    expect(edit("--color-scrim", "#ff336640")).toEqual([
      "  --color-scrim: rgb(255 51 102 / 25%);",
    ]);
    expect(edit("--color-paper", "#000000")).toEqual([
      "  --color-paper: #000;",
    ]);
    expect(edit("--color-panel", "#ff3366")).toEqual([
      "  --color-panel: #FF3366;",
    ]);
    expect(edit("--color-wash", "#ff3366")).toEqual([
      "  --color-wash: #ff33661a;",
    ]);
    // Not a colour: written as given.
    expect(edit("--radius-md", "0.75rem")).toEqual(["  --radius-md: 0.75rem;"]);
  });

  it("all modes: each declaration keeps its own notation", () => {
    expect(
      changed(
        APP_CSS,
        setTokenModeValueInCss(APP_CSS, "--color-paper", "#ff3366", "all"),
      ),
    ).toEqual(["  --color-paper: #f36;", "    --color-paper: #ff3366;"]);
    const css = APP_CSS.replace(
      "--color-paper: #0b0b0c;",
      "--color-paper: oklch(0.15 0.004 286);",
    );
    expect(
      changed(
        css,
        setTokenModeValueInCss(css, "--color-paper", "#ff3366", "all"),
      ),
    ).toEqual([
      "  --color-paper: #f36;",
      "    --color-paper: oklch(0.66 0.235 13);",
    ]);
  });

  it("a new dark declaration is written like the base value", () => {
    const out = setTokenModeValueInCss(
      APP_CSS,
      "--color-accent",
      "#ff3366",
      "dark",
    );
    expect(out).toContain("    --color-accent: oklch(66% 0.23 13deg);\n");
  });

  it("an out-of-sRGB oklch value survives a no-op edit byte-for-byte", async () => {
    const root = project();
    const mtime = statSync(path.join(root, "app/app.css")).mtimeMs;
    // The editor shows (and sends back) the clamped hex of the P3 green.
    const r = await setTokenValue(root, {
      name: "--color-glow",
      value: "#00d100",
      mode: "base",
    });
    expect(read(root)).toBe(APP_CSS);
    expect(r.value).toBe("oklch(0.7 0.35 150)");
    expect(statSync(path.join(root, "app/app.css")).mtimeMs).toBe(mtime);
    // The same for every notation: a picker round trip of the current colour changes nothing.
    for (const [name, hex] of [
      ["--color-brand-500", "#2b7fff"], // Tailwind v4 blue-500 is P3 too: #2b7fff is its clamped sRGB
      ["--color-ink", "#2563eb"],
      ["--color-scrim", "#0f172a"],
      ["--color-panel", "#f8fafc"],
    ] as const) {
      await setTokenValue(root, { name, value: hex });
      expect(read(root), name).toBe(APP_CSS);
    }
  });

  it("Make token: a new colour placed next to colour tokens is written in their notation", async () => {
    // The @theme block alone (a :root block would take the new token first).
    const theme = APP_CSS.slice(0, APP_CSS.indexOf(":root {"));
    // Next to the last --color- token (#2563eb1a, 8-digit hex): a computed rgb() becomes hex, opaque so no alpha byte.
    expect(
      addTokenToCss(theme, {
        name: "--color-new",
        value: "rgb(255, 51, 102)",
        kind: "color",
      }),
    ).toContain("  --color-wash: #2563eb1a;\n  --color-new: #ff3366;\n");
    const css = theme.replace("  --color-wash: #2563eb1a;\n", "");
    // Next to --color-brand-500 (the --color-brand- prefix): oklch, three decimals.
    expect(
      addTokenToCss(css, {
        name: "--color-brand-600",
        value: "#ff3366",
        kind: "color",
      }),
    ).toContain(
      "  --color-brand-500: oklch(0.623 0.214 259.815);\n  --color-brand-600: oklch(0.656 0.235 13.34);\n",
    );
    // Not a colour: as given.
    expect(
      addTokenToCss(css, {
        name: "--radius-lg",
        value: "1rem",
        kind: "radius",
      }),
    ).toContain("  --radius-md: 0.5rem;\n  --radius-lg: 1rem;\n");

    // writeToken (inspector Make token, + New token) says what it wrote.
    const root = project();
    writeFileSync(path.join(root, "app/app.css"), css);
    const r = await writeToken(root, {
      name: "--color-brand-600",
      value: "rgb(255, 51, 102)",
      kind: "color",
    });
    expect(r.value).toBe("oklch(0.656 0.235 13.34)");
    expect(read(root)).toContain(
      "  --color-brand-600: oklch(0.656 0.235 13.34);\n",
    );
  });
});
