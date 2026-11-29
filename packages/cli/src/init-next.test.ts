import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./index.js";
import { addWithInspa } from "./init-next.js";
import { nextInstallCommand, runInit } from "./init.js";

/** The packages' version (`npm pack` names the tarballs after it). */
const V: string = JSON.parse(readFileSync(new URL("../../next/package.json", import.meta.url), "utf8")).version;

function wrap(src: string, file = "next.config.mjs") {
  const r = addWithInspa(src, file);
  // Idempotent: running it again on its own output changes nothing.
  if (r.changed) {
    const again = addWithInspa(r.source, file);
    expect(again.changed).toBe(false);
    expect(again.alreadyConfigured).toBe(true);
  }
  return r;
}

describe("addWithInspa", () => {
  it("wraps an ESM object config and adds the import", () => {
    const src = `/** @type {import('next').NextConfig} */\nconst nextConfig = {\n  reactStrictMode: true,\n};\n\nexport default nextConfig;\n`;
    const r = wrap(src);
    expect(r.changed).toBe(true);
    expect(r.source).toBe(
      `import withInspa from "@inspa/next";\n\n/** @type {import('next').NextConfig} */\nconst nextConfig = {\n  reactStrictMode: true,\n};\n\nexport default withInspa(nextConfig);\n`,
    );
  });

  it("wraps an inline object literal, after the existing imports", () => {
    const src = `import path from 'node:path'\n\nexport default {\n  basePath: path.join('/', 'app'),\n}\n`;
    const r = wrap(src);
    expect(r.source).toBe(
      `import path from 'node:path'\nimport withInspa from '@inspa/next'\n\nexport default withInspa({\n  basePath: path.join('/', 'app'),\n})\n`,
    );
  });

  it("wraps an ESM function config", () => {
    const src = `export default (phase, { defaultConfig }) => {\n  return { ...defaultConfig, reactStrictMode: true };\n};\n`;
    const r = wrap(src);
    expect(r.source).toContain(
      `export default withInspa((phase, { defaultConfig }) => {\n  return { ...defaultConfig, reactStrictMode: true };\n});\n`,
    );
    expect(r.source.startsWith(`import withInspa from "@inspa/next";\n`)).toBe(true);
  });

  it("wraps a CJS config with a require", () => {
    const src = `// @ts-check\nconst path = require("path");\n\nmodule.exports = {\n  output: "standalone",\n};\n`;
    const r = wrap(src, "next.config.js");
    expect(r.source).toBe(
      `// @ts-check\nconst path = require("path");\nconst { withInspa } = require("@inspa/next");\n\nmodule.exports = withInspa({\n  output: "standalone",\n});\n`,
    );
  });

  it("treats .cjs as CommonJS even with no require yet", () => {
    const r = wrap(`"use strict";\nmodule.exports = { output: "export" };\n`, "next.config.cjs");
    expect(r.source).toBe(
      `"use strict";\nconst { withInspa } = require("@inspa/next");\n\nmodule.exports = withInspa({ output: "export" });\n`,
    );
  });

  it("wraps a TS config typed with NextConfig", () => {
    const src = `import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  /* config options here */\n};\n\nexport default nextConfig;\n`;
    const r = wrap(src, "next.config.ts");
    expect(r.source).toBe(
      `import type { NextConfig } from "next";\nimport withInspa from "@inspa/next";\n\nconst nextConfig: NextConfig = {\n  /* config options here */\n};\n\nexport default withInspa(nextConfig);\n`,
    );
  });

  it("keeps a `satisfies NextConfig` inside the wrapper", () => {
    const r = wrap(`import type { NextConfig } from "next";\nexport default {} satisfies NextConfig;\n`, "next.config.ts");
    expect(r.source).toContain("export default withInspa({} satisfies NextConfig);");
  });

  it("composes with another wrapper", () => {
    const src = `import createMDX from "@next/mdx";\nconst withMDX = createMDX({});\nconst config = { pageExtensions: ["md", "tsx"] };\nexport default withMDX(config);\n`;
    const r = wrap(src);
    expect(r.source).toContain("export default withInspa(withMDX(config));");
    expect(r.source).toContain(`import createMDX from "@next/mdx";\nimport withInspa from "@inspa/next";\n`);
  });

  it("wraps a multi-line chained wrapper expression whole", () => {
    const src = `module.exports = withA(\n  withB(config)\n)\n  .valueOf()\n`;
    const r = wrap(src, "next.config.js");
    expect(r.source).toContain(`module.exports = withInspa(withA(\n  withB(config)\n)\n  .valueOf())\n`);
  });

  it("is a no-op when already wrapped, even inside another wrapper", () => {
    for (const src of [
      `import withInspa from "@inspa/next";\nexport default withInspa({});\n`,
      `import withInspa from "@inspa/next";\nexport default withMDX(withInspa({}));\n`,
      `import { withInspa as wi } from "@inspa/next";\nexport default wi({});\n`,
      `const { withInspa } = require("@inspa/next");\nmodule.exports = withInspa({});\n`,
    ]) {
      const r = addWithInspa(src, src.includes("require") ? "next.config.js" : "next.config.mjs");
      expect(r.changed).toBe(false);
      expect(r.alreadyConfigured).toBe(true);
      expect(r.source).toBe(src);
    }
  });

  it("only wraps when the import is there but the call isn't", () => {
    const r = wrap(`import withInspa from "@inspa/next";\nexport default {};\n`);
    expect(r.source).toBe(`import withInspa from "@inspa/next";\nexport default withInspa({});\n`);
    expect(r.edits).toHaveLength(1);
  });

  it("ignores `export default` in comments and strings", () => {
    const r = wrap(`// export default nope\nconst s = "export default x";\nexport default { s };\n`);
    expect(r.source).toContain("export default withInspa({ s });");
    expect(r.source).toContain("// export default nope");
  });

  it("preserves CRLF line endings", () => {
    const r = wrap(`const c = {};\r\nexport default c;\r\n`);
    expect(r.source).toBe(`import withInspa from "@inspa/next";\r\n\r\nconst c = {};\r\nexport default withInspa(c);\r\n`);
  });

  it("wraps only the exported value when a comment follows it (#1556)", () => {
    // A line comment after the value used to end up inside the call's parentheses.
    expect(wrap(`const c = {}\nexport default c // the config\n`).source).toContain(`export default withInspa(c) // the config\n`);
    expect(wrap(`module.exports = c // the config\n`, "next.config.js").source).toContain(`module.exports = withInspa(c) // the config\n`);
    // A comment ending in an operator character used to pull the next statement into the call.
    const r = wrap(`const c = {}\nexport default c // see a/b:\nconst after = 1\n`);
    expect(r.source).toContain(`export default withInspa(c) // see a/b:\nconst after = 1\n`);
    expect(wrap(`export default c /* one\n two */;\n`).source).toContain(`export default withInspa(c) /* one\n two */;\n`);
    expect(wrap(`module.exports = c // keep\r\n  ;\r\n`, "next.config.cjs").source).toContain(`module.exports = withInspa(c) // keep\r\n  ;\r\n`);
  });

  it("refuses unknown shapes: no write, prints the snippet", () => {
    for (const [src, file] of [
      [`const c = {};\nexport { c as default };\n`, "next.config.mjs"],
      [`export default function config(phase) {\n  return {};\n}\n`, "next.config.mjs"],
      [`module.exports.foo = 1;\n`, "next.config.js"],
      [`export default (withA(;\n`, "next.config.mjs"],
    ] as const) {
      const r = addWithInspa(src, file);
      expect(r.changed).toBe(false);
      expect(r.source).toBe(src);
      expect(r.reason).toBeTruthy();
      expect(r.manual).toContain("withInspa({ /* your existing Next config */ })");
    }
    const cjs = addWithInspa(`module.exports = a;\nmodule.exports = b;\n`, "next.config.cjs");
    expect(cjs.reason).toContain("more than one");
    expect(cjs.manual).toContain(`const { withInspa } = require("@inspa/next");`);
  });
});

