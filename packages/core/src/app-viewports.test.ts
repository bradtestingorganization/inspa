import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APP_VIEWPORT_PRESETS, appBreakpoints, appDarkMode, appViewports, cssDarkMode, readTailwindConfig } from "./app-viewports.js";

let dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-viewports-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const DEFAULTS = (file: string, source = "tailwind-config") => [
  { name: "sm", width: 640, source, file },
  { name: "md", width: 768, source, file },
  { name: "lg", width: 1024, source, file },
  { name: "xl", width: 1280, source, file },
  { name: "2xl", width: 1536, source, file },
];

describe("appBreakpoints: Tailwind v3 config (#441)", () => {
  it("a screens override gives exactly those screens", () => {
    const root = project({
      "tailwind.config.js": `module.exports = {\n  content: ["./src/**/*.tsx"],\n  theme: {\n    screens: { tablet: '640px', laptop: '1024px' },\n  },\n};\n`,
    });
    expect(appBreakpoints(root)).toEqual([
      { name: "tablet", width: 640, source: "tailwind-config", file: "tailwind.config.js" },
      { name: "laptop", width: 1024, source: "tailwind-config", file: "tailwind.config.js" },
    ]);
  });

  it("no screens override gives Tailwind's five defaults", () => {
    const root = project({ "tailwind.config.js": `module.exports = { content: [], theme: { extend: { colors: {} } } };\n` });
    expect(appBreakpoints(root)).toEqual(DEFAULTS("tailwind.config.js"));
    const bare = project({ "tailwind.config.cjs": `module.exports = { content: [] };\n` });
    expect(appBreakpoints(bare)).toEqual(DEFAULTS("tailwind.config.cjs"));
  });

  it("extend.screens adds to the defaults; min / max objects and rem are read", () => {
    const root = project({
      "tailwind.config.ts": `import type { Config } from "tailwindcss";
const config = {
  content: [],
  theme: { extend: { screens: { xs: { min: "30rem" }, md: "800px", print: { raw: "print" }, narrow: { max: "359px" } } } },
} satisfies Config;
export default config;
`,
    });
    expect(appBreakpoints(root).map((b) => [b.name, b.width])).toEqual([
      ["narrow", 359],
      ["xs", 480],
      ["sm", 640],
      ["md", 800],
      ["lg", 1024],
      ["xl", 1280],
      ["2xl", 1536],
    ]);
  });

  it("follows export default defineConfig({ … }) and ...defaultTheme.screens", () => {
    const facts = readTailwindConfig(
      `import defaultTheme from "tailwindcss/defaultTheme";\nexport default defineConfig({ theme: { screens: { xs: "475px", ...defaultTheme.screens } } });\n`,
      "tailwind.config.mjs",
    );
    expect(facts.screens).toEqual([
      ["xs", 475],
      ["sm", 640],
      ["md", 768],
      ["lg", 1024],
      ["xl", 1280],
      ["2xl", 1536],
    ]);
  });

  it("screens it can't read without running the config give nothing, not the defaults", () => {
    expect(readTailwindConfig(`module.exports = { theme: { screens: require("./screens") } };`, "t.js").screens).toBeNull();
    expect(readTailwindConfig(`module.exports = require("./base-config");`, "t.js").screens).toBeNull();
  });

  it("never runs the config: one that writes a file and throws on import still parses", () => {
    const root = project({
      "tailwind.config.js": `require("fs").writeFileSync(require("path").join(__dirname, "ran.txt"), "ran");
throw new Error("this config must not be executed");
module.exports = { theme: { screens: { tablet: "640px", laptop: "1024px" } }, darkMode: "class" };
`,
    });
    expect(appBreakpoints(root).map((b) => b.name)).toEqual(["tablet", "laptop"]);
    expect(appDarkMode(root)).toMatchObject({ has: true, mechanism: "class" });
    expect(existsSync(path.join(root, "ran.txt"))).toBe(false);
  });
});

