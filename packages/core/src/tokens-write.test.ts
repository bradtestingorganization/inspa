import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverTokens } from "./context.js";
import {
  addTokenToCss,
  checkNewToken,
  newTokenStepPrompt,
  parseNewToken,
  tokenNameProblem,
  tokenPrefix,
  tokensWriteFile,
  TokenWriteError,
  writeToken,
} from "./tokens-write.js";

const CSS = `/* Tokens */
:root {
  /* Colors */
  --color-accent: #2b59ff;
  --color-ink: #0e0f12; /* body text */

  /* Spacing */
  --space-1: 4px;
  --space-2: 8px;

  /* Typography */
  --font-sans: "Geist", ui-sans-serif, system-ui;
  --font-size-sm: 13px;
}

:root[data-theme="dark"] {
  --color-accent: #5b7cff;
}
`;

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-tokens-write-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("addTokenToCss: placement by kind", () => {
  it("puts a colour after the last colour token (keeping its trailing comment)", () => {
    const out = addTokenToCss(CSS, { name: "--color-brand-2", value: "#ff3366", kind: "color" });
    expect(out).toContain("  --color-ink: #0e0f12; /* body text */\n  --color-brand-2: #ff3366;\n\n  /* Spacing */");
    // Only the first :root block changes.
    expect(out.match(/--color-brand-2/g)).toHaveLength(1);
  });

  it("puts a spacing step after the last spacing token", () => {
    const out = addTokenToCss(CSS, { name: "--space-2-5", value: "10px", kind: "spacing" });
    expect(out).toContain("  --space-2: 8px;\n  --space-2-5: 10px;\n\n  /* Typography */");
  });

  it("matches the longest prefix (--font-size- before --font-)", () => {
    const out = addTokenToCss(CSS, { name: "--font-size-xxl", value: "40px", kind: "font-size" });
    expect(out).toContain("  --font-size-sm: 13px;\n  --font-size-xxl: 40px;\n}");
  });

  it("falls back to the kind's usual prefixes when the name's prefix is new", () => {
    const out = addTokenToCss(CSS, { name: "--brand-pink", value: "#f0f", kind: "color" });
    expect(out).toContain("  --color-ink: #0e0f12; /* body text */\n  --brand-pink: #f0f;\n");
  });

  it("goes at the end of :root when nothing of its kind exists", () => {
    const out = addTokenToCss(CSS, { name: "--radius-md", value: "8px", kind: "radius" });
    expect(out).toContain("  --font-size-sm: 13px;\n  --radius-md: 8px;\n}\n\n:root[data-theme");
  });

  it("adds a :root block when the file has none", () => {
    expect(addTokenToCss("body { margin: 0; }\n", { name: "--space-9", value: "72px" })).toBe(
      "body { margin: 0; }\n\n:root {\n  --space-9: 72px;\n}\n",
    );
  });

  it("is not fooled by semicolons inside strings or parentheses", () => {
    const css = `:root {\n  --font-x: "a;b", serif;\n  --color-a: rgb(1 2 3);\n}\n`;
    const out = addTokenToCss(css, { name: "--font-y", value: "serif" });
    expect(out).toBe(`:root {\n  --font-x: "a;b", serif;\n  --font-y: serif;\n  --color-a: rgb(1 2 3);\n}\n`);
  });
});

