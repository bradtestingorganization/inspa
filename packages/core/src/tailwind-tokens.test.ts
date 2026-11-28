import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  findTailwindCssFiles,
  isTailwindV4Css,
  parseTailwindTheme,
} from "./tailwind-tokens.js";

const V4 = `@import "tailwindcss";

/* @theme { --color-commented: #000; } */
:root {
  --app-gutter: 16px;
}

@theme {
  --font-sans: "Geist", ui-sans-serif, system-ui;
  --color-*: initial;
  --color-primary: oklch(0.6 0.2 260); /* brand */
  --color-ink-900: #111827;
  --spacing: 0.25rem;
  --radius-md: 0.5rem;
  --text-sm: 0.875rem;
  --text-sm--line-height: 1.25rem;
  --shadow-card: 0 1px 2px rgb(0 0 0 / 0.1);
  --animate-wiggle: wiggle 1s ease-in-out infinite;
  --breakpoint-3xl: 120rem;

  @keyframes wiggle {
    0%, 100% { --color-in-keyframe: red; transform: rotate(-3deg); }
  }
}

@theme inline {
  --color-surface: var(--surface);
  --font-mono: var(--font-geist-mono)
}

.btn { color: var(--color-primary); }
`;

const PLAIN = `:root { --color-x: red; }\n.card { padding: 8px; }\n`;

describe("isTailwindV4Css", () => {
  it("detects @import tailwindcss and @theme", () => {
    expect(isTailwindV4Css(`@import "tailwindcss";`)).toBe(true);
    expect(isTailwindV4Css(`@import 'tailwindcss/theme.css' layer(theme);`)).toBe(true);
    expect(isTailwindV4Css(`@theme { --color-a: red; }`)).toBe(true);
    expect(isTailwindV4Css(V4)).toBe(true);
  });

  it("ignores plain CSS and commented-out Tailwind", () => {
    expect(isTailwindV4Css(PLAIN)).toBe(false);
    expect(isTailwindV4Css(`/* @import "tailwindcss"; @theme {} */ .a{}`)).toBe(false);
  });
});

describe("parseTailwindTheme", () => {
  it("reads @theme and @theme inline tokens in the token namespaces", () => {
    expect(parseTailwindTheme(V4)).toEqual([
      { name: "--font-sans", value: `"Geist", ui-sans-serif, system-ui` },
      { name: "--color-primary", value: "oklch(0.6 0.2 260)" },
      { name: "--color-ink-900", value: "#111827" },
      { name: "--spacing", value: "0.25rem" },
      { name: "--radius-md", value: "0.5rem" },
      { name: "--text-sm", value: "0.875rem" },
      { name: "--text-sm--line-height", value: "1.25rem" },
      { name: "--shadow-card", value: "0 1px 2px rgb(0 0 0 / 0.1)" },
      { name: "--color-surface", value: "var(--surface)" },
      { name: "--font-mono", value: "var(--font-geist-mono)" },
    ]);
  });

  it("returns nothing without @theme", () => {
    expect(parseTailwindTheme(PLAIN)).toEqual([]);
    expect(parseTailwindTheme(`@import "tailwindcss";`)).toEqual([]);
  });
});

describe("files", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "inspa-twt-"));
    writeFileSync(path.join(dir, "app.css"), V4);
    writeFileSync(path.join(dir, "plain.css"), PLAIN);
    writeFileSync(path.join(dir, "notes.md"), "@theme {}");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("findTailwindCssFiles keeps only Tailwind v4 stylesheets", () => {
    const files = ["app.css", "plain.css", "notes.md", "missing.css"].map((f) => path.join(dir, f));
    expect(findTailwindCssFiles(files)).toEqual([path.join(dir, "app.css")]);
  });
});