describe("appBreakpoints: Tailwind v4 and plain CSS (#441)", () => {
  it("@theme { --breakpoint-md: 48rem } gives md 768 from the user's stylesheet", () => {
    const root = project({ "src/app.css": `@theme {\n  --breakpoint-md: 48rem;\n}\n` });
    expect(appBreakpoints(root)).toEqual([{ name: "md", width: 768, source: "tailwind-theme", file: "src/app.css" }]);
  });

  it("an app that imports Tailwind v4 gets its default screens, overridden by name from @theme", () => {
    const root = project({ "src/index.css": `@import "tailwindcss";\n@theme {\n  --breakpoint-md: 50rem;\n  --breakpoint-3xl: 120rem;\n}\n` });
    expect(appBreakpoints(root)).toEqual([
      { name: "sm", width: 640, source: "tailwind-theme", file: "src/index.css" },
      { name: "md", width: 800, source: "tailwind-theme", file: "src/index.css" },
      { name: "lg", width: 1024, source: "tailwind-theme", file: "src/index.css" },
      { name: "xl", width: 1280, source: "tailwind-theme", file: "src/index.css" },
      { name: "2xl", width: 1536, source: "tailwind-theme", file: "src/index.css" },
      { name: "3xl", width: 1920, source: "tailwind-theme", file: "src/index.css" },
    ]);
  });

  it("--breakpoint-*: initial clears the defaults", () => {
    const root = project({ "src/index.css": `@import "tailwindcss";\n@theme {\n  --breakpoint-*: initial;\n  --breakpoint-tablet: 40rem;\n}\n` });
    expect(appBreakpoints(root)).toEqual([{ name: "tablet", width: 640, source: "tailwind-theme", file: "src/index.css" }]);
  });

  it("a plain CSS app with @media (max-width: 600px) gives 600", () => {
    const root = project({ "styles/site.css": `.nav { display: flex; }\n@media (max-width: 600px) {\n  .nav { display: none; }\n}\n` });
    expect(appBreakpoints(root)).toEqual([{ width: 600, source: "css-media", file: "styles/site.css" }]);
  });

  it("merges tokens and media queries, one per width, the named token kept over the media query", () => {
    const root = project({
      "src/tokens.css": `:root { --breakpoint-tablet: 768px; }\n`,
      "src/page.css": `@media (min-width: 768px) { .a { gap: 0 } }\n@media (max-width: 40em) { .b { gap: 0 } }\n`,
    });
    expect(appBreakpoints(root)).toEqual([
      { width: 640, source: "css-media", file: "src/page.css" },
      { name: "tablet", width: 768, source: "css-token", file: "src/tokens.css" },
    ]);
  });

  it("leaves the inspa/ design workspace and node_modules out", () => {
    const root = project({
      "inspa/drafts/x/draft.css": `@media (max-width: 500px) { .x { gap: 0 } }\n`,
      "node_modules/lib/lib.css": `@media (max-width: 400px) { .y { gap: 0 } }\n`,
    });
    expect(appBreakpoints(root)).toEqual([]);
  });
});

