import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { applyConfigEdits, findConfigExports, scanTriviaBetween } from "./configSyntax.js";
import { addInspaPlugin, viteConfigFormat } from "./viteConfig.js";

const IMPORT = 'import inspa from "@inspa/vite-plugin";';

function expectIdempotent(source: string) {
  const again = addInspaPlugin(source);
  expect(again.changed).toBe(false);
  expect(again.alreadyConfigured).toBe(true);
  expect(again.source).toBe(source);
}

describe("addInspaPlugin", () => {
  it("adds to a multi-line defineConfig plugins array", () => {
    const input = `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
  ],
});
`;
    const r = addInspaPlugin(input);
    expect(r.changed).toBe(true);
    expect(r.source).toBe(`import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
${IMPORT}

export default defineConfig({
  plugins: [
    react(),
    inspa(),
  ],
});
`);
    expect(r.edits).toHaveLength(2);
    expectIdempotent(r.source);
  });

  it("adds to a single-line plugins array", () => {
    const input = `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { port: 3000 },
});
`;
    const r = addInspaPlugin(input);
    expect(r.source).toContain("plugins: [react(), inspa()],");
    expect(r.source).toContain(IMPORT);
    expectIdempotent(r.source);
  });

  it("fills an empty plugins array", () => {
    const r = addInspaPlugin(`import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`);
    expect(r.source).toContain("plugins: [inspa()]");
    expectIdempotent(r.source);
  });

  it("handles plain export default {...}", () => {
    const input = `import react from '@vitejs/plugin-react'

export default {
  plugins: [react()],
}
`;
    const r = addInspaPlugin(input);
    expect(r.changed).toBe(true);
    // Matches the file's single quotes and no-semicolon style.
    expect(r.source).toContain("import inspa from '@inspa/vite-plugin'\n");
    expect(r.source).toContain("plugins: [react(), inspa()],");
    expectIdempotent(r.source);
  });

  it("adds a plugins array when there is none", () => {
    const input = `import { defineConfig } from "vite";

export default defineConfig({
  server: { port: 3000 },
});
`;
    const r = addInspaPlugin(input);
    expect(r.source).toBe(`import { defineConfig } from "vite";
${IMPORT}

export default defineConfig({
  plugins: [inspa()],
  server: { port: 3000 },
});
`);
    expectIdempotent(r.source);
  });

  it("adds a plugins array to an empty or single-line config", () => {
    expect(addInspaPlugin(`export default {}\n`).source).toBe(`${IMPORT}\nexport default { plugins: [inspa()] }\n`);
    const r = addInspaPlugin(`import { defineConfig } from "vite";\nexport default defineConfig({ base: "/" });\n`);
    expect(r.source).toContain(`defineConfig({ plugins: [inspa()], base: "/" })`);
    expectIdempotent(r.source);
  });

  it("only edits the top-level plugins array, not nested ones", () => {
    const input = `import { defineConfig } from "vite";
export default defineConfig({
  worker: { plugins: () => [] },
  plugins: [],
});
`;
    const r = addInspaPlugin(input);
    expect(r.source).toContain("worker: { plugins: () => [] },");
    expect(r.source).toContain("  plugins: [inspa()],");
  });

  it("ignores brackets inside strings and comments", () => {
    const input = `import { defineConfig } from "vite";
export default defineConfig({
  // plugins: [old()]
  plugins: [a("]"), /* ] */ b()],
});
`;
    const r = addInspaPlugin(input);
    expect(r.source).toContain('plugins: [a("]"), /* ] */ b(), inspa()],');
    expect(r.source).toContain("// plugins: [old()]");
  });

  it("is a no-op on the demo app's real vite.config.ts", () => {
    const demo = readFileSync(new URL("../../../../examples/invoices/vite.config.ts", import.meta.url), "utf8");
    expectIdempotent(demo);
  });

  it("restores the demo app's config after the plugin is removed", () => {
    const demo = readFileSync(new URL("../../../../examples/invoices/vite.config.ts", import.meta.url), "utf8");
    const stripped = demo
      .replace(/^import inspa from "@inspa\/vite-plugin";\r?\n/m, "")
      .replace(/, inspa\(.*\)(?=\])/, ""); // the demo passes options (dataStates, #291)
    expect(stripped).not.toContain("inspa");
    const r = addInspaPlugin(stripped);
    expect(r.changed).toBe(true);
    expect(r.source).toContain("plugins: [react(), inspa()]");
    expect(r.source).toContain(IMPORT);
    expectIdempotent(r.source);
  });

  it("preserves CRLF line endings", () => {
    const input = 'import { defineConfig } from "vite";\r\n\r\nexport default defineConfig({\r\n  plugins: [\r\n    react()\r\n  ],\r\n});\r\n';
    const r = addInspaPlugin(input);
    expect(r.changed).toBe(true);
    expect(r.source).not.toMatch(/[^\r]\n/);
    expect(r.source).toBe(
      `import { defineConfig } from "vite";\r\n${IMPORT}\r\n\r\nexport default defineConfig({\r\n  plugins: [\r\n    react(),\r\n    inspa()\r\n  ],\r\n});\r\n`,
    );
    expectIdempotent(r.source);
  });

  it("only adds the call when the import already exists (respecting its local name)", () => {
    const input = `import ip from "@inspa/vite-plugin";\nexport default { plugins: [] };\n`;
    const r = addInspaPlugin(input);
    expect(r.source).toBe(`import ip from "@inspa/vite-plugin";\nexport default { plugins: [ip()] };\n`);
    expect(r.edits).toEqual(["added `ip()` to the plugins array"]);
  });

  it("only adds the import when the call already exists", () => {
    const r = addInspaPlugin(`import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [inspa()] });\n`);
    expect(r.changed).toBe(true);
    expect(r.source.match(/inspa\(\)/g)).toHaveLength(1);
    expect(r.source).toContain(IMPORT);
    expectIdempotent(r.source);
  });

  it("refuses a function config and returns the line to paste", () => {
    const input = `import { defineConfig } from "vite";\nexport default defineConfig(({ mode }) => ({ plugins: [] }));\n`;
    const r = addInspaPlugin(input);
    expect(r.changed).toBe(false);
    expect(r.source).toBe(input);
    expect(r.reason).toMatch(/function/);
    expect(r.manual).toContain(IMPORT);
    expect(r.manual).toContain("inspa()");
  });

  it("refuses when plugins is not an array literal", () => {
    const r = addInspaPlugin(`export default { plugins: getPlugins() };\n`);
    expect(r.changed).toBe(false);
    expect(r.reason).toMatch(/not an array/);
  });

  it("refuses when there is no config object", () => {
    const r = addInspaPlugin(`const config = {};\nexport default config;\n`);
    expect(r.changed).toBe(false);
    expect(r.reason).toBeTruthy();
  });

  it("refuses a config with a syntax error instead of editing it", () => {
    const input = `export default {\n  plugins: [react(),\n};\n`;
    const r = addInspaPlugin(input);
    expect(r.changed).toBe(false);
    expect(r.source).toBe(input);
    expect(r.reason).toMatch(/syntax error/);
  });
});

