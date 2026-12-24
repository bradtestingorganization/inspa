import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addFont, addFontToCss, fontStack, fontStepPrompt, fontTokenName, FontError, googleFontsUrl, parseAddFont, searchFonts } from "./fonts.js";
import { parseCssTokens } from "./context.js";
import { sessionPrBody } from "./session/handoff.js";

describe("font library search (#341)", () => {
  it("finds families by any word, exact and prefix matches first", () => {
    expect(searchFonts("inter")[0]!.family).toBe("Inter");
    expect(searchFonts("plex").map((f) => f.family)).toEqual(["IBM Plex Sans", "IBM Plex Serif", "IBM Plex Mono"]);
    expect(searchFonts("mono").every((f) => /mono/i.test(f.family))).toBe(true);
    expect(searchFonts("zzzz")).toEqual([]);
    expect(searchFonts("", 3)).toHaveLength(3);
  });

  it("names tokens and stacks", () => {
    expect(fontTokenName("Playfair Display")).toBe("--font-playfair-display");
    expect(fontStack("Lora", "serif")).toBe('"Lora", ui-serif, Georgia, serif');
    expect(googleFontsUrl("DM Sans")).toBe("https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap");
  });

  it("validates requests", () => {
    expect(parseAddFont({ source: "google", family: "lora" })).toEqual({ source: "google", family: "Lora", category: "serif" });
    expect(() => parseAddFont({ source: "google", family: "<script>" })).toThrow(FontError);
    expect(() => parseAddFont({ source: "ftp", family: "Inter" })).toThrow(/source/);
    expect(() => parseAddFont({ source: "local", family: "Brand", mediaType: "image/png", data: "AAAA" })).toThrow(/woff2/);
    expect(parseAddFont({ source: "local", family: "Brand", mediaType: "font/woff2", data: "AAAA" })).toMatchObject({ source: "local", family: "Brand" });
  });
});

describe("addFontToCss (#341)", () => {
  const css = `/* Tokens */\n:root {\n  --color-ink: #111;\n  --font-sans: "Geist", sans-serif;\n}\n\n:root[data-theme="dark"] {\n  --color-ink: #eee;\n}\n`;

  it("puts the @import after the leading comment and the token at the end of the first :root", () => {
    const out = addFontToCss(css, { family: "Inter", token: "--font-inter", value: fontStack("Inter"), importUrl: googleFontsUrl("Inter") });
    expect(out.startsWith('/* Tokens */\n@import url("https://fonts.googleapis.com/css2?family=Inter')).toBe(true);
    expect(out.indexOf("--font-inter")).toBeLessThan(out.indexOf("data-theme"));
    expect(parseCssTokens(out).find((t) => t.name === "--font-inter")?.value).toBe('"Inter", ui-sans-serif, system-ui, sans-serif');
    expect(parseCssTokens(out).filter((t) => t.name === "--color-ink")).toHaveLength(2);
  });

  it("writes an @font-face for a local file, and refuses a token that exists", () => {
    const out = addFontToCss(css, {
      family: "Brand",
      token: "--font-brand",
      value: '"Brand", sans-serif',
      face: { url: "./fonts/brand.woff2", format: "woff2" },
    });
    expect(out).toContain('@font-face {\n  font-family: "Brand";\n  src: url("./fonts/brand.woff2") format("woff2");');
    expect(() => addFontToCss(css, { family: "Sans", token: "--font-sans", value: "x" })).toThrow(/already has --font-sans/);
  });

  it("adds two fonts in a row without splitting the first @import at its ';' (google + google, google + local)", () => {
    const base = ":root {\n  --a: 1px;\n}\n";
    const inter = { family: "Inter", token: "--font-inter", value: "x", importUrl: googleFontsUrl("Inter") };
    const lora = { family: "Lora", token: "--font-lora", value: "y", importUrl: googleFontsUrl("Lora") };
    const two = addFontToCss(addFontToCss(base, inter), lora);
    expect(two.startsWith(`@import url("${googleFontsUrl("Inter")}");\n@import url("${googleFontsUrl("Lora")}");\n\n:root {`)).toBe(true);
    expect(parseCssTokens(two).map((t) => t.name)).toEqual(["--a", "--font-inter", "--font-lora"]);

    const brand = { family: "Brand Sans", token: "--font-brand-sans", value: "z", face: { url: "./fonts/brand-sans.woff2", format: "woff2" } };
    const mixed = addFontToCss(addFontToCss(base, inter), brand);
    expect(mixed.startsWith(`@import url("${googleFontsUrl("Inter")}");\n@font-face {\n  font-family: "Brand Sans";`)).toBe(true);
    expect(mixed).toContain(`@import url("${googleFontsUrl("Inter")}");`);
    // A Google font added after a local one still goes above the @font-face (imports must come first).
    const after = addFontToCss(mixed, lora);
    expect(after.indexOf(googleFontsUrl("Lora"))).toBeLessThan(after.indexOf("@font-face"));
    expect(after.indexOf(googleFontsUrl("Inter"))).toBeLessThan(after.indexOf(googleFontsUrl("Lora")));
    expect(parseCssTokens(after).map((t) => t.name)).toEqual(["--a", "--font-inter", "--font-brand-sans", "--font-lora"]);
  });

  it("skips quoted and single-quoted @imports and @charset containing ';'", () => {
    const css = `@charset "utf-8";\n@import 'a;b.css';\n@import url("c;d.css") screen;\n:root {\n  --a: 1px;\n}\n`;
    const out = addFontToCss(css, { family: "Inter", token: "--font-inter", value: "x", face: { url: "u", format: "woff2" } });
    expect(out.startsWith(`@charset "utf-8";\n@import 'a;b.css';\n@import url("c;d.css") screen;\n@font-face {`)).toBe(true);
  });

  it("puts a Google font before an import of a file, whose rules take its place in the built stylesheet", () => {
    const css = `@charset "utf-8";\n@import "https://a.example/x.css";\n@import "tailwindcss";\n:root {\n  --a: 1px;\n}\n`;
    const out = addFontToCss(css, { family: "Inter", token: "--font-inter", value: "x", importUrl: "u" });
    expect(out.startsWith(`@charset "utf-8";\n@import "https://a.example/x.css";\n@import url("u");\n\n@import "tailwindcss";\n:root {`)).toBe(true);
  });

  it("puts the token in Tailwind's @theme, not in :root and not in a comment about it", () => {
    const css = `@import "tailwindcss";\n/* @theme { } */\n:root {\n  --a: 1px;\n}\n@theme inline {\n  --color-a: var(--a); /* } */\n}\n`;
    const out = addFontToCss(css, { family: "Inter", token: "--font-inter", value: "x", importUrl: "u" });
    expect(out).toContain("--color-a: var(--a); /* } */\n\n  /* Added with Inspa */\n  --font-inter: x;\n}");
  });

  it("adds a :root block when the file has none", () => {
    const out = addFontToCss("", { family: "Inter", token: "--font-inter", value: "x", importUrl: "u" });
    expect(out).toBe('@import url("u");\n\n:root {\n  --font-inter: x;\n}\n');
  });
});

