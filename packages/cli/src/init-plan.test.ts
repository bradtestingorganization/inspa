/**
 * `inspa init` shows the change before it writes it (#1442). These tests run it on throwaway
 * copies of real config shapes and check, for each, that the diff printed is the change written:
 * the printed diff is applied to the original with `git apply`, by a program that knows nothing
 * of the codemod, and the result must equal the file on disk byte for byte.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { loadConfigFromFile } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "./args.js";
import { HELP, run } from "./index.js";
import { PassThrough } from "node:stream";
import { applyInitPlan, askYesNo, InitPlanStale, NoAnswer, planInit, renderInitPlan, runInit, type InitOptions } from "./init.js";
import { gitState, nearestPackageType, unifiedDiff } from "./init-plan.js";

const MODULE_PACKAGE = JSON.stringify({ name: "app", type: "module" });
const COMMONJS_PACKAGE = JSON.stringify({ name: "app" });

let dir: string;
let published: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "inspa-init-plan-")));
  published = join(dir, "node_modules", "inspa");
  // An ES-module package, as Vite's templates create (a shape's `pkg` replaces it).
  writeFileSync(join(dir, "package.json"), MODULE_PACKAGE);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function init(opts: InitOptions = {}, cwd = dir) {
  let out = "";
  let err = "";
  const code = await runInit({ out: (t) => (out += t), err: (t) => (err += t) }, cwd, published, opts);
  return { code, out, err };
}

/** The unified diff inside what `inspa init` printed: from `--- a/` to the last diff line. */
function shownDiff(out: string): string {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith("--- a/"));
  if (start < 0) throw new Error(`no diff in:\n${out}`);
  let end = start + 2;
  while (end < lines.length && /^[ +\-@\\]/.test(lines[end]!)) end++;
  return `${lines.slice(start, end).join("\n")}\n`;
}