describe("appDarkMode (#441)", () => {
  it("darkMode: 'class' is a class dark mode", () => {
    const root = project({ "tailwind.config.js": `module.exports = { darkMode: 'class', content: [] };\n` });
    expect(appDarkMode(root)).toEqual({ has: true, mechanism: "class", selector: ".dark", file: "tailwind.config.js" });
  });

  it("reads Tailwind's other darkMode forms", () => {
    const dark = (setting: string) => readTailwindConfig(`module.exports = { darkMode: ${setting} };`, "t.js").darkMode;
    expect(dark(`"selector"`)).toMatchObject({ mechanism: "class", selector: ".dark" });
    expect(dark(`"media"`)).toMatchObject({ mechanism: "media", selector: "(prefers-color-scheme: dark)" });
    expect(dark(`["class", ".night"]`)).toMatchObject({ mechanism: "class", selector: ".night" });
    expect(dark(`["selector", '[data-mode="dark"]']`)).toMatchObject({ mechanism: "attribute", selector: '[data-mode="dark"]' });
    // `.light` turns dark mode off here: never reported as the selector that turns it on.
    expect(dark(`["variant", "&:not(.light *)"]`)).toEqual({ has: true, file: "t.js" });
    expect(dark(`["variant", "@media (prefers-color-scheme: dark) { &:not(.light *) }"]`)).toMatchObject({ mechanism: "media" });
    expect(dark(`["variant", ["@media (prefers-color-scheme: dark) { &:not(.light *) }", "&:is(.dark *)"]]`)).toMatchObject({
      mechanism: "class",
      selector: ".dark",
    });
    // No setting is no evidence: the app may never write a dark: class.
    expect(dark(`undefined`)).toBeUndefined();
  });

  it("a stylesheet with prefers-color-scheme: dark is a media dark mode", () => {
    const root = project({ "src/styles.css": `:root { --bg: white; }\n@media (prefers-color-scheme: dark) {\n  :root { --bg: black; }\n}\n` });
    expect(appDarkMode(root)).toEqual({ has: true, mechanism: "media", selector: "(prefers-color-scheme: dark)", file: "src/styles.css" });
  });

  it("a dark theme class or attribute in the CSS, as token-themes reads them, wins over the media query", () => {
    const root = project({
      "src/a.css": `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: black; } }\n`,
      "src/b.css": `[data-theme="dark"] { --bg: black; }\n`,
    });
    expect(appDarkMode(root)).toEqual({ has: true, mechanism: "attribute", selector: '[data-theme="dark"]', file: "src/b.css" });
    expect(cssDarkMode(`html.dark .card { color: white; }`, "x.css")).toEqual({ has: true, mechanism: "class", selector: ".dark", file: "x.css" });
    expect(cssDarkMode(`.theme-dark { --bg: black; }`)).toMatchObject({ mechanism: "class", selector: ".theme-dark" });
  });

  it("reads Tailwind v4's @custom-variant dark", () => {
    expect(cssDarkMode(`@import "tailwindcss";\n@custom-variant dark (&:where(.dark, .dark *));\n`, "src/index.css")).toEqual({
      has: true,
      mechanism: "class",
      selector: ".dark",
      file: "src/index.css",
    });
    expect(cssDarkMode(`@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));`)).toMatchObject({
      mechanism: "attribute",
      selector: "[data-theme=dark]",
    });
  });

  it("never reports a :not(…) qualifier as what turns dark mode on", () => {
    expect(cssDarkMode(`@custom-variant dark (&:where(:not([data-theme=light]), :not([data-theme=light]) *));`, "a.css")).toEqual({ has: true, file: "a.css" });
  });

  it("an app with neither has no dark mode", () => {
    const root = project({
      "tailwind.config.js": `module.exports = { content: [] };\n`,
      "src/styles.css": `.light { color: black; }\n.card { color: black; }\n@media (prefers-color-scheme: light) { :root { --bg: white; } }\n`,
    });
    expect(appDarkMode(root)).toEqual({ has: false });
  });
});

describe("appViewports (#441)", () => {
  it("answers the breakpoints, Phone 390 / Tablet 834 / Desktop 1440 and the dark mode", () => {
    const root = project({ "tailwind.config.js": `module.exports = { darkMode: "class", theme: { screens: { tablet: "640px" } } };\n` });
    expect(appViewports(root)).toEqual({
      breakpoints: [{ name: "tablet", width: 640, source: "tailwind-config", file: "tailwind.config.js" }],
      presets: [
        { name: "Phone", width: 390 },
        { name: "Tablet", width: 834 },
        { name: "Desktop", width: 1440 },
      ],
      darkMode: { has: true, mechanism: "class", selector: ".dark", file: "tailwind.config.js" },
    });
    expect(APP_VIEWPORT_PRESETS.map((p) => p.width)).toEqual([390, 834, 1440]);
  });
});