describe("addFont (#341)", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "inspa-fonts-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "tokens.css"), ":root {\n  --space-1: 4px;\n}\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("adds a Google font to the discovered tokens file", async () => {
    const r = await addFont(root, { source: "google", family: "Inter", category: "sans-serif" });
    expect(r).toMatchObject({ token: "--font-inter", tokensFile: "src/tokens.css", files: ["src/tokens.css"] });
    expect(readFileSync(join(root, "src", "tokens.css"), "utf8")).toContain("fonts.googleapis.com/css2?family=Inter");
    expect(fontStepPrompt(r)).toBe('Design system: added font "Inter" as --font-inter');
    // Picked again: the project has it, so nothing is written.
    const before = readFileSync(join(root, "src", "tokens.css"), "utf8");
    expect(await addFont(root, { source: "google", family: "Inter" })).toMatchObject({ token: "--font-inter", files: [] });
    expect(readFileSync(join(root, "src", "tokens.css"), "utf8")).toBe(before);
  });

  it("writes a local font file next to the tokens", async () => {
    const r = await addFont(root, { source: "local", family: "Brand Sans", mediaType: "font/woff2", data: Buffer.from("wOF2").toString("base64") });
    expect(r.files).toEqual(["src/tokens.css", "src/fonts/brand-sans.woff2"]);
    expect(readFileSync(join(root, "src", "fonts", "brand-sans.woff2"), "utf8")).toBe("wOF2");
    expect(readFileSync(join(root, "src", "tokens.css"), "utf8")).toContain('url("./fonts/brand-sans.woff2") format("woff2")');
  });

  it("adds a Google font and then a local font, and both stay in valid CSS", async () => {
    await addFont(root, { source: "google", family: "Inter" });
    await addFont(root, { source: "local", family: "Brand Sans", mediaType: "font/woff2", data: Buffer.from("wOF2").toString("base64") });
    const out = readFileSync(join(root, "src", "tokens.css"), "utf8");
    expect(out).toContain(`@import url("${googleFontsUrl("Inter")}");\n@font-face {`);
    expect(parseCssTokens(out).map((t) => t.name)).toEqual(["--space-1", "--font-inter", "--font-brand-sans"]);
  });

  it("without a tokens file, adds it to the stylesheet every page loads", async () => {
    rmSync(join(root, "src", "tokens.css"));
    writeFileSync(join(root, "src", "main.tsx"), 'import App from "./App";\nimport "./card.module.css";\nimport "./look.css";\n');
    writeFileSync(join(root, "src", "look.css"), "body { margin: 0 }\n");
    expect(await addFont(root, { source: "google", family: "Inter" })).toMatchObject({ tokensFile: "src/look.css", files: ["src/look.css"] });
    expect(readFileSync(join(root, "src", "look.css"), "utf8")).toMatch(/^@import url[\s\S]+body \{ margin: 0 \}[\s\S]+--font-inter/);
  });

  it("says so when there is no stylesheet to add it to", async () => {
    rmSync(join(root, "src", "tokens.css"));
    await expect(addFont(root, { source: "google", family: "Inter" })).rejects.toThrow(/didn't find the stylesheet/);
    expect(existsSync(join(root, "src", "fonts"))).toBe(false);
  });
});

describe("handoff body (#341)", () => {
  it("labels a tokens step as a design-system change", () => {
    const body = sessionPrBody({
      name: "s",
      steps: [{ n: 1, kind: "tokens", text: 'Design system: added font "Inter" as --font-inter', files: ["src/tokens.css"] }],
      excluded: [],
      shots: [],
      branch: "b",
      screenshots: [],
      screenshotsSkipped: "none",
      designCheck: { error: "n/a" },
    } as unknown as Parameters<typeof sessionPrBody>[0]);
    expect(body).toContain("Design-system change");
  });
});