/** Apply `diff` to a file `name` holding `before`, in a scratch folder, with git. Returns the result. */
function gitApply(name: string, before: string, diff: string): string {
  const scratch = mkdtempSync(join(tmpdir(), "inspa-init-apply-"));
  try {
    writeFileSync(join(scratch, name), before);
    writeFileSync(join(scratch, "change.patch"), diff);
    execFileSync("git", ["apply", "--whitespace=nowarn", "change.patch"], { cwd: scratch, stdio: "pipe" });
    return readFileSync(join(scratch, name), "utf8");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Syntax errors the TypeScript parser reports for `source` (it reads `.js`, `.mjs` and `.cjs` configs too). */
function syntaxErrors(source: string): string[] {
  const sf = ts.createSourceFile("config.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const diagnostics = (sf as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  return diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

/** Text of every comment in `source`, in order. */
function comments(source: string): string[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
  const out: string[] = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) out.push(scanner.getTokenText());
  }
  return out;
}

// Inside product/, so a config loaded from here finds the real `vite`, `@vitejs/plugin-react` and
// `@inspa/vite-plugin` the way an app that installed them does.
const LOAD_ROOT = fileURLToPath(new URL("../../../node_modules/.cache/inspa-init-load/", import.meta.url));

/**
 * Load a vite.config with Vite's own config loader, next to `pkg` as its package.json. Returns the
 * names of the plugins it ends up with (a plugin may be an array or a promise). Throws what Vite
 * throws when the config doesn't load, e.g. "This package is ESM only" (#1571).
 */
async function viteLoads(name: string, source: string, pkg: string): Promise<string[]> {
  mkdirSync(LOAD_ROOT, { recursive: true });
  const root = mkdtempSync(join(LOAD_ROOT, "app-"));
  try {
    writeFileSync(join(root, "package.json"), pkg);
    writeFileSync(join(root, name), source);
    // The local modules some shapes import.
    writeFileSync(join(root, "plugins.js"), `export const extra = [{ name: "extra" }];\n`);
    writeFileSync(join(root, "legacy.js"), `export default () => ({ name: "legacy" });\n`);
    const loaded = await loadConfigFromFile({ command: "build", mode: "production" }, join(root, name), root, "silent");
    const flat = async (option: unknown): Promise<Array<{ name: string }>> => {
      const value = await option;
      if (Array.isArray(value)) return (await Promise.all(value.map(flat))).flat();
      return value ? [value as { name: string }] : [];
    };
    return (await flat(loaded?.config.plugins)).map((p) => p.name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Lines the diff removes and adds, without their sign. */
const changed = (diff: string, sign: "+" | "-") =>
  diff
    .split("\n")
    .filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3)))
    .map((l) => l.slice(1));

interface Shape {
  what: string;
  file: string;
  source: string;
  /** Every line the diff may remove (the ones the codemod has to rewrite). */
  rewrites: string[];
  /** The app's package.json (default: an ES-module package). Its `"type"` decides how Vite loads a `.js`/`.ts` config. */
  pkg?: string;
  /** Text the written config must hold. */
  writes?: string;
}

const SHAPES: Shape[] = [
  {
    what: "TypeScript, ESM, defineConfig",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [react()],\n  server: { port: 5173 },\n});\n`,
    rewrites: ["  plugins: [react()],"],
  },
  {
    what: "JavaScript, ESM, a plain object and no semicolons",
    file: "vite.config.js",
    source: `import react from '@vitejs/plugin-react'\n\nexport default {\n  plugins: [react()],\n}\n`,
    rewrites: ["  plugins: [react()],"],
  },
  {
    what: "JavaScript, ESM (.mjs), no plugins yet",
    file: "vite.config.mjs",
    source: `export default {}\n`,
    rewrites: ["export default {}"],
  },
  {
    what: "comments, tabs, a multi-line plugins array, trailing spaces and no final newline",
    file: "vite.config.ts",
    source:
      `// Build config.   \n/* eslint-disable */\nimport react from "@vitejs/plugin-react";\nimport   { defineConfig }   from "vite";\n\n\n` +
      `/**\n * plugins: [not, this, one]\n */\nexport default defineConfig({\n\tbase:   "/app/",\n\tplugins: [\n\t\treact(), // keep me\n\t\t// and me\n\t],\n` +
      `\tresolve: { alias: { "@": "/src" } },   \n})`,
    // The new plugin is a new line after the comments: no line of the file is rewritten (#1556).
    rewrites: [],
  },
  {
    what: "Windows line endings",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\r\nimport { defineConfig } from "vite";\r\n\r\nexport default defineConfig({\r\n  plugins: [react()],\r\n});\r\n`,
    rewrites: ["  plugins: [react()],\r"],
  },
  {
    what: "Next, TypeScript, ESM, a typed config variable",
    file: "next.config.ts",
    source: `import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  reactStrictMode: true, // on purpose\n};\n\nexport default nextConfig;\n`,
    rewrites: ["export default nextConfig;"],
  },
  {
    what: "Next, JavaScript, CommonJS (.js)",
    file: "next.config.js",
    source: `/** @type {import('next').NextConfig} */\nconst nextConfig = {\n    images: { remotePatterns: [] },\n}\n\nmodule.exports = nextConfig\n`,
    rewrites: ["module.exports = nextConfig"],
  },
  {
    what: "Next, CommonJS (.cjs), wrapped in another plugin",
    file: "next.config.cjs",
    source: `const withMDX = require('@next/mdx')();\n\nmodule.exports = withMDX({\n  pageExtensions: ['ts', 'tsx', 'mdx'],\n});\n`,
    rewrites: ["module.exports = withMDX({", "});"],
  },
  {
    what: "Next, ESM (.mjs), a config built by calling a function",
    file: "next.config.mjs",
    source: `import bundleAnalyzer from "@next/bundle-analyzer";\n\nconst withAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === "true" });\n\nexport default withAnalyzer({ output: "standalone" });\n`,
    rewrites: [`export default withAnalyzer({ output: "standalone" });`],
  },
  // #1556: layouts of the plugins array (and of the Next export) where a comment sits where the
  // codemod writes. Each must come out parsing, with its comments as they were.
  {
    what: "a multi-line plugins array whose last plugin has no comma and a line comment",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [\n    react() // keep me\n  ],\n});\n`,
    rewrites: ["    react() // keep me"],
  },
  {
    what: "a multi-line plugins array whose last plugin has a comma and a line comment",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [\n    react(), // keep me\n  ],\n});\n`,
    rewrites: [],
  },
  {
    what: "a multi-line plugins array whose last line is only a comment, with no comma before it",
    file: "vite.config.js",
    source: `import react from '@vitejs/plugin-react'\n\nexport default {\n  plugins: [\n    react()\n    // legacy(), off for now\n  ],\n}\n`,
    rewrites: ["    react()"],
  },
  {
    what: "a block comment after the last plugin, and one that spans lines before the bracket",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\n\nexport default {\n  plugins: [\n    react() /* keep me */\n    /* one\n       two ] */\n  ],\n};\n`,
    rewrites: ["    react() /* keep me */"],
  },
  {
    what: "a trailing comma already present",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\nimport legacy from "./legacy";\n\nexport default {\n  plugins: [\n    react(),\n    legacy(),\n  ],\n};\n`,
    rewrites: [],
  },
  {
    what: "an empty multi-line plugins array that holds only a comment",
    file: "vite.config.mjs",
    source: `export default {\n  plugins: [\n    // none yet\n  ],\n};\n`,
    rewrites: [],
  },
  {
    what: "an empty plugins array",
    file: "vite.config.ts",
    source: `import { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [],\n});\n`,
    rewrites: ["  plugins: [],"],
  },
  {
    what: "a single-line plugins array with a block comment after the last plugin",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\n\nexport default { plugins: [react() /* keep me */] }; // the config\n`,
    rewrites: ["export default { plugins: [react() /* keep me */] }; // the config"],
  },
  {
    what: "a spread as the last entry, with a line comment and no comma",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\nimport { extra } from "./plugins";\n\nexport default {\n  plugins: [\n    react(),\n    ...extra // from ./plugins\n  ],\n};\n`,
    rewrites: ["    ...extra // from ./plugins"],
  },
  {
    what: "Windows line endings, a line comment after the last plugin and a comment-only line",
    file: "vite.config.ts",
    source: `import react from "@vitejs/plugin-react";\r\n\r\nexport default {\r\n  plugins: [\r\n    react() // keep me\r\n    // and me\r\n  ],\r\n};\r\n`,
    rewrites: ["    react() // keep me\r"],
  },
  {
    what: "Next, ESM, a line comment after the exported value and no semicolon",
    file: "next.config.mjs",
    source: `const nextConfig = {}\n\nexport default nextConfig // see docs/a/b:\nconst unrelated = 1\n`,
    rewrites: ["export default nextConfig // see docs/a/b:"],
  },
  {
    what: "Next, CommonJS, a line comment after the exported value",
    file: "next.config.js",
    source: `const nextConfig = { reactStrictMode: true };\n\nmodule.exports = nextConfig; // keep me\n`,
    rewrites: ["module.exports = nextConfig; // keep me"],
  },
  {
    what: "Next, CommonJS, Windows line endings and a comment before the semicolon",
    file: "next.config.cjs",
    source: `const nextConfig = {};\r\n\r\nmodule.exports = nextConfig // keep me\r\n  ;\r\n`,
    rewrites: ["module.exports = nextConfig // keep me\r"],
  },
  // #1571: the plugin package is ESM only, so a config Vite loads as CommonJS can neither `import`
  // nor `require` it; there the plugins array gets a dynamic import. Every vite shape in this table
  // is loaded with Vite's config loader after the change.
  {
    what: "CommonJS (.cjs): require and module.exports (the #1571 reproduction)",
    file: "vite.config.cjs",
    pkg: COMMONJS_PACKAGE,
    source: `const react = require("@vitejs/plugin-react");\nconst { defineConfig } = require("vite");\n\nmodule.exports = defineConfig({\n  plugins: [react()],\n});\n`,
    rewrites: ["  plugins: [react()],"],
    writes: `  plugins: [react(), import("@inspa/vite-plugin").then((m) => m.default())],\n`,
  },
  {
    what: "CommonJS (.cjs) in an ES-module package: the extension decides",
    file: "vite.config.cjs",
    source: `const react = require('@vitejs/plugin-react')\n\nmodule.exports = {\n  plugins: [\n    react() // keep me\n  ],\n}\n`,
    rewrites: ["    react() // keep me"],
    writes: `    react(), // keep me\n    import('@inspa/vite-plugin').then((m) => m.default())\n  ],\n`,
  },
  {
    what: "CommonJS (.cjs), Windows line endings and no plugins yet",
    file: "vite.config.cjs",
    pkg: COMMONJS_PACKAGE,
    source: `const { defineConfig } = require("vite");\r\n\r\nmodule.exports = defineConfig({\r\n  base: "/app/",\r\n});\r\n`,
    rewrites: [],
    writes: `  plugins: [import("@inspa/vite-plugin").then((m) => m.default())],\r\n`,
  },
  {
    what: 'plain .js with require and module.exports, in a package without "type": "module"',
    file: "vite.config.js",
    pkg: COMMONJS_PACKAGE,
    source: `const react = require("@vitejs/plugin-react");\n\nmodule.exports = {\n  plugins: [\n    react(),\n    // more to come\n  ],\n};\n`,
    rewrites: [],
    writes: `    // more to come\n    import("@inspa/vite-plugin").then((m) => m.default()),\n  ],\n`,
  },
  {
    what: 'plain .js with import and export default, in a package without "type": "module" (Vite loads it as CommonJS)',
    file: "vite.config.js",
    pkg: COMMONJS_PACKAGE,
    source: `import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n`,
    rewrites: ["  plugins: [react()],"],
    writes: `  plugins: [react(), import("@inspa/vite-plugin").then((m) => m.default())],\n`,
  },
  {
    what: 'TypeScript in a package with "type": "commonjs"',
    file: "vite.config.ts",
    pkg: JSON.stringify({ name: "app", type: "commonjs" }),
    source: `import react from "@vitejs/plugin-react";\nimport { defineConfig, type UserConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [react()],\n} satisfies UserConfig);\n`,
    rewrites: ["  plugins: [react()],"],
    writes: `  plugins: [react(), import("@inspa/vite-plugin").then((m) => m.default())],\n`,
  },
  {
    what: "CommonJS TypeScript (.cts) with import and export default, in an ES-module package",
    file: "vite.config.cts",
    source: `import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n`,
    rewrites: ["  plugins: [react()],"],
    writes: `  plugins: [react(), import("@inspa/vite-plugin").then((m) => m.default())],\n`,
  },
  {
    what: 'an ES module by extension (.mjs) in a package without "type": "module": an import line',
    file: "vite.config.mjs",
    pkg: COMMONJS_PACKAGE,
    source: `import react from "@vitejs/plugin-react";\n\nexport default {\n  plugins: [react()],\n};\n`,
    rewrites: ["  plugins: [react()],"],
    writes: `import inspa from "@inspa/vite-plugin";\n\nexport default {\n  plugins: [react(), inspa()],\n};\n`,
  },
  {
    what: 'an ES module by extension (.mts) in a package without "type": "module": an import line',
    file: "vite.config.mts",
    pkg: COMMONJS_PACKAGE,
    source: `import react from "@vitejs/plugin-react";\n\nexport default {\n  plugins: [react()],\n};\n`,
    rewrites: ["  plugins: [react()],"],
    writes: `import inspa from "@inspa/vite-plugin";\n`,
  },
];

describe("the diff `inspa init` shows is the change it writes", () => {
  for (const shape of SHAPES) {
    it(`${shape.file}: ${shape.what}`, async () => {
      const file = join(dir, shape.file);
      writeFileSync(file, shape.source);
      const pkg = shape.pkg ?? MODULE_PACKAGE;
      writeFileSync(join(dir, "package.json"), pkg);

      // --dry-run: the diff, exit 1 (there is a change to make), and the file as it was.
      const dry = await init({ dryRun: true });
      expect(dry.code).toBe(1);
      expect(dry.out).toContain("nothing was written");
      expect(readFileSync(file, "utf8")).toBe(shape.source);
      const diff = shownDiff(dry.out);
      expect(diff).toContain(`--- a/${shape.file}\n+++ b/${shape.file}\n@@ `);

      // --yes: the same diff is shown, then written.
      const yes = await init({ yes: true });
      expect(yes.code).toBe(0);
      expect(shownDiff(yes.out)).toBe(diff);
      const written = readFileSync(file, "utf8");
      expect(written).not.toBe(shape.source);
      expect(written).toContain("@inspa/");

      // The diff, applied by git to the original, is exactly what is on disk.
      expect(gitApply(shape.file, shape.source, diff)).toBe(written);

      // What was written parses (it did before, too), and every comment is as it was.
      expect(syntaxErrors(shape.source)).toEqual([]);
      expect(syntaxErrors(written)).toEqual([]);
      expect(comments(written)).toEqual(comments(shape.source));

      if (shape.writes) expect(written).toContain(shape.writes);

      // Vite loads what was written, and the config it gets has the Inspa plugin (#1571).
      if (shape.file.startsWith("vite.config.")) {
        const plugins = await viteLoads(shape.file, written, pkg);
        expect(plugins.filter((name) => name.startsWith("inspa"))).not.toEqual([]);
      }

      // Formatting outside the changed lines is untouched: the diff removes only lines the codemod
      // has to rewrite, and the line endings are the file's own.
      for (const line of changed(diff, "-")) expect(shape.rewrites).toContain(line);
      expect(written.includes("\r\n")).toBe(shape.source.includes("\r\n"));
      expect(written.endsWith("\n")).toBe(shape.source.endsWith("\n"));
      if (shape.source.includes("\r\n")) expect(written.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);

      // A second run has nothing to show or do, and a dry run then exits 0.
      const again = await init({ dryRun: true });
      expect(again.code).toBe(0);
      expect(again.out).toContain("nothing to change");
      expect(again.out).not.toContain("@@");
      expect(readFileSync(file, "utf8")).toBe(written);
    });
  }

  it("a config that already has the plugin: no diff, no question, exit 0 (also under --dry-run and without a terminal)", async () => {
    const source = `import inspa from "@inspa/vite-plugin";\nimport react from "@vitejs/plugin-react";\n\nexport default { plugins: [react(), inspa()] };\n`;
    writeFileSync(join(dir, "vite.config.ts"), source);
    for (const opts of [{}, { dryRun: true }, { yes: true }] satisfies InitOptions[]) {
      let asked = 0;
      const r = await init({ ...opts, confirm: async () => (asked++, true) });
      expect(r.code).toBe(0);
      expect(r.out).toContain("already uses the Inspa plugin");
      expect(asked).toBe(0);
    }
    expect((await init()).code).toBe(0);
    expect(readFileSync(join(dir, "vite.config.ts"), "utf8")).toBe(source);
    expect(planInit(dir)).toMatchObject({ status: "already", files: [] });
  });

  it("a config wrapped in a function is left alone: no diff, the lines to paste, exit 1", async () => {
    const vite = `import { defineConfig } from "vite";\n\nexport default defineConfig(({ mode }) => ({\n  plugins: [],\n  define: { __DEV__: mode !== "production" },\n}));\n`;
    writeFileSync(join(dir, "vite.config.ts"), vite);
    for (const opts of [{ yes: true }, { dryRun: true }] satisfies InitOptions[]) {
      const r = await init(opts);
      expect(r.code).toBe(1);
      expect(r.out).not.toContain("@@");
      expect(r.err).toContain("couldn't edit vite.config.ts");
      expect(r.err).toContain('import inspa from "@inspa/vite-plugin";');
      expect(r.err).toContain("npm install -D @inspa/vite-plugin");
    }
    expect(readFileSync(join(dir, "vite.config.ts"), "utf8")).toBe(vite);
    expect(planInit(dir)).toMatchObject({ status: "manual", files: [] });

    const app = join(dir, "next-app");
    mkdirSync(app);
    const next = `export default async function config(phase) {\n  return { reactStrictMode: true };\n}\n`;
    writeFileSync(join(app, "next.config.mjs"), next);
    const r = await init({ yes: true }, app);
    expect(r.code).toBe(1);
    expect(r.err).toContain("couldn't edit next.config.mjs");
    expect(r.err).toContain("withInspa({ /* your existing Next config */ })");
    expect(readFileSync(join(app, "next.config.mjs"), "utf8")).toBe(next);
  });
});

describe("how Vite loads the config decides how the plugin is brought in (#1571)", () => {
  it("reads \"type\" from the nearest package.json, the app's own before a parent's", () => {
    rmSync(join(dir, "package.json"));
    const app = join(dir, "apps", "web");
    mkdirSync(app, { recursive: true });
    expect(nearestPackageType(app)).toBeUndefined();
    writeFileSync(join(dir, "package.json"), MODULE_PACKAGE);
    expect(nearestPackageType(app)).toBe("module");
    writeFileSync(join(app, "package.json"), COMMONJS_PACKAGE);
    expect(nearestPackageType(app)).toBeUndefined();
  });

  it("a .cjs config that can't be edited gets the dynamic import to paste, not an import line", async () => {
    const source = `const { defineConfig } = require("vite");\n\nmodule.exports = defineConfig(() => ({ plugins: [] }));\n`;
    writeFileSync(join(dir, "vite.config.cjs"), source);
    const r = await init({ yes: true });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`import("@inspa/vite-plugin").then((m) => m.default())`);
    expect(r.err).not.toContain("import inspa from");
    expect(readFileSync(join(dir, "vite.config.cjs"), "utf8")).toBe(source);
  });

  it("the static import a CommonJS config had before this fix is what Vite refuses", async () => {
    // Why the codemod writes a dynamic import there: this is the edit main made (#1571).
    const broken = `import inspa from "@inspa/vite-plugin";\nconst { defineConfig } = require("vite");\n\nmodule.exports = defineConfig({\n  plugins: [inspa()],\n});\n`;
    await expect(viteLoads("vite.config.cjs", broken, COMMONJS_PACKAGE)).rejects.toThrow();
  });
});

describe("inspa init asks before it writes", () => {
  const SOURCE = `import react from "@vitejs/plugin-react";\n\nexport default {\n  plugins: [react()],\n};\n`;
  let file: string;
  beforeEach(() => {
    file = join(dir, "vite.config.js");
    writeFileSync(file, SOURCE);
  });

  it("asks `Write this change?` after the diff; anything but yes leaves the file untouched and exits 0", async () => {
    const asked: string[] = [];
    let shownBeforeAsking = "";
    let out = "";
    const io = { out: (t: string) => (out += t), err: () => {} };
    const code = await runInit(io, dir, published, {
      confirm: async (q) => {
        asked.push(q);
        shownBeforeAsking = out;
        return false;
      },
    });
    expect(code).toBe(0);
    expect(asked).toEqual(["Write this change? [y/N] "]);
    expect(shownBeforeAsking).toContain("+  plugins: [react(), inspa()],");
    expect(out).toContain("Nothing was changed.");
    expect(out).not.toContain("Updated");
    expect(readFileSync(file, "utf8")).toBe(SOURCE);
  });

  it("a yes writes what was shown", async () => {
    const r = await init({ confirm: async () => true });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Updated vite.config.js");
    expect(gitApply("vite.config.js", SOURCE, shownDiff(r.out))).toBe(readFileSync(file, "utf8"));
  });

  it("with nobody to ask and no --yes: the diff, nothing written, exit 1", async () => {
    const r = await init();
    expect(r.code).toBe(1);
    expect(r.out).toContain("@@ ");
    expect(r.err).toContain("pass --yes");
    expect(readFileSync(file, "utf8")).toBe(SOURCE);
  });

  it("through the CLI: --dry-run, a no, a yes, and --yes", async () => {
    const cli = async (argv: string[], confirm?: () => Promise<boolean>) => {
      let out = "";
      let err = "";
      // `run` asks on a terminal only; under vitest there is none unless `confirm` is injected.
      const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, dir, confirm ? { confirm } : {});
      return { code, out, err };
    };
    expect((await cli(["init", "--dry-run"])).code).toBe(1);
    expect((await cli(["init"])).code).toBe(1);
    expect((await cli(["init"], async () => false)).code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(SOURCE);
    const yes = await cli(["init", "-y"]);
    expect(yes.code).toBe(0);
    expect(gitApply("vite.config.js", SOURCE, shownDiff(yes.out))).toBe(readFileSync(file, "utf8"));
    expect((await cli(["init", "--dry-run"])).code).toBe(0);
  });

  it("end of input at the question (Ctrl+D) is not an answer: nothing written, exit 1", async () => {
    // The terminal prompt itself: input that ends before a line is a NoAnswer, not a no and not a hang.
    const ended = new PassThrough();
    const pending = askYesNo("Write this change? [y/N] ", ended, new PassThrough());
    ended.end();
    await expect(pending).rejects.toBeInstanceOf(NoAnswer);
    for (const [typed, expected] of [
      ["y\n", true],
      ["YES\n", true],
      ["n\n", false],
      ["\n", false],
      ["maybe\n", false],
    ] as const) {
      const input = new PassThrough();
      const answer = askYesNo("? ", input, new PassThrough());
      input.write(typed);
      expect(await answer).toBe(expected);
    }

    // And `inspa init` with that prompt.
    const stdin = new PassThrough();
    const run = init({ confirm: (q) => askYesNo(q, stdin, new PassThrough()) });
    stdin.end();
    const r = await run;
    expect(r.code).toBe(1);
    expect(r.err).toContain("no answer (the input ended), so nothing more was changed");
    expect(r.out).not.toContain("Updated");
    expect(readFileSync(file, "utf8")).toBe(SOURCE);
  });

  it("refuses to write when the file changed after the diff was shown", async () => {
    const r = await init({
      confirm: async () => {
        writeFileSync(file, `${SOURCE}// edited meanwhile\n`);
        return true;
      },
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("vite.config.js changed after the diff was shown");
    expect(readFileSync(file, "utf8")).toBe(`${SOURCE}// edited meanwhile\n`);
  });

  it("parses --dry-run and --yes for init only, and not together", () => {
    expect(parseArgs(["init", "--dry-run"])).toMatchObject({ command: "init", dryRun: true });
    expect(parseArgs(["init", "-y"])).toMatchObject({ command: "init", yes: true });
    expect(() => parseArgs(["--dry-run"])).toThrow(/only works with `inspa init`/);
    expect(() => parseArgs(["doctor", "--yes"])).toThrow(/only works with `inspa init`/);
    expect(() => parseArgs(["init", "--dry-run", "--yes"])).toThrow(/one or the other/);
    expect(() => parseArgs(["init", "--agent", "claude", "--dry-run"])).toThrow(/doesn't apply/);
    expect(HELP).toContain("--dry-run");
  });
});

describe("inspa init says so before touching a file git can't restore", () => {
  const SOURCE = `export default {\n  plugins: [],\n};\n`;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });

  it("clean: no note; uncommitted changes, not committed yet, and outside git: a note before the diff", async () => {
    const file = join(dir, "vite.config.js");
    writeFileSync(file, SOURCE);
    expect(gitState(file)).toBe("unknown");
    const outside = await init({ dryRun: true });
    expect(outside.out).toContain("Note: vite.config.js is not in a git repository");

    git("init", "-q");
    expect(gitState(file)).toBe("untracked");
    expect((await init({ dryRun: true })).out).toContain("Note: vite.config.js is not committed to git yet");

    git("add", "vite.config.js");
    git("commit", "-q", "-m", "config");
    expect(gitState(file)).toBe("clean");
    expect((await init({ dryRun: true })).out).not.toContain("Note:");

    writeFileSync(file, `// mine\n${SOURCE}`);
    expect(gitState(file)).toBe("modified");
    const dirty = await init({ yes: true });
    expect(dirty.code).toBe(0);
    expect(dirty.out).toContain("Note: vite.config.js has uncommitted changes");
    expect(dirty.out.indexOf("Note:")).toBeLessThan(dirty.out.indexOf("--- a/vite.config.js"));
    // The uncommitted line is still there, under the change.
    expect(readFileSync(file, "utf8")).toContain("// mine\n");
    expect(gitApply("vite.config.js", `// mine\n${SOURCE}`, shownDiff(dirty.out))).toBe(readFileSync(file, "utf8"));
  });

  it("with { git: false } the plan reads as the change only, in every git state; a created file keeps its note (#1866)", () => {
    const file = join(dir, "vite.config.js");
    writeFileSync(file, SOURCE);
    const states: string[] = [];
    const check = () => {
      const plan = planInit(dir);
      states.push(plan.files[0]!.git!);
      const text = renderInitPlan(plan, false, { git: false });
      expect(text.startsWith("--- a/vite.config.js\n")).toBe(true);
      expect(text).not.toMatch(/\bgit\b|Note:/);
      expect(text).toBe(plan.files[0]!.diff);
    };
    check();
    git("init", "-q");
    check();
    git("add", "vite.config.js");
    git("commit", "-q", "-m", "config");
    writeFileSync(file, `// mine\n${SOURCE}`);
    check();
    expect(states).toEqual(["unknown", "untracked", "modified"]);
    // The default (what `inspa init` prints in a terminal) still has the git note.
    expect(renderInitPlan(planInit(dir))).toContain("Note: vite.config.js has uncommitted changes");

    const created = { name: "_app.tsx", create: true, git: "unknown" as const, diff: "--- /dev/null\n+++ b/_app.tsx\n" };
    const plan = { files: [created] } as unknown as Parameters<typeof renderInitPlan>[0];
    expect(renderInitPlan(plan, false, { git: false })).toBe("Note: _app.tsx does not exist yet; this creates it.\n--- /dev/null\n+++ b/_app.tsx\n");
  });
});

describe("the install command uses the project's package manager", () => {
  const cases = [
    ["pnpm-lock.yaml", "pnpm add -D @inspa/vite-plugin"],
    ["yarn.lock", "yarn add -D @inspa/vite-plugin"],
    ["bun.lock", "bun add -d @inspa/vite-plugin"],
    ["package-lock.json", "npm install -D @inspa/vite-plugin"],
  ] as const;
  for (const [lockfile, command] of cases) {
    it(`${lockfile}: ${command}`, async () => {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }));
      writeFileSync(join(dir, lockfile), "");
      writeFileSync(join(dir, "vite.config.js"), "export default { plugins: [] };\n");
      expect(planInit(dir, { cliRoot: published }).install).toBe(command);
      expect((await init({ yes: true })).out).toContain(`\n  ${command}\n`);
    });
  }

  it("the packageManager field wins, for Next too, and in the lines to paste", async () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", packageManager: "pnpm@9.15.4", dependencies: { next: "15.0.0" } }));
    expect((await init()).out).toContain("pnpm add -D @inspa/next");
    writeFileSync(join(dir, "next.config.mjs"), "export default async function config() {\n  return {};\n}\n");
    expect((await init({ yes: true })).err).toContain("pnpm add -D @inspa/next");
  });
});