describe("duplicates and validation", () => {
  it("refuses a name the file already declares", () => {
    expect(() => addTokenToCss(CSS, { name: "--color-accent", value: "#000" })).toThrowError(/already has --color-accent/);
    try {
      addTokenToCss(CSS, { name: "--space-1", value: "1px" });
    } catch (e) {
      expect((e as TokenWriteError).reason).toBe("exists");
    }
  });

  it("does not treat a longer name as a duplicate", () => {
    expect(addTokenToCss(CSS, { name: "--color-accent-2", value: "#000" })).toContain("--color-accent-2: #000;");
  });

  it("validates names and values", () => {
    expect(tokenNameProblem("color-x")).toMatch(/starts with --/);
    expect(tokenNameProblem("--color x")).toMatch(/letters, digits/);
    expect(tokenNameProblem("--color-brand-2")).toBeNull();
    expect(parseNewToken({ name: " --space-9 ", value: " 72px ", kind: "spacing" })).toEqual({ name: "--space-9", value: "72px", kind: "spacing" });
    expect(() => parseNewToken({ name: "--x", value: "red; } body { color: blue" })).toThrow(TokenWriteError);
    expect(() => parseNewToken({ name: "--x", value: "" })).toThrow(/needs a value/);
    expect(() => parseNewToken({ name: "--x", value: "var(--x)" })).toThrow(/itself/);
  });

  it("has a default prefix per kind", () => {
    expect(tokenPrefix("color")).toBe("--color-");
    expect(tokenPrefix("spacing")).toBe("--space-");
    expect(tokenPrefix("radius")).toBe("--radius-");
    expect(tokenPrefix(undefined)).toBe("--token-");
  });
});

describe("writeToken / checkNewToken on a project", () => {
  it("writes the token into the discovered tokens.css, where discovery then finds it", async () => {
    const root = project({ "src/tokens.css": CSS, "src/App.css": ".a { color: red; }" });
    expect(tokensWriteFile(root)).toBe("src/tokens.css");
    expect(checkNewToken(root, { name: "--color-brand-2", value: "#ff3366" })).toEqual({ tokensFile: "src/tokens.css" });
    const r = await writeToken(root, { name: "--color-brand-2", value: "#ff3366", kind: "color" });
    expect(r).toEqual({ name: "--color-brand-2", value: "#ff3366", kind: "color", tokensFile: "src/tokens.css" });
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toContain("--color-brand-2: #ff3366;");
    expect(discoverTokens(root).tokens).toContainEqual({ name: "--color-brand-2", value: "#ff3366", file: "src/tokens.css" });
  });

  it("uses the tokens file named in inspa.config.json", async () => {
    const root = project({ "styles/brand.css": ":root {\n  --color-a: #000;\n}\n", "inspa.config.json": '{ "tokens": ["styles/brand.css"] }' });
    const r = await writeToken(root, { name: "--color-b", value: "#fff" });
    expect(r.tokensFile).toBe("styles/brand.css");
    expect(readFileSync(path.join(root, "styles/brand.css"), "utf8")).toBe(":root {\n  --color-a: #000;\n  --color-b: #fff;\n}\n");
  });

  it("refuses a duplicate from another tokens file (e.g. tokens.json) and writes nothing", async () => {
    const root = project({ "src/tokens.css": CSS, "src/tokens.json": '{ "--color-brand": "#123456" }' });
    await expect(writeToken(root, { name: "--color-brand", value: "#000" })).rejects.toMatchObject({ reason: "exists" });
    expect(() => checkNewToken(root, { name: "--color-brand", value: "#000" })).toThrow(/already has --color-brand/);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(CSS);
  });

  it("says clearly when there is no tokens file, and writes nothing", async () => {
    const root = project({ "src/App.css": ".a { color: red; }" });
    expect(() => checkNewToken(root)).toThrow(/needs a CSS tokens file/);
    await expect(writeToken(root, { name: "--color-x", value: "#000" })).rejects.toMatchObject({ reason: "no-tokens-file" });
    expect(readFileSync(path.join(root, "src/App.css"), "utf8")).toBe(".a { color: red; }");
  });
});

describe("newTokenStepPrompt (#494)", () => {
  it("labels the Tokens tab's New token step as a design-system change", () => {
    expect(newTokenStepPrompt({ name: "--color-brand-2", value: "#7c3aed" })).toBe("Design system: new token --color-brand-2: #7c3aed");
  });

  it("a radius token from the Tokens tab goes after the last radius token", () => {
    const css = ":root {\n  --radius-sm: 4px;\n  --radius-md: 8px;\n  --space-1: 4px;\n}\n";
    expect(addTokenToCss(css, { name: "--radius-lg", value: "12px", kind: "radius" })).toBe(
      ":root {\n  --radius-sm: 4px;\n  --radius-md: 8px;\n  --radius-lg: 12px;\n  --space-1: 4px;\n}\n",
    );
  });
});