/** Syntax errors the TypeScript parser reports for `source` (the test's own parse, not the codemod's). */
function syntaxErrors(source: string): string[] {
  const sf = ts.createSourceFile("vite.config.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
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

/** The plugins array of the edited config, as the parser sees it: one string per element. */
function pluginElements(source: string): string[] {
  const sf = ts.createSourceFile("vite.config.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found: string[] | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && ts.isPropertyAssignment(node) && node.name.getText(sf) === "plugins" && ts.isArrayLiteralExpression(node.initializer)) {
      found = node.initializer.elements.map((e) => e.getText(sf).replace(/\s+/g, " "));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found ?? [];
}

// #1556: where the comma and the new element go comes from token positions, so no layout of the
// plugins array can put them inside a comment. `array` is the text of the plugins array.
describe("addInspaPlugin: every layout of the plugins array gives a file that parses", () => {
  const config = (array: string, eol = "\n") =>
    [`import react from "@vitejs/plugin-react";`, `import { defineConfig } from "vite";`, ``, `export default defineConfig({`, `  plugins: ${array},`, `  base: "/",`, `});`, ``]
      .join("\n")
      .replace(/\n/g, eol);

  const CASES: Array<{ what: string; array: string; expected: string; elements: string[]; eol?: string }> = [
    {
      what: "last plugin has no comma and a line comment (the ticket's reproduction)",
      array: `[\n    react() // keep me\n  ]`,
      expected: `[\n    react(), // keep me\n    inspa()\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "last plugin has a comma and a line comment",
      array: `[\n    react(), // keep me\n  ]`,
      expected: `[\n    react(), // keep me\n    inspa(),\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "last line is only a comment, after a comma",
      array: `[\n    react(),\n    // last\n  ]`,
      expected: `[\n    react(),\n    // last\n    inspa(),\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "last line is only a comment, with no comma before it",
      array: `[\n    react()\n    // legacy(), off for now\n  ]`,
      expected: `[\n    react(),\n    // legacy(), off for now\n    inspa()\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a comment that ends in a comma and one that holds a bracket",
      array: `[\n    react(), // a, b,\n    // ] not the end,\n  ]`,
      expected: `[\n    react(), // a, b,\n    // ] not the end,\n    inspa(),\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a block comment after the last plugin, no comma",
      array: `[\n    react() /* keep me */\n  ]`,
      expected: `[\n    react(), /* keep me */\n    inspa()\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a block comment between the last plugin and its comma",
      array: `[\n    react() /* keep me */,\n  ]`,
      expected: `[\n    react() /* keep me */,\n    inspa(),\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a multi-line block comment before the bracket",
      array: `[\n    react()\n    /* one\n       two */\n  ]`,
      expected: `[\n    react(),\n    /* one\n       two */\n    inspa()\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a trailing comma already present",
      array: `[\n    react(),\n    legacy(),\n  ]`,
      expected: `[\n    react(),\n    legacy(),\n    inspa(),\n  ]`,
      elements: ["react()", "legacy()", "inspa()"],
    },
    {
      what: "an empty array",
      array: `[]`,
      expected: `[inspa()]`,
      elements: ["inspa()"],
    },
    {
      what: "an empty multi-line array that holds only a comment",
      array: `[\n    // none yet\n  ]`,
      expected: `[\n    // none yet\n    inspa()\n  ]`,
      elements: ["inspa()"],
    },
    {
      what: "an empty single-line array that holds only a block comment",
      array: `[/* none yet */]`,
      expected: `[/* none yet */ inspa()]`,
      elements: ["inspa()"],
    },
    {
      what: "a single-line array",
      array: `[react(), legacy()]`,
      expected: `[react(), legacy(), inspa()]`,
      elements: ["react()", "legacy()", "inspa()"],
    },
    {
      what: "a single-line array with a trailing comma and a block comment",
      array: `[react(), /* keep me */]`,
      expected: `[react(), /* keep me */ inspa()]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a single-line array whose last plugin is followed by a block comment",
      array: `[react() /* keep me */]`,
      expected: `[react(), /* keep me */ inspa()]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "a spread as the last entry, single line",
      array: `[react(), ...extra]`,
      expected: `[react(), ...extra, inspa()]`,
      elements: ["react()", "...extra", "inspa()"],
    },
    {
      what: "a spread as the last entry, with a line comment and no comma",
      array: `[\n    react(),\n    ...(dev ? [inspect()] : []) // dev only\n  ]`,
      expected: `[\n    react(),\n    ...(dev ? [inspect()] : []), // dev only\n    inspa()\n  ]`,
      elements: ["react()", "...(dev ? [inspect()] : [])", "inspa()"],
    },
    {
      what: "a last plugin that spans lines and holds strings that look like comments",
      array: `[\n    react({\n      include: "src/**/*.tsx", // globs\n      url: "http://localhost//x",\n    }) // keep me\n  ]`,
      expected: `[\n    react({\n      include: "src/**/*.tsx", // globs\n      url: "http://localhost//x",\n    }), // keep me\n    inspa()\n  ]`,
      elements: [`react({ include: "src/**/*.tsx", // globs url: "http://localhost//x", })`, "inspa()"],
    },
    {
      what: "CRLF, a line comment and no comma",
      eol: "\r\n",
      array: `[\n    react() // keep me\n  ]`,
      expected: `[\n    react(), // keep me\n    inspa()\n  ]`,
      elements: ["react()", "inspa()"],
    },
    {
      what: "CRLF, a comment-only last line",
      eol: "\r\n",
      array: `[\n    react(),\n    // last\n  ]`,
      expected: `[\n    react(),\n    // last\n    inspa(),\n  ]`,
      elements: ["react()", "inspa()"],
    },
  ];

  for (const c of CASES) {
    it(c.what, () => {
      const eol = c.eol ?? "\n";
      const input = config(c.array, eol);
      expect(syntaxErrors(input)).toEqual([]);
      const r = addInspaPlugin(input);
      expect(r.changed).toBe(true);
      // Exactly the expected text: the array as given plus the new element, and the import line.
      expect(r.source).toBe(config(c.expected, eol).replace(`from "vite";${eol}`, `from "vite";${eol}${IMPORT}${eol}`));
      // It parses, the parser sees the new element as an element, and no comment was touched.
      expect(syntaxErrors(r.source)).toEqual([]);
      expect(pluginElements(r.source)).toEqual(c.elements);
      expect(comments(r.source)).toEqual(comments(input));
      if (eol === "\r\n") expect(r.source.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
      else expect(r.source).not.toContain("\r");
      expectIdempotent(r.source);
    });
  }

  it("leaves the line endings of a file with mixed endings as they are", () => {
    const input = `import react from "@vitejs/plugin-react";\r\nexport default {\n  plugins: [\n    react() // keep me\r\n  ],\n};\n`;
    const r = addInspaPlugin(input);
    expect(r.source).toBe(
      `import react from "@vitejs/plugin-react";\r\n${IMPORT}\r\nexport default {\n  plugins: [\n    react(), // keep me\r\n    inspa()\r\n  ],\n};\n`,
    );
    expect(syntaxErrors(r.source)).toEqual([]);
  });

  it("puts the import after a comment that trails the last import, not inside or before it", () => {
    const input = `import react from "@vitejs/plugin-react"; // the framework\n\nexport default { plugins: [react()] };\n`;
    const r = addInspaPlugin(input);
    expect(r.source).toBe(
      `import react from "@vitejs/plugin-react"; // the framework\n${IMPORT}\n\nexport default { plugins: [react(), inspa()] };\n`,
    );
    expect(syntaxErrors(r.source)).toEqual([]);
  });

  it("adds a plugins property next to comments without touching them", () => {
    for (const input of [
      `export default { // my config\n  base: "/",\n};\n`,
      `export default {\n  // nothing yet\n};\n`,
      `export default { /* nothing yet */ };\n`,
      `export default {\r\n  base: "/", // root\r\n};\r\n`,
    ]) {
      const r = addInspaPlugin(input);
      expect(r.changed).toBe(true);
      expect(syntaxErrors(r.source)).toEqual([]);
      expect(pluginElements(r.source)).toEqual(["inspa()"]);
      expect(comments(r.source)).toEqual(comments(input));
      expect(r.source.replace(/\r\n/g, "")).not.toMatch(/\r/);
      expectIdempotent(r.source);
    }
  });

  it("does not take a call named in a comment for the plugin", () => {
    const r = addInspaPlugin(`import inspa from "@inspa/vite-plugin";\nexport default {\n  plugins: [\n    react(), // inspa() goes here\n  ],\n};\n`);
    expect(r.changed).toBe(true);
    expect(pluginElements(r.source)).toEqual(["react()", "inspa()"]);
  });
});

// #1571: the plugin package is ESM only. A config Vite loads as CommonJS gets a dynamic import in
// the plugins array (packages/cli/src/init-plan.test.ts loads each result with Vite).
describe("addInspaPlugin in a config Vite loads as CommonJS", () => {
  const DYNAMIC = `import("@inspa/vite-plugin").then((m) => m.default())`;
  const cjs = (source: string) => addInspaPlugin(source, { format: "cjs" });

  it("viteConfigFormat follows Vite: the extension first, then the package's \"type\"", () => {
    expect(viteConfigFormat("vite.config.cjs", "module")).toBe("cjs");
    expect(viteConfigFormat("vite.config.cts", "module")).toBe("cjs");
    expect(viteConfigFormat("vite.config.mjs")).toBe("esm");
    expect(viteConfigFormat("vite.config.mts", "commonjs")).toBe("esm");
    expect(viteConfigFormat("vite.config.js", "module")).toBe("esm");
    expect(viteConfigFormat("vite.config.ts", "module")).toBe("esm");
    expect(viteConfigFormat("vite.config.js", "commonjs")).toBe("cjs");
    expect(viteConfigFormat("vite.config.js")).toBe("cjs");
    expect(viteConfigFormat("vite.config.ts")).toBe("cjs");
  });

  it("adds a dynamic import to the plugins array and no import or require line", () => {
    const input = `const react = require("@vitejs/plugin-react");\nconst { defineConfig } = require("vite");\n\nmodule.exports = defineConfig({\n  plugins: [react()],\n});\n`;
    const r = cjs(input);
    expect(r.source).toBe(input.replace("[react()]", `[react(), ${DYNAMIC}]`));
    expect(r.edits).toHaveLength(1);
    expect(syntaxErrors(r.source)).toEqual([]);
    // Idempotent, whichever way the file is loaded.
    expect(cjs(r.source)).toMatchObject({ changed: false, alreadyConfigured: true, source: r.source });
    expect(addInspaPlugin(r.source)).toMatchObject({ changed: false, alreadyConfigured: true });
  });

  it("follows the file's quotes, keeps comments and trailing commas, and CRLF", () => {
    const input = `const react = require('@vitejs/plugin-react')\r\n\r\nmodule.exports = {\r\n  plugins: [\r\n    react(), // keep me\r\n  ],\r\n}\r\n`;
    const r = cjs(input);
    expect(r.source).toBe(
      input.replace("// keep me\r\n", `// keep me\r\n    import('@inspa/vite-plugin').then((m) => m.default()),\r\n`),
    );
    expect(syntaxErrors(r.source)).toEqual([]);
    expect(comments(r.source)).toEqual(comments(input));
  });

  it("adds a plugins array when there is none", () => {
    const r = cjs(`module.exports = {\n  base: "/",\n};\n`);
    expect(r.source).toBe(`module.exports = {\n  plugins: [${DYNAMIC}],\n  base: "/",\n};\n`);
  });

  it("leaves a config that binds and calls the plugin by hand alone, and uses a binding that is there", () => {
    const bound = `const inspa = require("@inspa/vite-plugin");\nmodule.exports = { plugins: [inspa()] };\n`;
    expect(cjs(bound)).toMatchObject({ changed: false, alreadyConfigured: true });
    const unused = `const ip = require("@inspa/vite-plugin");\nmodule.exports = { plugins: [] };\n`;
    expect(cjs(unused).source).toBe(unused.replace("[]", "[ip()]"));
  });

  it("refuses with the dynamic import to paste", () => {
    const r = cjs(`module.exports = { plugins: getPlugins() };\n`);
    expect(r.changed).toBe(false);
    expect(r.manual).toContain(DYNAMIC);
    expect(r.manual).not.toContain("import inspa");
    expect(cjs(`module.exports = { plugins: [inspa()] };\n`).reason).toMatch(/nothing imports it/);
  });
});

describe("config syntax helpers", () => {
  it("applyConfigEdits keeps the order of two insertions at one position", () => {
    expect(applyConfigEdits("ab", [{ pos: 1, end: 1, text: "1" }, { pos: 1, end: 1, text: "2" }, { pos: 0, end: 0, text: "0" }])).toBe("0a12b");
  });

  it("scanTriviaBetween finds the comma and the comments, and no comma inside a comment", () => {
    const src = `x /* a, */ , // b,\n`;
    const found = scanTriviaBetween(src, 1, src.length);
    expect(found.commaEnd).toBe(src.indexOf(" , ") + 2);
    expect(found.lastCommentEnd).toBe(src.length - 1);
    expect(found.hasNewline).toBe(true);
    expect(scanTriviaBetween(`x // a,\n`, 1, 8).commaEnd).toBeUndefined();
  });

  it("findConfigExports gives the span of the exported expression, without the comment after it", () => {
    const src = `module.exports = config // see a/b:\nconst after = 1;\n`;
    const found = findConfigExports(src);
    expect(found.cjs.map((e) => src.slice(e.start, e.end))).toEqual(["config"]);
    expect(findConfigExports(`export default (a(;\n`)).toMatchObject({ parses: false, esm: [] });
    expect(findConfigExports(`export default function f() {}\n`).esm).toMatchObject([{ kind: "declaration" }]);
  });
});