describe("the plan is usable without the CLI (#1443)", () => {
  it("planInit reads only; applyInitPlan writes exactly `after`; renderInitPlan is what the CLI prints", async () => {
    const source = `import { defineConfig } from "vite";\n\nexport default defineConfig({ plugins: [] });\n`;
    const file = join(dir, "vite.config.ts");
    writeFileSync(file, source);
    const plan = planInit(dir, { cliRoot: published });
    expect(readFileSync(file, "utf8")).toBe(source);
    expect(plan).toMatchObject({ status: "changes", target: "vite", package: "@inspa/vite-plugin", install: "npm install -D @inspa/vite-plugin" });
    expect(plan.files).toHaveLength(1);
    const change = plan.files[0]!;
    expect(change).toMatchObject({ path: file, name: "vite.config.ts", before: source });
    expect(change.edits.length).toBeGreaterThan(0);
    expect(gitApply("vite.config.ts", source, change.diff)).toBe(change.after);
    expect((await init({ dryRun: true })).out).toContain(renderInitPlan(plan));

    expect(applyInitPlan(plan)).toEqual([file]);
    expect(readFileSync(file, "utf8")).toBe(change.after);
    // The same plan can't be applied twice: the file no longer holds what it was made from.
    expect(() => applyInitPlan(plan)).toThrow(InitPlanStale);
    expect(readFileSync(file, "utf8")).toBe(change.after);
  });
});