describe("inspa init in a Next app", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "inspa-init-next-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { next: "16.0.1" } }));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("wraps next.config.mjs and prints the install command", async () => {
    const file = join(dir, "next.config.mjs");
    writeFileSync(file, `const nextConfig = {};\nexport default nextConfig;\n`);
    let out = "";
    const code = await run(["init", "--yes"], { out: (t) => (out += t), err: () => {} }, dir);
    expect(code).toBe(0);
    expect(out).toContain("Updated next.config.mjs");
    expect(readFileSync(file, "utf8")).toBe(
      `import withInspa from "@inspa/next";\n\nconst nextConfig = {};\nexport default withInspa(nextConfig);\n`,
    );
    // From this repo's checkout the package is not on npm yet (#34). Next 16 runs Turbopack, which cannot
    // load a linked folder, so the checkout is packed and the tarballs installed (#1618).
    const nextDir = realpathSync(fileURLToPath(new URL("../../next", import.meta.url)));
    // Packed with every @inspa package it depends on, none of which is on a registry yet (#673).
    const packed = ["protocol", "overlay", "vite-plugin"].map((f) => realpathSync(fileURLToPath(new URL(`../../${f}`, import.meta.url))));
    expect(out).toContain(`npm pack ${[...packed, nextDir].join(" ")}`);
    expect(out).toContain(`npm install -D ./inspa-protocol-${V}.tgz ./inspa-overlay-${V}.tgz ./inspa-vite-plugin-${V}.tgz ./inspa-next-${V}.tgz`);
    expect(out).not.toContain(`npm install -D ${nextDir}`);

    let again = "";
    expect(await runInit({ out: (t) => (again += t), err: () => {} }, dir)).toBe(0);
    expect(again).toContain("nothing to change");
  });

  it("leaves an unknown shape alone and prints the snippet", async () => {
    const file = join(dir, "next.config.js");
    const src = `module.exports = require("./config");\nmodule.exports.x = 1;\nmodule.exports = 2;\n`;
    writeFileSync(file, src);
    let err = "";
    const code = await runInit({ out: () => {}, err: (t) => (err += t) }, dir, join(dir, "node_modules", "inspa"));
    expect(code).toBe(1);
    expect(err).toContain("couldn't edit next.config.js");
    expect(err).toContain("withInspa({ /* your existing Next config */ })");
    expect(err).toContain("npm install -D @inspa/next");
    expect(readFileSync(file, "utf8")).toBe(src);
  });

  it("uses the registry name when installed from npm", () => {
    expect(nextInstallCommand(join(dir, "node_modules", "inspa"))).toBe("npm install -D @inspa/next");
  });
});
