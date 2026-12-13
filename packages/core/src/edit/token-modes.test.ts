// Token edits per mode (competitor audit gap #5): read each mode's declaration, write one mode.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverTokens } from "../context.js";
import { parseThemedCssTokens, scanCssTokenDeclarations } from "../token-themes.js";
import {
  ALL_MODES,
  parseTokenValueEdit,
  setTokenModeValueInCss,
  setTokenValue,
  tokenDisplayName,
  tokenModeSources,
  TokenValueError,
  tokenValueStepDetail,
  tokenValueStepPrompt,
} from "./token-value.js";

const VARS = `:root {
  --color-bg: #ffffff;
  --color-fg: #111111; /* ink */
  --space-2: 8px;
}

[data-theme="dark"] {
  --color-bg: #0b0b0c;
}
`;

const MEDIA = `:root {
  --color-bg: white;
  --color-fg: black;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --color-bg: #000;
  }
}
`;

const TAILWIND = `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-brand: #2563eb;
  --color-paper: #fff;
}

:root {
  @variant dark {
    --color-brand: #60a5fa;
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

describe("scanCssTokenDeclarations: each mode's declaration and where it is", () => {
  it("CSS variables, light :root and a dark data-theme block", () => {
    const d = scanCssTokenDeclarations(VARS).declarations.filter((x) => x.name === "--color-bg");
    expect(d.map((x) => [x.modes, x.value, x.line])).toEqual([
      [["base"], "#ffffff", 2],
      [["dark"], "#0b0b0c", 8],
    ]);
    expect(VARS.slice(d[1]!.start, d[1]!.end)).toBe("#0b0b0c");
  });

  it("@media (prefers-color-scheme: dark) is the dark mode", () => {
    const d = scanCssTokenDeclarations(MEDIA).declarations.filter((x) => x.name === "--color-bg");
    expect(d.map((x) => [x.modes, x.value, x.line])).toEqual([
      [["base"], "white", 2],
      [["dark"], "#000", 7],
    ]);
  });

  it("Tailwind v4: @theme is the base, @variant dark the dark mode", () => {
    const d = scanCssTokenDeclarations(TAILWIND).declarations.filter((x) => x.name === "--color-brand");
    expect(d.map((x) => [x.modes, x.value, x.line])).toEqual([
      [["base"], "#2563eb", 5],
      [["dark"], "#60a5fa", 11],
    ]);
    expect(parseThemedCssTokens(TAILWIND).find((t) => t.name === "--color-brand")).toEqual({
      name: "--color-brand",
      value: "#2563eb",
      themes: { dark: "#60a5fa" },
    });
  });

  it("keeps offsets right past comments, strings and !important; unknown places have no mode", () => {
    const css = `/* :root { --a: 0; } */\n:root { --a: "x;y" !important; }\n.card { --a: 2; }\n`;
    const d = scanCssTokenDeclarations(css).declarations;
    expect(d.map((x) => [x.value, x.modes])).toEqual([
      ['"x;y"', ["base"]],
      ["2", []],
    ]);
    expect(css.slice(d[0]!.start, d[0]!.end)).toBe('"x;y"');
  });
});

describe("setTokenModeValueInCss: one mode's declaration changes", () => {
  it("dark changes only the dark block's line", () => {
    const out = setTokenModeValueInCss(VARS, "--color-bg", "#222222", "dark");
    expect(changed(VARS, out)).toEqual(["  --color-bg: #222222;"]);
  });

  it("base changes only :root; light falls back to base when there is no light block", () => {
    expect(changed(VARS, setTokenModeValueInCss(VARS, "--color-bg", "#fafafa", "base"))).toEqual(["  --color-bg: #fafafa;"]);
    const light = setTokenModeValueInCss(VARS, "--color-bg", "#fafafa", "light");
    expect(light).toContain("--color-bg: #fafafa;");
    expect(light).toContain("--color-bg: #0b0b0c;");
  });

  it("all changes every mode's declaration", () => {
    const out = setTokenModeValueInCss(MEDIA, "--color-bg", "red", "all");
    expect(changed(MEDIA, out)).toEqual(["  --color-bg: red;", "    --color-bg: red;"]);
  });

  it("writes the dark value of a media-query and a Tailwind @variant file", () => {
    expect(changed(MEDIA, setTokenModeValueInCss(MEDIA, "--color-bg", "#111", "dark"))).toEqual(["    --color-bg: #111;"]);
    expect(changed(TAILWIND, setTokenModeValueInCss(TAILWIND, "--color-brand", "#93c5fd", "dark"))).toEqual(["    --color-brand: #93c5fd;"]);
    expect(changed(TAILWIND, setTokenModeValueInCss(TAILWIND, "--color-brand", "#1d4ed8", "base"))).toEqual(["  --color-brand: #1d4ed8;"]);
  });

  it("adds a declaration to the mode's block when the token has none there", () => {
    const out = setTokenModeValueInCss(VARS, "--color-fg", "#eeeeee", "dark");
    expect(out).toContain('[data-theme="dark"] {\n  --color-bg: #0b0b0c;\n  --color-fg: #eeeeee;\n}');
    expect(parseThemedCssTokens(out).find((t) => t.name === "--color-fg")).toEqual({ name: "--color-fg", value: "#111111", themes: { dark: "#eeeeee" } });
    const media = setTokenModeValueInCss(MEDIA, "--color-fg", "#ddd", "dark");
    expect(parseThemedCssTokens(media).find((t) => t.name === "--color-fg")!.themes).toEqual({ dark: "#ddd" });
  });

  it("refuses a mode the file has no place for", () => {
    expect(() => setTokenModeValueInCss(VARS, "--color-bg", "#000", "ocean")).toThrow(TokenValueError);
    try {
      setTokenModeValueInCss(VARS, "--color-bg", "#000", "ocean");
    } catch (e) {
      expect((e as TokenValueError).reason).toBe("no-mode");
    }
  });
});

describe("parseTokenValueEdit: mode is optional", () => {
  it("passes mode through and keeps old bodies unchanged", () => {
    expect(parseTokenValueEdit({ name: "--a", value: "1px" })).toEqual({ name: "--a", value: "1px" });
    expect(parseTokenValueEdit({ name: "--a", value: "1px", mode: "dark" })).toEqual({ name: "--a", value: "1px", mode: "dark" });
    expect(() => parseTokenValueEdit({ name: "--a", value: "1px", mode: "dark mode" })).toThrow(TokenValueError);
  });

  it("names the mode in the History title, and leaves the values out of it (#1937)", () => {
    expect(tokenValueStepPrompt({ name: "--color-brand-500", mode: "dark" })).toBe("Changed token brand-500 (dark)");
    expect(tokenValueStepPrompt({ name: "--color-brand-500" })).toBe("Changed token brand-500");
    expect(tokenValueStepPrompt({ name: "--a", mode: ALL_MODES })).toBe("Changed token a (all modes)");
    const r = { name: "--color-brand-500", previous: "#3b5bdb", value: "#748ffc", mode: "dark" };
    expect(tokenValueStepPrompt(r)).not.toMatch(/#3b5bdb|#748ffc|→/);
    expect(tokenValueStepDetail(r)).toEqual({ tokens: ["--color-brand-500"], before: "#3b5bdb", after: "#748ffc" });
  });

  it("reads a token's name the way the editor labels it", () => {
    expect(tokenDisplayName("--color-brand-500")).toBe("brand-500");
    expect(tokenDisplayName("--colour-ink")).toBe("ink");
    expect(tokenDisplayName("--space-gutter")).toBe("gutter");
    expect(tokenDisplayName("--spacing-4")).toBe("4");
    expect(tokenDisplayName("--radius-card")).toBe("card");
    expect(tokenDisplayName("--font-display")).toBe("font-display");
    expect(tokenDisplayName("--button-bg")).toBe("button-bg");
    expect(tokenDisplayName("--color")).toBe("color");
  });
});

describe("setTokenValue with a mode, across tokens files", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const project = (files: Record<string, string>) => {
    dir = mkdtempSync(path.join(tmpdir(), "inspa-token-modes-"));
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
    }
    return dir;
  };

  it("reads each mode's source and writes the dark one in its own file", async () => {
    const root = project({
      "src/tokens.css": ":root {\n  --color-bg: #fff;\n}\n",
      "src/dark.tokens.css": '[data-theme="dark"] {\n  --color-bg: #000;\n}\n',
    });
    expect(await tokenModeSources(root, "--color-bg")).toEqual([
      { mode: "base", value: "#fff", file: "src/tokens.css", line: 2 },
      { mode: "dark", value: "#000", file: "src/dark.tokens.css", line: 2 },
    ]);
    const r = await setTokenValue(root, { name: "--color-bg", value: "#101010", mode: "dark" });
    expect(r).toMatchObject({ mode: "dark", previous: "#000", tokensFile: "src/dark.tokens.css", files: ["src/dark.tokens.css"] });
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(":root {\n  --color-bg: #fff;\n}\n");
    expect(readFileSync(path.join(root, "src/dark.tokens.css"), "utf8")).toContain("--color-bg: #101010;");
    expect(discoverTokens(root).tokens.find((t) => t.name === "--color-bg")).toMatchObject({ value: "#fff", themes: { dark: "#101010" } });
  });

  it("all writes both files; no mode keeps the first :root behaviour", async () => {
    const root = project({
      "src/tokens.css": ":root {\n  --color-bg: #fff;\n}\n",
      "src/dark.tokens.css": '[data-theme="dark"] {\n  --color-bg: #000;\n}\n',
    });
    const all = await setTokenValue(root, { name: "--color-bg", value: "#777", mode: "all" });
    expect(all.files).toEqual(["src/tokens.css", "src/dark.tokens.css"]);
    expect(discoverTokens(root).tokens.find((t) => t.name === "--color-bg")).toMatchObject({ value: "#777", themes: { dark: "#777" } });
    const plain = await setTokenValue(root, { name: "--color-bg", value: "#888" });
    expect(plain.tokensFile).toBe("src/tokens.css");
    expect(discoverTokens(root).tokens.find((t) => t.name === "--color-bg")).toMatchObject({ value: "#888", themes: { dark: "#777" } });
  });

  it("Tailwind v4 globals: discovery reads the dark @variant, and the dark write lands there", async () => {
    const root = project({ "app/globals.css": TAILWIND });
    expect(discoverTokens(root).tokens.find((t) => t.name === "--color-brand")).toMatchObject({ value: "#2563eb", themes: { dark: "#60a5fa" } });
    await setTokenValue(root, { name: "--color-brand", value: "#bfdbfe", mode: "dark" });
    const out = readFileSync(path.join(root, "app/globals.css"), "utf8");
    expect(changed(TAILWIND, out)).toEqual(["    --color-brand: #bfdbfe;"]);
  });

  it("a mode no file has a place for is refused and nothing is written", async () => {
    const root = project({ "src/tokens.css": ":root {\n  --color-bg: #fff;\n}\n" });
    await expect(setTokenValue(root, { name: "--color-bg", value: "#000", mode: "dark" })).rejects.toMatchObject({ reason: "no-mode" });
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(":root {\n  --color-bg: #fff;\n}\n");
  });
});