describe("unifiedDiff", () => {
  const apply = (before: string, after: string) => gitApply("f.txt", before, unifiedDiff("f.txt", before, after));
  const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`);

  it("is empty for equal text", () => {
    expect(unifiedDiff("f.txt", "a\n", "a\n")).toBe("");
  });

  it("shows three lines of context and standard hunk headers", () => {
    const before = numbered(10).join("");
    const after = before.replace("line 5\n", "line five\n");
    expect(unifiedDiff("f.txt", before, after)).toBe(
      "--- a/f.txt\n+++ b/f.txt\n@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-line 5\n+line five\n line 6\n line 7\n line 8\n",
    );
  });

  it("round-trips through git apply: far-apart changes, insertions at both ends, deletions, a lost or gained final newline", () => {
    const lines = numbered(40);
    const pairs: Array<[string, string]> = [
      [lines.join(""), ["first\n", ...lines.slice(0, 20), "middle\n", ...lines.slice(20), "last\n"].join("")],
      [lines.join(""), [...lines.slice(0, 3), ...lines.slice(5, 30), "x\n", ...lines.slice(31)].join("")],
      [lines.join(""), lines.slice(2, 38).join("")],
      ["a\nb\n", "a\nb"],
      ["a\nb", "a\nb\n"],
      ["a\nb", "a\nc"],
      ["a\n\n\nb\n", "a\n\nb\n"],
      ["one\n", "zero\none\n"],
    ];
    for (const [before, after] of pairs) expect(apply(before, after)).toBe(after);
    // Two changes far apart are two hunks.
    expect(unifiedDiff("f.txt", pairs[0]![0], pairs[0]![1]).match(/^@@ /gm)).toHaveLength(3);
  });
});
